"use strict";
/* ---------- platform: "db" = local document store ----------
   Keeps the Firestore-like shape the app uses (collection/doc/subcollection, get/set/update/delete,
   orderBy+limit). Documents live in one table keyed by (collection path, id):
   SQLite in the iOS app, IndexedDB in a desktop browser. */

/* backend: { all(parent), get(parent, id), put(parent, id, data), del(parent, id), clear() } */
async function pwSqliteBackend() {
  const { CapacitorSQLite, SQLiteConnection } = window.PWDeps;
  const sqlite = new SQLiteConnection(CapacitorSQLite);
  const name = "panelwise";
  // After the page reloads (the web view can do that on its own), the native side still has the database open
  // but this page's list of connections is empty: creating it again failed, and the app silently ran on a
  // temporary store. The plugin's documented step for this: make both sides agree first, then retrieve or create.
  await sqlite.checkConnectionsConsistency().catch(() => {});
  const exists = (await sqlite.isConnection(name, false)).result;
  let db;
  if (exists) db = await sqlite.retrieveConnection(name, false);
  else {
    try { db = await sqlite.createConnection(name, false, "no-encryption", 1, false); }
    catch (e) {   // still open on the native side: close it there and open it again
      await sqlite.closeConnection(name, false).catch(() => {});
      db = await sqlite.createConnection(name, false, "no-encryption", 1, false);
    }
  }
  await db.open();
  await db.execute("CREATE TABLE IF NOT EXISTS docs (parent TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (parent, id));");
  return {
    async all(parent) { const r = await db.query("SELECT id, data FROM docs WHERE parent = ?;", [parent]); return (r.values || []).map(v => ({ id: v.id, data: JSON.parse(v.data) })); },
    async get(parent, id) { const r = await db.query("SELECT data FROM docs WHERE parent = ? AND id = ?;", [parent, id]); const v = (r.values || [])[0]; return v ? JSON.parse(v.data) : null; },
    async put(parent, id, data) { await db.run("INSERT OR REPLACE INTO docs (parent, id, data) VALUES (?, ?, ?);", [parent, id, JSON.stringify(data)]); },
    async del(parent, id) { await db.run("DELETE FROM docs WHERE parent = ? AND id = ?;", [parent, id]); },
    async keys(parent) { const r = await db.query("SELECT id FROM docs WHERE parent = ?;", [parent]); return (r.values || []).map(v => v.id); },
    sql: db,                                                // the connection itself, for the Ask index (askindex.js)
    async dump() { const r = await db.query("SELECT parent, id, data FROM docs WHERE parent NOT LIKE '\\_%' ESCAPE '\\';", []); return (r.values || []).map(v => ({ parent: v.parent, id: v.id, data: JSON.parse(v.data) })); },
  };
}
/* the Windows app: the same table, in a SQLite database kept by desktop/main.js (better-sqlite3), reached over its
   bridge; sql gives Ask your library its full-text index there too */
