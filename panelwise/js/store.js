"use strict";
/* ---------- saved work (db, with local fallback) ---------- */
const D = { col: null, ready: false, recs: new Map(), topics: new Map(), status: new Map(), fav: new Map(), chain: new Map(), tm: new Map() };
const keyOf = id => "p~" + String(id).replace(/[^A-Za-z0-9_\-.~:@+]/g, "_").slice(0, 180);
const topicKey = n => "t~" + (n.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "topic");
async function initDb() {
  const MAPS = ["recs", "topics", "status", "fav", "asks", "teach"], before = {};
  for (const m of MAPS) before[m] = new Map(D[m] || []);      // what's here now, before anything is awaited
  try {
    if (!window.claude || !window.claude.use) return;
    const [db, user] = await Promise.all([window.claude.use("db"), window.claude.use("user")]);
    if (!db || !user) return;
    const uid = await user.id(); if (!uid) return;
    D.col = db.collection("data/users/" + uid);
    // loaded into new maps and swapped in at the end: a reload after a sync no longer leaves the saved work
    // empty while it runs (the library flashed empty, and a grade in that moment used stale data)
    const snap = await D.col.get();
    const nx = {}; for (const m of MAPS) nx[m] = new Map();
    for (const d of snap.docs) { const v = d.data(); if (!v) continue; if (v.kind === "topic") nx.topics.set(d.id, v); else if (v.kind === "paper") nx.recs.set(d.id, v); else if (v.kind === "status" && v.id) nx.status.set(v.id, v); else if (v.kind === "fav" && v.id) nx.fav.set(v.id, v); else if (v.kind === "ask") nx.asks.set(d.id, v); else if (v.kind === "teach") nx.teach.set(d.id, v); }
    // anything saved here while the database was being read is newer than what was read: keep it
    for (const m of MAPS) {
      for (const [k, v] of D[m] || []) if (before[m].get(k) !== v) nx[m].set(k, v);
      for (const k of before[m].keys()) if (!(D[m] || new Map()).has(k)) nx[m].delete(k);   // and anything deleted
    }
    for (const m of MAPS) D[m] = nx[m];
    D.ready = true;
    if (S.paper && !S.paper.demo) await hydrate(S.paper);
    render();
  } catch (e) { console.warn("Saved work unavailable", e); D.col = null; }
}
function enqueue(key, fn) {
  const prev = D.chain.get(key) || Promise.resolve();
  const p = prev.then(fn).catch(e => { console.warn("save failed", e); if (!enqueue.warned) { enqueue.warned = true; toast("Couldn't save a change on this device (database error). What you just did may not be kept; try it again. Settings shows the details.", 8000); PW.log?.error("save", e && e.message || e); } });
  D.chain.set(key, p); return p;
}
function allTopics() {
  const names = new Map();
  for (const t of D.topics.values()) names.set(t.name.toLowerCase(), t.name);
  for (const r of allRecs()) for (const t of r.tags || []) if (!names.has(t.toLowerCase())) names.set(t.toLowerCase(), t);
  return [...names.values()].sort((a, b) => a.localeCompare(b));
}
function localRecs() { const out = []; try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (/^pw:.+:\d+$/.test(k)) { const v = store.get(k); if (v && v.title) out.push({ kind: "paper", ...v, id: k.slice(3) }); } } } catch {} return out; }
function allRecs() { if (D.ready) return [...D.recs.values()]; return localRecs(); }
function recOf(id) { const r = D.recs.get(keyOf(id)); if (r) return r; const c = store.get("pw:" + id); return c ? { ...c, id } : null; }
function recordFor(P) {
  const it = L.meta.items.find(x => x.id === P.id) || {};
  return { kind: "paper", id: P.id, name: P.fileName || it.name || P.id.split(":")[0], title: P.title, year: it.year || null, folder: it.folder || "", authors: authorsFor(P),
    primer: P.primer || null, briefs: P.briefs || {}, judge: P.judge || recOf(P.id)?.judge || {}, stats: P.stats || recOf(P.id)?.stats || {}, figs: Object.fromEntries(P.figures.map(f => [f.n, f.det || null])), restate: P.restate || "", verdict: P.verdict || null,
    revealed: !!P.revealed, seen: [...(P.seen || [])], nfig: P.figures.length, lastOpened: P.lastOpened || Date.now(), tags: P.tags || [],
    // until the notes and chat have loaded (hydrate), keep the counts already saved instead of writing zeros
    nNotes: P.hydrated ? (P.notes || []).length : (recOf(P.id)?.nNotes || 0),
    nChat: P.hydrated ? S.chat.filter(m => m.content && !m.err).length : (recOf(P.id)?.nChat || 0), updated: Date.now(),
    disc: P.disc || recOf(P.id)?.disc || null,
    card: P.card || null, cards: P.cards || recOf(P.id)?.cards || [], cardImg: P.cardImg || null, srs: P.srs || recOf(P.id)?.srs || {},
    phone: P.phone !== undefined ? P.phone : (recOf(P.id)?.phone || null), phoneOff: !!P.phoneOff };
}
// the copy of a record kept in local storage (a fallback until the database has loaded). With the database, card
// images stay out of it: they are in the database, and at up to ~140 KB each they would fill local storage
function localCopy(rec) {
  const { kind, ...l } = rec;
  if (D.col) { delete l.cardImg; if (Array.isArray(l.cards)) l.cards = l.cards.map(c => c && c.img ? (({ img, ...r }) => r)(c) : c); }
  return l;
}
// initial: the paper's first record on this device, made by opening it, not by anything you did; it never
// overrides a copy from another device (see setInitial)
function persistPaper(P, { initial = false } = {}) {
  if (!P || P.demo) return;
  if (typeof BG_MEMO !== "undefined") BG_MEMO = null;   // the library groups look at saved records
  // the database's record, never the local-storage fallback (which has no card images)
  const rec = recordFor(P), cur = D.col ? D.recs.get(keyOf(P.id)) : recOf(P.id);
  // a paper that is no longer open (a primer, brief or panel boxes arriving after you switched papers): its
  // object here is an old copy, so what you change on screen (cards, schedule, topics, counts) comes from the
  // saved record, which has your later changes; only what background work writes comes from the paper
  if (P !== S.paper && cur) {
    for (const k of ["card", "cards", "cardImg", "srs", "tags", "seen", "revealed", "restate", "verdict", "nNotes", "nChat", "lastOpened", "phone", "phoneOff"]) if (k in cur) rec[k] = cur[k];
    for (const k of ["figs", "briefs", "stats", "judge"]) rec[k] = { ...(cur[k] || {}), ...Object.fromEntries(Object.entries(rec[k] || {}).filter(([, v]) => v)) };
    if (!rec.primer && cur.primer) rec.primer = cur.primer;
  }
  store.set("pw:" + P.id, localCopy(rec));
  if (!D.col) return;
  const key = keyOf(P.id); D.recs.set(key, rec);
  if (initial) { clearTimeout(D.tm.get(key)); enqueue(key, () => D.col.doc(key).setInitial(rec)); return; }
  clearTimeout(D.tm.get(key));
  // write the record as it is when the timer fires: a grade or a count saved in the meantime (patchRec) is in it
  D.tm.set(key, setTimeout(() => enqueue(key, () => D.col.doc(key).set(D.recs.get(key) || rec)), 700));
}
// notes and chat messages being saved right now: not in the database yet, so a reload must keep them
const PENDING_ADD = new Set();
async function addChild(P, sub, obj) {
  obj.at = Date.now(); if (typeof nbStale === "function") nbStale();
  if (P.demo) { obj._id = "d" + obj.at + Math.random(); return obj; }
  if (D.col) {
    const ref = D.col.doc(keyOf(P.id)).collection(sub).doc(); obj._id = ref.id;
    const { _id, ...body } = obj; PENDING_ADD.add(ref.id);
    enqueue(keyOf(P.id) + "/" + sub, () => ref.set(body)).finally(() => PENDING_ADD.delete(ref.id));
  } else { const k = "pw:" + P.id + ":" + sub; const a = store.get(k) || []; obj._id = "l" + obj.at; a.push(obj); store.set(k, a.slice(-400)); }
  return obj;
}
async function delChild(P, sub, id) {
  if (P.demo) return;
  if (typeof nbStale === "function" && sub !== "chat" && S.view !== "library") nbStale();
  if (D.col) enqueue(keyOf(P.id) + "/" + sub, () => D.col.doc(keyOf(P.id)).collection(sub).doc(id).delete());
  else { const k = "pw:" + P.id + ":" + sub; store.set(k, (store.get(k) || []).filter(x => x._id !== id)); }
}
// put a deleted note or highlight back under its own id (Undo): a new write, so it also comes back on the other device
async function restoreChild(paperId, sub, obj) {
  const { _id, ...body } = obj;
  if (D.col) return enqueue(keyOf(paperId) + "/" + sub, () => D.col.doc(keyOf(paperId)).collection(sub).doc(_id).set(body));
  const k = "pw:" + paperId + ":" + sub; const a = store.get(k) || [];
  if (!a.some(x => x._id === _id)) { a.push(obj); a.sort((x, y) => (x.at || 0) - (y.at || 0)); store.set(k, a); }
}
// change some fields of a note or highlight (by the paper's id, so it works without opening the paper)
async function updChild(paperId, sub, cid, patch) {
  if (D.col) {
    const ref = D.col.doc(keyOf(paperId)).collection(sub).doc(cid);
    await new Promise((res, rej) => enqueue(keyOf(paperId) + "/" + sub, async () => {
      try { const d = await ref.get(); if (d.exists) await ref.set({ ...d.data(), ...patch, edited: Date.now() }); res(); } catch (e) { rej(e); }
    }));
  } else { const k = "pw:" + paperId + ":" + sub; store.set(k, (store.get(k) || []).map(x => x._id === cid ? { ...x, ...patch, edited: Date.now() } : x)); }
}
async function listChildren(id, sub) {
  if (D.col) { try { const sn = await D.col.doc(keyOf(id)).collection(sub).orderBy("at").limit(500).get(); return sn.docs.map(d => ({ ...d.data(), _id: d.id })); } catch (e) { console.warn(e); return []; } }
  return store.get("pw:" + id + ":" + sub) || [];
}
async function hydrate(P) {
  const r = D.recs.get(keyOf(P.id));
  if (r) {
    // the saved record is the newest truth: every change here goes through persistPaper into it, and sync writes
    // the other device's newer edits into it. So it wins over what this open paper still holds in memory.
    P.primer = r.primer || P.primer; P.briefs = { ...(P.briefs || {}), ...(r.briefs || {}) }; P.judge = r.judge || P.judge || {}; P.stats = { ...(P.stats || {}), ...(r.stats || {}) }; P.restate = r.restate || P.restate; P.verdict = r.verdict || P.verdict;
    P.revealed = r.revealed || P.revealed; P.tags = r.tags || P.tags || []; (r.seen || []).forEach(n => P.seen.add(n));
    P.figures.forEach(f => { if (r.figs && r.figs[f.n]) f.det = r.figs[f.n]; });
    P.disc = r.disc || P.disc || null;
    P.card = r.card || P.card || null; P.cards = r.cards || P.cards || []; P.cardImg = r.cardImg || P.cardImg || null; P.srs = r.srs || P.srs || {};
    if (P.phone === undefined) P.phone = r.phone || null; P.phoneOff = !!r.phoneOff;
  }
  const [chat, notes, marks] = await Promise.all([listChildren(P.id, "chat"), listChildren(P.id, "notes"), listChildren(P.id, "marks")]);
  if (S.paper !== P) return;
  if (chat.length && !S.chat.length) S.chat = chat.map(m => ({ role: m.role, content: m.content, at: m.at, saved: m.saved, _id: m._id, old: true }));
  // notes added while these were loading (or while a sync reloads them) may not be in the database yet: keep them
  const loaded = new Set(notes.map(n => n._id));
  P.notes = [...notes, ...(P.notes || []).filter(n => PENDING_ADD.has(n._id) && !loaded.has(n._id))].sort((a, b) => (a.at || 0) - (b.at || 0));
  // highlights (shared with reading mode), keeping any made while these were loading
  const loadedM = new Set(marks.map(m => m._id));
  P.marks = [...marks, ...(P.marks || []).filter(m => PENDING_ADD.has(m._id) && !loadedM.has(m._id))];
  P.hydrated = true;
  // the library card shows the right note and chat counts again; only the counts, so re-saving doesn't stamp
  // older content with a newer time (which would undo the other device's edits on the next sync)
  const nNotes = notes.length, nChat = S.chat.filter(m => m.content && !m.err).length;
  if (!r) persistPaper(P, { initial: true });
  else if (r.nNotes !== nNotes || r.nChat !== nChat) patchRec(P.id, { nNotes, nChat });
  render(); renderChat();
}
async function setTags(P, tags) {
  P.tags = [...new Set(tags.map(t => t.trim()).filter(Boolean))];
  for (const t of P.tags) { const k = topicKey(t); if (D.col && !D.topics.has(k)) { const v = { kind: "topic", name: t, created: Date.now() }; D.topics.set(k, v); enqueue(k, () => D.col.doc(k).set(v)); } }
  persistPaper(P); renderTags();
}
function renderTags() {
  // on a paper the topics sit under its title (#phTags); the bar's #pTags stays for the other views' own use
  const P = S.paper, onPaper = !!P && PAPER_VIEWS.includes(S.view);
  const old = $("#pTags"); if (old && old.querySelector(".tchip, [data-act=addtag], .taginput")) old.innerHTML = "";
  const box = $("#phTags"); if (!box) return;
  if (!onPaper || P.demo) { box.innerHTML = ""; box.hidden = true; return; }
  box.hidden = false;
  const tags = P.tags || [];
  // typing a topic: a re-render (figure ready, sync, primer) must not rebuild the field under your fingers
  if (S.tagEdit && box.querySelector("#tagIn")) return;
  box.innerHTML = tags.map(t => `<span class="tchip"><button type="button" class="tgo" data-topic="${esc(t)}" title="Open this topic">${esc(t)}</button><button type="button" data-untag="${esc(t)}" aria-label="Remove topic ${esc(t)}">×</button></span>`).join("") +
    (S.tagEdit ? `<span class="tagedit"><input class="taginput" id="tagIn" placeholder="Topic, then Enter" aria-label="Add topic" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="done"><span class="tagsug" id="tagSug" role="listbox" aria-label="Your topics"></span></span>`
      : `<button type="button" class="btn quiet addtag" data-act="addtag"><span aria-hidden="true">+</span> Topic</button>`) +
    (P.synced ? `<span class="pill p1" title="Synced copy from your PC">Synced copy</span>` : "");
  if (S.tagEdit) setTimeout(() => $("#tagIn")?.focus(), 0);
}
// your earlier topics that match what you type (instead of a <datalist>, which misbehaves in the iPad web view on the Mac)
function tagSuggest() {
  const inp = $("#tagIn"), box = $("#tagSug"); if (!inp || !box || !S.paper) return;
  const q = inp.value.trim().toLowerCase(), have = S.paper.tags || [];
  const list = allTopics().filter(t => !have.includes(t) && (!q || t.toLowerCase().includes(q))).sort((a, b) => (b.toLowerCase().startsWith(q) - a.toLowerCase().startsWith(q)) || a.localeCompare(b)).slice(0, 6);
  box.innerHTML = list.map(t => `<button type="button" role="option" data-tagsug="${esc(t)}">${esc(t)}</button>`).join("");
}
document.addEventListener("input", e => { if (e.target.id === "tagIn") tagSuggest(); });
document.addEventListener("focusin", e => { if (e.target.id === "tagIn") tagSuggest(); });
// mousedown, so the field keeps focus (its focusout would close it first)
document.addEventListener("mousedown", e => { if (e.target.closest && e.target.closest("[data-tagsug]")) e.preventDefault(); });
document.addEventListener("click", e => {
  const b = e.target.closest && e.target.closest("[data-tagsug]"); if (!b || !S.paper) return;
  S.tagEdit = false; setTags(S.paper, [...(S.paper.tags || []), b.dataset.tagsug]);
});
function notesBox(P, figN) {
  const list = (P.notes || []).filter(n => figN === null ? true : n.fig === figN);
  const pinOn = figN && S.pinned && S.pinned.fig === figN ? `${figN}${S.pinned.panel}` : "";
  const where = P.demo ? "example paper: not kept" : D.col ? "saved with your library" : "saved in this browser";
  return `<div class="box notesbox"><h3><span>${figN ? `Your notes on Figure ${figN}` : "Your notes on this paper"}</span>${list.length ? `<span class="c">${list.length}</span>` : ""}</h3>
    <div class="notes">${list.map(n => noteHTML(n, true)).join("") || `<p class="note" style="margin:0">Nothing yet. Write what you conclude, doubt or want to check. Chat answers you save land here too.</p>`}</div>
    <div class="note-add"><textarea id="noteIn" aria-label="Your note" placeholder="${pinOn ? `A note on panel ${esc(pinOn)}…` : figN ? `A note on Figure ${figN}…` : "A note on this paper…"}"></textarea>
      <div class="nrow"><span class="note"><span id="noteWhere">${figN ? `Saved with ${pinOn ? `panel ${esc(pinOn)}` : `Figure ${figN}`}` : "Saved with this paper"}</span> · ${where}</span><button class="btn" type="button" data-act="addnote" data-fig="${figN || ""}">${pinOn ? `Save note on ${esc(pinOn)}` : "Save note"}</button></div></div></div>`;
}
function noteHTML(n, canDel, paperTitle) {
  const where = [n.fig ? `Fig. ${n.fig}${n.panel || ""}` : "", n.kind === "saved" ? "from chat" : "", fmtDate(n.at)].filter(Boolean).join(" · ");
  return `<div class="note-item"><div class="nm"><span>${paperTitle ? esc(paperTitle) + " · " : ""}${esc(where)}</span>${canDel ? `<button type="button" class="linkbtn danger" data-delnote="${esc(n._id)}" style="font-size:12px">Delete</button>` : ""}</div>${n.q ? `<div class="q">${esc(n.q)}</div>` : ""}<div>${n.kind === "saved" ? md(n.text) : esc(n.text).replace(/\n/g, "<br>")}</div></div>`;
}

