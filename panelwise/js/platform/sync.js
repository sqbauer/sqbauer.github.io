"use strict";
/* ---------- platform: sync between your devices through the Papers folder ----------
   No server and no account: each device writes everything it has to its own file,
   Papers/_panelwise/sync/<device>.json, and iCloud Drive carries the folder to your other devices. Each device
   reads the others' files and keeps, record by record, whichever copy changed last (deletions included).
   A device only ever writes its own file, so two devices never overwrite each other's.
   What travels: saved papers, notes, chats, highlights, topics, feed cards, and reading positions and
   key sentences ("pwread:"). Caches ("_" collections: parsed text, Claude responses) stay on each device.
   Format 2 (Dec 2026): paper records merge field by field (db.js, pwMergeRecord). Its files live in their own
   folder, so an app still on format 1 never reads them and can't overwrite anything with whole records; this app
   doesn't read format-1 files either, and says which device needs updating. */
const PW_SYNC_V = 2;
PW.sync = {
  DIR: "_panelwise/sync2",
  OLD_DIR: "_panelwise/sync",                // format 1: only looked at to tell you a device still needs updating
  dirty: true,           // something changed since this device last wrote its file
  lastWrite: 0, lastRead: 0, peers: {},

  get device() {
    let d = null; try { d = localStorage.getItem("pw:device"); } catch {}
    if (!d) { d = Math.random().toString(36).slice(2, 10); lsSet("pw:device", d); }
    return d;
  },
  // a Mac running the iPad app has a mouse or trackpad; the phone doesn't
  get deviceName() { return PW.desktop ? (window.pwDesktop.platform === "win32" ? "Windows PC" : "computer") : matchMedia("(hover: hover) and (pointer: fine)").matches ? "Mac" : "iPhone"; },
  // not on the temporary store (PW.dbFallback: the real database didn't open): its data can be out of date,
  // and writing it out would spread that to the other device
  ready() { return PW.native && PW.files.folderName && PW.be && PW.be.metas && !PW.dbFallback; },

  changed() { this.dirty = true; clearTimeout(this._t); this._t = setTimeout(() => this.write(), 5000); },

  // a message about sync, shown once per launch
  notify(m) { this._said = this._said || new Set(); if (this._said.has(m)) return; this._said.add(m); PW.log?.error("sync", m); if (typeof toast === "function") toast(m, 9000); },

  /* Before format 2 first reads or writes anything on this device: a full copy of the saved data, next to the
     other backups (Papers/_panelwise/backups/before-sync-v2-<device>-<date>.json; import it in Settings). It is
     read back to check it, and until that has worked, sync doesn't run. */
  async backupFirst() {
    if (this._backedUp || await PW.be.get(PW_META, "sync-v2-backup")) return this._backedUp = true;
    try {
      const docs = (await PW.be.dump()).map(r => ({ parent: r.parent, id: r.id, data: r.data }));
      const metas = await PW.be.metas();
      // date and time in the name, and never over an existing file: an earlier backup is never replaced
      const stamp = new Date(Date.now()).toISOString().slice(0, 19).replace(/[T:]/g, "-");
      let name = `_panelwise/backups/before-sync-v2-${this.device}-${stamp}.json`;
      for (let i = 2; await PW.files.readText(name); i++) name = `_panelwise/backups/before-sync-v2-${this.device}-${stamp}-${i}.json`;
      const json = JSON.stringify({ exported: new Date(Date.now()).toISOString(), source: "Panelwise, before sync format 2", version: 1, docs, metas: [...metas], reading: PW.backup.readingState() });
      await PW.files.writeText(name, json);
      const back = await PW.files.readText(name);
      if (!back || JSON.parse(back).docs.length !== docs.length) throw new Error("the backup didn't read back");
      await PW.be.put(PW_META, "sync-v2-backup", { t: Date.now(), file: name, n: docs.length });
      return this._backedUp = true;
    } catch (e) {
      this.notify("Sync is paused: Panelwise couldn't save a backup of your data first. Check that the Papers folder is available.");
      console.warn("sync: backup before format 2 failed", e);
      return false;
    }
  },

  /* ---- write this device's file ---- */
  async write(force) {
    if (!this.ready() || this._busy) return;
    const reading = PW.backup.readingState(), rkey = JSON.stringify(reading);
    if (!this.dirty && !force && rkey === this._lastReading) return;
    this._busy = true;
    if (!await this.backupFirst()) { this._busy = false; return; }
    try {
      const metas = await PW.be.metas(), docs = [];
      for (const r of await PW.be.dump()) {
        const m = metas.get(PW.be.key(r.parent, r.id));
        docs.push({ p: r.parent, i: r.id, t: m ? m.t : 0, d: r.data });
      }
      for (const [k, m] of metas) if (m.del) { const [p, i] = k.split("\u0001"); docs.push({ p, i, t: m.t, del: 1 }); }
      const file = { v: PW_SYNC_V, device: this.device, name: this.deviceName, at: Date.now(), docs, reading };
      await PW.files.writeText(`${this.DIR}/${this.device}.json`, JSON.stringify(file));
      this.dirty = false; this._lastReading = rkey; this.lastWrite = Date.now(); PW.log.success("sync");
    } catch (e) { PW.log.error("sync", "write: " + (e && e.message)); }
    finally { this._busy = false; }
  },

  /* ---- read the other devices' files and keep the newest copy of each record ---- */
  async read() {
    if (!this.ready() || this._reading) return 0;
    this._reading = true; let n = 0;
    try {
      if (!await this.backupFirst()) return 0;
      let list = [];
      try { list = (await PW.plugin.listDir({ path: this.DIR })).files || []; } catch {}   // no sync folder yet
      await this.checkOldDevices(list);
      if (!list.length) return 0;
      const metas = await PW.be.metas();
      let have = null;                                    // records that exist here without a time (older than sync)
      for (const f of list) {
        if (!/\.json$/.test(f.name) || f.name === this.device + ".json") continue;
        const seen = this.peers[f.name];
        if (f.current === false) continue;                // iCloud is fetching a newer version: read it next time
        if (seen && seen.mtime === f.mtime) continue;     // unchanged since the last read
        const txt = await PW.files.readText(`${this.DIR}/${f.name}`);
        if (!txt) continue;                               // iCloud is still downloading it: next time
        let file; try { file = JSON.parse(txt); } catch { continue; }
        if (!file || !Array.isArray(file.docs)) continue;
        if (+file.v > PW_SYNC_V) { this.notify(`Your ${file.name || "other device"} uses a newer version of Panelwise's sync. Update Panelwise on this device to sync with it; nothing was changed here.`); continue; }
        if (+file.v !== PW_SYNC_V) continue;
        if (!have) { have = new Set(); for (const r of await PW.be.dump()) have.add(PW.be.key(r.parent, r.id)); }
        for (const e of file.docs) {
          if (!e || !e.p || !e.i || e.p.startsWith("_")) continue;
          const k = PW.be.key(e.p, e.i), m = metas.get(k);
          const mine = m ? m.t : have.has(k) ? 0 : -1;
          // a paper record that both devices have: merge it field by field, whichever copy is newer overall
          if (!e.del && e.d && PW_FT_KINDS.has(e.d.kind) && !(m && m.del) && mine >= 0) {
            const [cur, fm] = await Promise.all([PW.be.get(e.p, e.i), PW.be.get(PW_META, k)]);   // as it is now, not at the start
            if (cur && cur.kind === e.d.kind) {
              const merged = pwMergeRecord(cur, fm ? fm.t : mine, e.d, e.t);
              if (pwStable(merged) === pwStable(cur)) continue;
              const t = Math.max(fm ? fm.t : mine, e.t);
              await PW.be.putAt(e.p, e.i, merged, t); metas.set(k, { t }); n++;
              continue;
            }
          }
          if (!(e.t > mine)) continue;                     // ours is as new or newer
          // saved here since this read began (a grade while a large file was being read): keep it
          const fm = await PW.be.get(PW_META, k);
          if (fm && fm.t > mine && !(e.t > fm.t)) { metas.set(k, fm); continue; }
          if (e.del) { if (m && m.del) continue; await PW.be.delAt(e.p, e.i, e.t); }
          else await PW.be.putAt(e.p, e.i, e.d, e.t);
          metas.set(k, { t: e.t, del: e.del ? 1 : undefined }); n++;
        }
        if (file.reading) n += PW.backup.restoreReading(file.reading);
        this.peers[f.name] = { mtime: f.mtime, name: file.name || "another device", at: file.at };
      }
      this.lastRead = Date.now();
    } catch (e) { PW.log.error("sync", "read: " + (e && e.message)); }
    finally { this._reading = false; }
    return n;
  },

  // read, and if anything came in, show it; then write our own file
  async run() {
    const n = await this.read();
    if (n) {
      await PW.reloadSaved();
      if (S.paper && !S.paper.demo && typeof hydrate === "function") await hydrate(S.paper);
      if (typeof render === "function" && S.view !== "settings") render();
      toast(`Synced ${n} change${n === 1 ? "" : "s"} from your ${this.lastPeerName()}`);
    }
    await this.write();
    return n;
  },
  // a device that still writes format 1 (and nothing in format 2) runs the older app: say so
  async checkOldDevices(list) {
    let old = []; try { old = (await PW.plugin.listDir({ path: this.OLD_DIR })).files || []; } catch { return; }
    const now2 = new Set(list.map(f => f.name));
    for (const f of old) {
      if (!/\.json$/.test(f.name) || f.name === this.device + ".json" || now2.has(f.name)) continue;
      let name = "other device"; try { name = JSON.parse(await PW.files.readText(`${this.OLD_DIR}/${f.name}`) || "{}").name || name; } catch {}
      this.notify(`Your ${name} still runs an older version of Panelwise, so it isn't syncing with this one. Update Panelwise on your ${name}; nothing it has is lost.`);
    }
  },
  lastPeerName() { const p = Object.values(this.peers).sort((a, b) => (b.at || 0) - (a.at || 0))[0]; return p ? p.name : "other device"; },
  status() {
    const peers = Object.values(this.peers);
    if (!peers.length) return "No other device has synced yet.";
    return peers.map(p => `${p.name}: last change ${p.at ? new Date(p.at).toLocaleString() : "unknown"}`).join(" · ");
  },
};

// sync when the app comes to the front, when it goes to the background, and every two minutes while open
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") PW.sync.run(); else PW.sync.write();
});
setInterval(() => { if (document.visibilityState === "visible") PW.sync.run(); }, 2 * 60 * 1000);