async function pwDesktopBackend() {
  const c = (m, a) => PW.plugin[m](a);
  await c("sqlOpen");
  await c("sqlExecute", { statements: "CREATE TABLE IF NOT EXISTS docs (parent TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (parent, id));" });
  const q = async (s, v = []) => (await c("sqlQuery", { statement: s, values: v })).values || [];
  const sql = {
    execute: s => c("sqlExecute", { statements: s }),
    query: (s, v) => c("sqlQuery", { statement: s, values: v || [] }),
    run: (s, v) => c("sqlRun", { statement: s, values: v || [] }),
    executeSet: (set, transaction) => c("sqlExecuteSet", { set, transaction: transaction !== false }),
  };
  return {
    async all(parent) { return (await q("SELECT id, data FROM docs WHERE parent = ?;", [parent])).map(v => ({ id: v.id, data: JSON.parse(v.data) })); },
    async get(parent, id) { const v = (await q("SELECT data FROM docs WHERE parent = ? AND id = ?;", [parent, id]))[0]; return v ? JSON.parse(v.data) : null; },
    async put(parent, id, data) { await sql.run("INSERT OR REPLACE INTO docs (parent, id, data) VALUES (?, ?, ?);", [parent, id, JSON.stringify(data)]); },
    async del(parent, id) { await sql.run("DELETE FROM docs WHERE parent = ? AND id = ?;", [parent, id]); },
    async keys(parent) { return (await q("SELECT id FROM docs WHERE parent = ?;", [parent])).map(v => v.id); },
    sql,
    async dump() { return (await q("SELECT parent, id, data FROM docs WHERE parent NOT LIKE '\\_%' ESCAPE '\\';")).map(v => ({ parent: v.parent, id: v.id, data: JSON.parse(v.data) })); },
  };
}
function pwIdbBackend() {
  const open = new Promise((res, rej) => {
    const rq = indexedDB.open("panelwise", 1);
    rq.onupgradeneeded = () => { const st = rq.result.createObjectStore("docs", { keyPath: ["parent", "id"] }); st.createIndex("parent", "parent"); };
    rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error);
  });
  const tx = async (mode, fn) => { const db = await open; return new Promise((res, rej) => { const t = db.transaction("docs", mode); const out = fn(t.objectStore("docs")); t.oncomplete = () => res(out && "result" in out ? out.result : undefined); t.onerror = () => rej(t.error); }); };
  return {
    async all(parent) { const rows = await tx("readonly", st => st.index("parent").getAll(parent)); return rows.map(r => ({ id: r.id, data: r.data })); },
    async get(parent, id) { const r = await tx("readonly", st => st.get([parent, id])); return r ? r.data : null; },
    async put(parent, id, data) { await tx("readwrite", st => st.put({ parent, id, data: JSON.parse(JSON.stringify(data)) })); },
    async del(parent, id) { await tx("readwrite", st => st.delete([parent, id])); },
    async keys(parent) { const ks = await tx("readonly", st => st.index("parent").getAllKeys(parent)); return ks.map(k => k[1]); },
    async dump() { const rows = await tx("readonly", st => st.getAll()); return rows.filter(r => !r.parent.startsWith("_")); },
  };
}

/* Change tracking for sync (platform/sync.js): every put or delete outside the "_" collections notes when it
   happened, in the "_meta" collection, keyed "parent\u0001id". A delete leaves a marker, so it can reach the
   other devices. Imported records keep time 0, so they never override newer work on another device. */
const PW_META = "_meta";

/* Field times (sync format 2). A paper record bundles independent things (cards, review schedule, topics, briefs,
   panel boxes), so sync merges it field by field instead of keeping the newest whole record: then grades made on
   the phone and a topic added on the Mac to the same paper both survive. Each save stamps only the fields that
   changed, in the record's own "_ft" ({field: time}); in the map fields below each entry has its own time
   ("srs:finding"), so each card's schedule merges on its own. A field or entry that was removed keeps its time in
   "_ft": that is its deletion marker, so it can't come back from an older copy. Records saved before field times
   existed fall back to the record's time (its _meta time), which is what sync compared before. */
