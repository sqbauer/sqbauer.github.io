"use strict";
/* ---------- platform: your Papers folder ----------
   In the app: pick a folder once (e.g. iCloud Drive/Papers), keep access through a security-scoped
   bookmark, scan it recursively and read a PDF only when it is opened. The scan returns lightweight
   File-like objects so library.js (onFolderPicked, extractMeta, handleFile) runs unchanged.
   In a browser: the original <input webkitdirectory> picker. */

function pwLazyFile(e) {
  // e: { path: "Papers/Imported/x.pdf", name, size, mtime }
  return {
    name: e.name, size: e.size, lastModified: e.mtime, type: "application/pdf", webkitRelativePath: e.path,
    async arrayBuffer() {
      if (PW.desktop) { const b = await PW.plugin.readBytes({ path: e.path }); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); }
      const r = await PW.plugin.readFile({ path: e.path });          // copies the file into the app's temp folder
      const res = await fetch(window.PWDeps.Capacitor.convertFileSrc(r.url));
      if (!res.ok) throw new Error("read " + res.status);
      return res.arrayBuffer();
    }
  };
}

PW.files = {
  folderName: null,
  // returns true when a folder is connected (after picking it, or restored from the bookmark)
  async restore() {
    if (!PW.native) return false;
    // L.booted: the library knows whether the folder came back (or access was lost) and can say so
    try { const r = await PW.plugin.restoreFolder(); this.folderName = r.name || null; return !!r.name; } catch { return false; }
    finally { L.booted = true; if (S.view === "library") renderLibrary(); }
  },
  async pick() {
    if (!PW.native) { $("#dirIn").click(); return; }
    try {
      const r = await PW.plugin.pickFolder();
      if (!r || !r.name) return;                                   // cancelled
      this.folderName = r.name;
      await this.scan();
      // a folder picked for the first time on this device: bring in what the other devices have synced
      PW.sync.run().then(() => PW.backup.firstRunImport()).catch(e => PW.log.error("import", e));
    } catch (e) { console.warn(e); toast("Couldn't open that folder. Try picking it again." + (e && e.message ? ` (${e.message})` : ""), 8000); }
  },
  async scan() {
    if (!PW.native || !this.folderName) return false;
    // the library shows its own scanning state (L.scanning); the dialog is only for Settings
    L.scanning = true; L.lost = false; if (S.view === "library") renderLibrary();
    const ui = $("#progress"); ui.hidden = S.view !== "settings"; $("#progTitle").textContent = "Scanning " + this.folderName; $("#progList").innerHTML = `<li class="run">Listing PDFs in the folder and its subfolders</li>`; $("#progNote").textContent = "";
    try {
      const t0 = Date.now();
      const r = await PW.plugin.scanFolder();
      ui.hidden = true;
      // A scan can finish long after it started (a large iCloud folder). If a paper has been opened meanwhile,
      // update the library quietly: onFolderPicked would otherwise switch the screen back to the library.
      const away = S.view !== "library" && S.view !== "settings";
      onFolderPicked(r.files.map(pwLazyFile), { quiet: away });
      return true;
    } catch (e) {
      ui.hidden = true; console.warn(e);
      L.scanning = false; L.lost = true; if (S.view === "library") renderLibrary();
      toast(/bookmark|access|permission/i.test(e.message || "") ? "Lost access to your Papers folder. Pick it again in Settings." : "Couldn't scan the Papers folder.", 5000);
      return false;
    }
  },
  // text files inside the picked folder, used for _panelwise/backup.json and the first-run import
  async readText(rel) { if (!PW.native) return null; try { return (await PW.plugin.readText({ path: rel })).text; } catch { return null; } },
  async writeText(rel, text) { if (!PW.native) return false; await PW.plugin.writeText({ path: rel, text }); return true; },
};

// the original PDF of the open paper, as it is: in the app through Quick Look (from there: Preview, Books,
// Files), in a browser in a new tab
async function openOriginalPdf(P) {
  const it = L.meta.items.find(x => x.id === P.id);
  const f = (S.openFile && S.openFile.id === P.id && S.openFile.file) || (it && L.files.get(it.path)) || null;
  if (!f) { toast("This paper's PDF isn't in your Papers folder (moved, renamed, or not downloaded from iCloud yet).", 6000); return; }
  if (PW.native && f.webkitRelativePath && PW.plugin.openFile) {
    toast("Opening the PDF…", 15000);
    try { await PW.plugin.openFile({ path: f.webkitRelativePath }); $("#toast").hidden = true; }
    catch (e) { toast("Couldn't open the PDF." + (e && e.message ? ` (${e.message})` : ""), 6000); }
    return;
  }
  const url = URL.createObjectURL(f instanceof Blob ? f : new Blob([await f.arrayBuffer()], { type: "application/pdf" }));
  const a = document.createElement("a"); a.href = url; a.target = "_blank"; a.rel = "noopener"; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
function pickFolderAction() { PW.files.pick(); }