const PW_FT_KINDS = new Set(["paper"]);
const PW_FT_MAPS = new Set(["srs", "figs", "briefs", "judge", "stats"]);
const PW_FT_SKIP = new Set(["_ft", "updated"]);
// JSON with sorted keys, so the same value always compares equal
function pwStable(v) {
  if (v === undefined) return "u";
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(pwStable).join(",") + "]";
  return "{" + Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => JSON.stringify(k) + ":" + pwStable(v[k])).join(",") + "}";
}
const pwHas = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k) && o[k] !== undefined;
// the time of one field (or map entry "srs:x") in a record, falling back to its map's time, then the record's
function pwFieldTime(ft, k, base) {
  if (ft && k in ft) return ft[k];
  const m = k.indexOf(":"); if (m > 0 && ft && k.slice(0, m) in ft) return ft[k.slice(0, m)];
  return base;
}
// a record about to be saved: stamp the fields that differ from the stored copy with now, keep the others' times
function pwStampFields(old, oldT, data, now) {
  if (!data || typeof data !== "object" || !PW_FT_KINDS.has(data.kind)) return data;
  const oft = (old && old._ft) || {}, ft = {};
  const one = (k, a, b, hadA, hasB) => {
    if (!old) { if (hasB) ft[k] = now; return; }
    if (pwStable(a) !== pwStable(b) || hadA !== hasB) ft[k] = now;            // changed, added or removed
    else if (hadA || k in oft) ft[k] = pwFieldTime(oft, k, oldT);            // unchanged (or still removed)
  };
  const keys = new Set([...Object.keys(old || {}), ...Object.keys(data), ...Object.keys(oft).filter(k => !k.includes(":"))]);
  for (const k of keys) {
    if (PW_FT_SKIP.has(k)) continue;
    if (PW_FT_MAPS.has(k)) {
      const a = (old && old[k]) || {}, b = data[k] || {};
      const sub = new Set([...Object.keys(a), ...Object.keys(b), ...Object.keys(oft).filter(x => x.startsWith(k + ":")).map(x => x.slice(k.length + 1))]);
      for (const s of sub) one(k + ":" + s, a[s], b[s], pwHas(a, s), pwHas(b, s));
      continue;
    }
    one(k, old && old[k], data[k], pwHas(old, k), pwHas(data, k));
  }
  return { ...data, _ft: ft };
}
// merge two copies of a record field by field: the later time wins each field or map entry. A side that lacks a
// field without a deletion marker (an older record that never had it) never wins that field. Ties: the same
// choice on every device (compare the values). Returns the merged record, with its _ft.
function pwMergeRecord(a, ta, b, tb) {
  const fa = a._ft || {}, fb = b._ft || {}, out = {}, ft = {};
  const pick = (k, va, vb, hasA, hasB, set) => {
    const tA = pwFieldTime(fa, k, ta), tB = pwFieldTime(fb, k, tb);
    const markA = hasA || k in fa, markB = hasB || k in fb;
    let useB;
    if (!markA) useB = true; else if (!markB) useB = false;
    else useB = tB > tA || (tB === tA && pwStable(vb) > pwStable(va));
    if (useB ? hasB : hasA) set(useB ? vb : va);
    if (useB ? markB : markA) ft[k] = useB ? tB : tA;
  };
  const keys = new Set([...Object.keys(a), ...Object.keys(b), ...[...Object.keys(fa), ...Object.keys(fb)].filter(k => !k.includes(":"))]);
  for (const k of keys) {
    if (PW_FT_SKIP.has(k)) continue;
    if (PW_FT_MAPS.has(k)) {
      const ma = a[k] || {}, mb = b[k] || {}, m = {};
      const subs = new Set([...Object.keys(ma), ...Object.keys(mb), ...[...Object.keys(fa), ...Object.keys(fb)].filter(x => x.startsWith(k + ":")).map(x => x.slice(k.length + 1))]);
      for (const s of subs) pick(k + ":" + s, ma[s], mb[s], pwHas(ma, s), pwHas(mb, s), v => { m[s] = v; });
      if (pwHas(a, k) || pwHas(b, k)) out[k] = m;
      continue;
    }
    pick(k, a[k], b[k], pwHas(a, k), pwHas(b, k), v => { out[k] = v; });
  }
  const up = Math.max(+a.updated || 0, +b.updated || 0); if (up) out.updated = up;
  out._ft = ft;
  return out;
}

function pwTracked(be) {
  const key = (parent, id) => parent + "\u0001" + id;
  const mark = (parent, id, m) => be.put(PW_META, key(parent, id), m);
  const touched = parent => { if (!parent.startsWith("_")) PW.sync?.changed(); };
  return {
    ...be, raw: be,
    async put(parent, id, data) {
      if (parent.startsWith("_")) return be.put(parent, id, data);
      const now = Date.now();
      if (data && PW_FT_KINDS.has(data.kind)) { const [old, m] = await Promise.all([be.get(parent, id), be.get(PW_META, key(parent, id))]); data = pwStampFields(old, m ? m.t || 0 : 0, data, now); }
      await be.put(parent, id, data); await mark(parent, id, { t: now }); touched(parent);
    },
    async del(parent, id) { await be.del(parent, id); if (!parent.startsWith("_")) { await mark(parent, id, { t: Date.now(), del: 1 }); touched(parent); } },
    // a copy from elsewhere (import, another device): keeps that copy's time
    async putAt(parent, id, data, t) { await be.put(parent, id, data); await mark(parent, id, { t }); },
    async delAt(parent, id, t) { await be.del(parent, id); await mark(parent, id, { t, del: 1 }); },
    async metas() { const m = new Map(); for (const r of await be.all(PW_META)) m.set(r.id, r.data); return m; },
    key,
  };
}

PW.makeDb = function (be) {
  const autoId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  const snap = rows => ({ docs: rows.map(r => ({ id: r.id, data: () => r.data })) });
  function query(path, order, lim) {
    return {
      orderBy(f) { return query(path, f, lim); },
      limit(n) { return query(path, order, n); },
      async get() {
        let rows = await be.all(path);
        if (order) rows.sort((a, b) => (a.data[order] ?? 0) < (b.data[order] ?? 0) ? -1 : (a.data[order] ?? 0) > (b.data[order] ?? 0) ? 1 : 0);
        if (lim) rows = rows.slice(0, lim);
        return snap(rows);
      }
    };
  }
  function collection(path) {
    return { path, ...query(path), doc: id => doc(path, id || autoId()) };
  }
  function doc(parent, id) {
    return {
      id, path: parent + "/" + id,
      async get() { const v = await be.get(parent, id); return { id, exists: !!v, data: () => v }; },
      set(v) { return be.put(parent, id, v); },
      // a device's first copy of a record that it didn't make itself (a paper opened before sync brought its record):
      // time 0, so any copy from another device wins over it
      setInitial(v) { return be.putAt ? be.putAt(parent, id, v, 0) : be.put(parent, id, v); },
      async update(patch) { const v = await be.get(parent, id); if (!v) throw new Error("no document " + id); return be.put(parent, id, { ...v, ...patch }); },
      delete() { return be.del(parent, id); },
      collection(sub) { return collection(parent + "/" + id + "/" + sub); },
    };
  }
  return { collection };
};

/* Until Nov 2026 the app's own saves skipped change tracking, so records edited since sync began carry no time
   (or none at all) and never won against the other device's copy. Once per device: give each untracked record
   the time it says it was last changed, so the newer copy wins at the next sync. */
async function pwStampUntracked(be) {
  if (await be.get(PW_META, "stamped-v1")) return;
  const metas = new Map(); for (const r of await be.all(PW_META)) metas.set(r.id, r.data);
  let n = 0;
  for (const r of await be.dump()) {
    const k = r.parent + "\u0001" + r.id, m = metas.get(k), d = r.data || {};
    const t = +(d.updated || d.at || d.created || 0);
    if (t > 0 && t <= Date.now() && (!m || !m.t)) { await be.put(PW_META, k, { t }); n++; }
  }
  await be.put(PW_META, "stamped-v1", { t: Date.now(), n });
  if (n) console.info("sync: stamped", n, "records");
}

PW.USER_COL = "data/users/local";
PW.dbReady = (async () => {
  let be;
  try { be = PW.desktop ? await pwDesktopBackend() : PW.native ? await pwSqliteBackend() : pwIdbBackend(); }
  catch (e) { PW.log.error("database", "SQLite unavailable, using a temporary store: " + (e && e.message)); PW.dbFallback = true; be = pwIdbBackend(); }
  PW.be = pwTracked(be);
  PW.sql = be.sql || null;
  // small key-value view on the same table, used by the Claude response cache
  PW.kv = { get: (col, id) => be.get(col, id), put: (col, id, v) => be.put(col, id, v) };
  // app saves go through the tracked backend, so every edit and delete gets a time and reaches the other devices
  PW.db = PW.makeDb(PW.be);
  await pwStampUntracked(be).catch(e => PW.log.error("sync", e));
  await PW.log?.load();
  return PW.db;
})();
