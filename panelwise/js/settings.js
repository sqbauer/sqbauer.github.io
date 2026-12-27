"use strict";
/* ---------- settings: API key, Papers folder, backups ---------- */
async function renderSettings() {
  if (PW.single) return renderWebSettings();
  $("#pTitle").textContent = "Settings"; $("#pSub").textContent = "Claude key, Papers folder, backups"; $("#pTags").innerHTML = "";
  const key = await PW.keys.get();
  if (S.view !== "settings") return;   // the Keychain read is async: the user may have moved on meanwhile
  const upd = PW.desktop ? await PW.plugin.updateStatus().catch(() => null) : null;
  if (S.view !== "settings") return;
  const folder = PW.files.folderName;
  const nRecs = allRecs().length;
  $("#main").innerHTML = `<section class="view settings">
    <h2>Settings</h2>

    <div class="card"><h3>Claude</h3>
      <p class="note">Summaries, panel detection, chat and card checks use your own Anthropic API key with ${esc(PW_MODEL)}. The key is stored ${PW.desktop ? "encrypted by Windows on this computer" : PW.sync.deviceName === "Mac" ? "in the Keychain" : "in the iPhone Keychain"} and is only sent to api.anthropic.com.</p>
      <p>${key ? `Key saved: <span class="mono">${esc(PW.keys.mask(key))}</span>` : `<strong>No key saved.</strong> Reading works without one; Claude features stay off.`}</p>
      <form id="keyForm" class="setrow" autocomplete="off">
        <input id="keyIn" type="password" placeholder="sk-ant-…" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Anthropic API key">
        <button class="btn primary" type="submit">${key ? "Replace key" : "Save key"}</button>
        ${key ? `<button class="btn" type="button" data-act="key-test">Test</button><button class="btn ghost" type="button" data-act="key-remove">Remove</button>` : ""}
      </form>
      <p class="note" id="keyNote">${PW.online() ? "" : "You're offline. Claude features need a connection; reading still works."}</p>
      ${PW.native ? "" : `<p class="note">Browser test mode: the key is kept in memory only and forgotten on reload.</p>`}
    </div>

    <div class="card"><h3>Appearance</h3>
      <div class="tags" role="group" aria-label="Appearance">${[["auto", "Automatic"], ["light", "Light"], ["dark", "Dark"]].map(([v, l]) => `<button type="button" class="chip" data-theme-set="${v}" aria-pressed="${pwTheme.get() === v}">${l}</button>`).join("")}</div>
      <p class="note" style="margin-top:8px">Automatic follows your ${PW.sync.deviceName}'s light or dark setting. Reading mode keeps its own look (Aa).</p>
    </div>

    <div class="card"><h3>Papers folder</h3>
      ${PW.native
        ? `<p>${folder ? `Connected: <strong>${esc(folder)}</strong> · ${L.meta.items.length} PDFs` : "No folder connected yet."}</p>
           <p class="note">Pick your Papers folder in iCloud Drive once. Panelwise keeps access to it and scans it and its subfolders each time it opens. Folders starting with "_" and "Claude outputs" are skipped.</p>
           <div class="setrow"><button class="btn ${folder ? "" : "primary"}" type="button" data-act="pickdir">${folder ? "Choose another folder" : "Choose Papers folder"}</button>${folder ? `<button class="btn" type="button" data-act="rescan">Rescan now</button>` : ""}</div>
           <label class="webremember"><input type="checkbox" id="jrOn" ${jrEnabled() ? "checked" : ""}> Show each paper's journal in the library. Panelwise looks it up on OpenAlex, once per paper, by its DOI or title (nothing else is sent).</label>`
        : `<p class="note">In a browser, pick the folder from the library each session.</p><div class="setrow"><button class="btn" type="button" data-act="pickdir">Choose Papers folder</button></div>`}
    </div>

    ${upd ? updatesHTML(upd) : ""}

    ${askIndexHTML()}

    ${typeof oaMineHTML === "function" ? oaMineHTML() : ""}

    ${aboutHTML(upd)}

    <div class="card"><h3>Saved work and backups</h3>
      <p>${nRecs} papers with saved work on this ${PW.native ? PW.sync.deviceName : "browser"}.</p>
      ${PW.native ? `<p class="note">A backup is written to <span class="mono">${esc(folder || "Papers")}/_panelwise/backup.json</span> when the app goes to the background${PW.backup.lastAt ? `, last at ${new Date(PW.backup.lastAt).toLocaleTimeString()}` : ""}. iCloud Drive keeps it in sync with your other devices.</p>
      <p class="note"><strong>Sync between your iPhone and Mac.</strong> Each device writes its changes to <span class="mono">_panelwise/sync2/</span> in the same folder and reads the other's, keeping the newest version of each change (a paper's cards, schedule, topics and notes merge separately). ${esc(PW.sync.status())}</p>
      <div class="setrow"><button class="btn" type="button" data-act="sync-now">Sync now</button></div>` : ""}
      ${healthHTML()}
      <div class="setrow">
        <button class="btn" type="button" data-act="export">Export backup</button>
        <button class="btn" type="button" data-act="import">Import backup…</button>
        <button class="btn" type="button" data-biball="1">Export BibTeX</button>
        <button class="btn" type="button" data-nbexport="all">Export notes as Markdown</button>
        <input type="file" id="importIn" accept="application/json,.json" hidden>
      </div>
      <p class="note">Import accepts the claude.ai export (panelwise_data.json) and this app's backups. Records are merged: the most recently updated copy wins.</p>
    </div>
  </section>`;
}

/* About: the disclaimer, where your data goes (privacy), the data sources and the open-source licences.
   The licence texts are www/vendor/NOTICES.txt, written by scripts/vendor.mjs from the packages themselves. */
function aboutHTML(u) {
  const dev = PW.desktop ? "computer" : PW.sync.deviceName === "Mac" ? "Mac" : "iPhone";
  return `<div class="card about"><h3>About, privacy and licences</h3>
    <p>Panelwise${u && u.app ? ` ${esc(u.app)}` : ""} · a reader for scientific papers by Staf Bauer.</p>
    <details><summary>Disclaimer</summary>
      <p class="note">Panelwise is provided as is, without warranty of any kind. Summaries, figure explanations, card checks and answers are written by an AI model (Claude) and can be wrong or incomplete: check them against the paper before you rely on them. You are responsible for having the right to read and store the PDFs you open in Panelwise; the app only reads files you already have and doesn't share them.</p>
    </details>
    <details><summary>Privacy: where your data goes</summary>
      <p class="note">Panelwise has no account and no server, and sends nothing to its maker: no analytics, tracking or crash reports. Your PDFs, notes, cards and progress stay on this ${dev} and in your own Papers folder (which your cloud service, such as iCloud, may sync). Panelwise only contacts these services, and only for the features named:</p>
      <ul class="note about-list">
        <li><strong>Anthropic (Claude)</strong>, with your own API key, when you use a Claude feature: the text of the paper or figure involved and what you typed. Anthropic's privacy policy and commercial terms apply (anthropic.com/legal).</li>
        <li><strong>OpenAlex</strong> (openalex.org): a paper's DOI or title, to look up its journal, citation and open-access copies; your ORCID iD if you use "My papers". Journal lookups can be turned off under Papers folder.</li>
        <li><strong>Europe PMC</strong> (europepmc.org): search words and DOIs, to find open-access full texts and related papers.</li>
        <li><strong>Publishers and repositories</strong>: only when you download an open-access PDF or open a link.</li>
        ${PW.desktop ? `<li><strong>GitHub</strong> (github.com): to check for and download updates, with the token you saved.</li>` : ""}
      </ul>
      <p class="note">Each request goes straight from this ${dev} to that service. Your API key ${PW.desktop ? "is stored encrypted by Windows" : "is stored in the Keychain"} and is only sent to Anthropic.</p>
    </details>
    <details><summary>Data sources</summary>
      <p class="note">Brain outlines are derived from the Allen Mouse Brain Common Coordinate Framework (CCFv3), © Allen Institute, used for non-commercial purposes under the Allen Institute Terms of Use: Wang Q, et al. (2020) The Allen Mouse Brain Common Coordinate Framework: A 3D Reference Atlas. <em>Cell</em> 181(4): 936–953. Journal names and citations: OpenAlex (CC0). Open-access full texts: Europe PMC.</p>
    </details>
    <details id="aboutLic"><summary>Open-source licences</summary>
      <p class="note">Panelwise is built with PDF.js, the Anthropic SDK, ${PW.desktop ? "Electron, better-sqlite3, electron-updater" : "Capacitor, Capacitor SQLite"} and the fonts Archivo and STIX Two Text, each under its own licence (Apache 2.0, MIT, SIL Open Font License). The full texts:</p>
      <pre class="about-lic">Loading…</pre>
    </details>
  </div>`;
}
// the licence texts are long: read them the first time the section is opened
document.addEventListener("toggle", e => {
  if (e.target.id !== "aboutLic" || !e.target.open) return;
  const pre = e.target.querySelector(".about-lic"); if (!pre || pre.dataset.done) return;
  fetch("vendor/NOTICES.txt").then(r => r.ok ? r.text() : Promise.reject(new Error(r.status))).then(t => { pre.textContent = t; pre.dataset.done = "1"; })
    .catch(() => { pre.textContent = "The licence texts couldn't be loaded."; });
}, true);

/* Updates (Windows app only): new versions come from the releases of the private GitHub repository, so the app
   needs a token that can read it. It is pasted once, stored encrypted by Windows, and never shown again. */
function updatesHTML(u) {
  const ago = t => t ? new Date(t).toLocaleString([], { dateStyle: "short", timeStyle: "short" }) : "";
  const line = {
    "no-token": "Add a GitHub token below to get updates.",
    checking: "Checking for a new version…",
    current: `You have the newest version${u.at ? ` (checked ${ago(u.at)})` : ""}.`,
    downloading: `Downloading Panelwise ${esc(u.version || "")}… ${u.percent || 0}%`,
    ready: `Panelwise ${esc(u.version || "")} is downloaded.`,
    error: `Couldn't check for updates: ${esc(u.error || "unknown error")}`,
    unavailable: "Updates work in the installed app (not in a test run).",
  }[u.status] || (u.hasToken ? "Panelwise checks for updates when it starts and every few hours." : "Add a GitHub token below to get updates.");
  return `<div class="card"><h3>Updates</h3>
    <p>Version <strong>${esc(u.app || "")}</strong>. ${line}</p>
    <div class="setrow">
      ${u.status === "ready" ? `<button class="btn primary" type="button" data-act="upd-install">Restart and update</button>` : ""}
      ${u.hasToken ? `<button class="btn" type="button" data-act="upd-check" ${u.status === "checking" || u.status === "downloading" ? "disabled" : ""}>Check for updates</button>` : ""}
    </div>
    <form id="tokForm" class="setrow" autocomplete="off">
      <input id="tokIn" type="password" placeholder="github_pat_…" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="GitHub token">
      <button class="btn ${u.hasToken ? "" : "primary"}" type="submit">${u.hasToken ? "Replace token" : "Save token"}</button>
      ${u.hasToken ? `<button class="btn ghost" type="button" data-act="upd-tokdel">Remove</button>` : ""}
    </form>
    <p class="note">${u.hasToken ? "A token is saved (encrypted by Windows on this computer)." : "No token saved."} To make one: on github.com go to Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token. Under Repository access choose <em>Only select repositories</em> → panelwise, under Permissions set <em>Contents</em> to <em>Read-only</em>, and pick an expiry (up to a year). It can only read this repository.</p>
  </div>`;
}

// Ask your library: the search index on this device
function askIndexHTML() {
  if (!PW.native) return "";
  const c = aixCounts();
  return `<div class="card"><h3>Ask your library</h3>
    <p>${c.done} of ${c.total} papers are searchable on this ${PW.sync.deviceName}.${AIX.busy ? ` Indexing ${esc(AIX.step || "…")}` : ""}</p>
    <p class="note">A paper becomes searchable once its text has been read: when you open it, or here. Reading the rest takes a while (a few seconds per paper); keep the app open. The index stays on this device.</p>
    <div class="setrow">${c.done < c.total ? `<button class="btn" type="button" data-askidx="read" ${AIX.busy ? "disabled" : ""}>Read and index the other ${c.total - c.done}</button>` : ""}${AIX.busy ? `<button class="btn quiet" type="button" data-askidx="stop">Stop</button>` : ""}</div></div>`;
}
// is everything working? the last good sync and backup, and the last error, from PW.log
function healthHTML() {
  const ago = t => { if (!t) return "not yet"; const m = Math.round((Date.now() - t) / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(t).toLocaleDateString(); };
  const e = PW.log.last(), ok = PW.log.ok;
  return `<div class="health">
    ${PW.native ? `<p class="note">Last sync: <strong>${ago(ok.sync)}</strong> · last backup: <strong>${ago(ok.backup)}</strong></p>` : ""}
    ${PW.dbFallback ? `<p class="note warn"><strong>Your saved work couldn't be opened</strong>, so this session uses a temporary store. Sync and backups are paused until you restart the app; your saved work and backups are kept.</p>` : ""}
    <p class="note">${e ? `Last problem (${ago(e.t)}): ${esc(e.where)}: ${esc(e.msg)}` : "No problems logged."} ${PW.log.items.length ? `<button type="button" class="linkbtn" data-act="copylog">Copy the log</button>` : ""}</p></div>`;
}

async function settingsAction(act) {
  if (act === "key-remove") { await PW.keys.set(""); await PW.reloadClaude(); toast("API key removed"); renderSettings(); }
  else if (act === "key-test") {
    const n = $("#keyNote"); n.textContent = "Testing…";
    try { const s = await window.claude.use("sample"); const r = await s("Reply with the single word OK.", { maxTokens: 200 }); n.textContent = /ok/i.test(r.text) ? "Connected to Claude ✓" : "Connected, but the answer was unexpected."; }
    catch (e) { n.textContent = errCopy(e); }
  }
  else if (act === "rescan") { await PW.files.scan(); }
  else if (act === "sync-now") {
    toast("Syncing…");
    const n = await PW.sync.run(); await PW.sync.write(true);
    if (!n) toast("Up to date. Your changes are in the sync folder for your other devices.");
    renderSettings();
  }
  else if (act === "export") {
    const data = JSON.stringify(await PW.backup.exportData());
    const name = `panelwise-backup-${new Date().toISOString().slice(0, 10)}.json`;
    if (PW.native) {
      if (!PW.files.folderName) { toast("Choose your Papers folder first; the backup is saved there."); return; }
      await PW.files.writeText(PW.backup.DIR + "/" + name, data);
      toast(`Saved ${PW.files.folderName}/${PW.backup.DIR}/${name}`, 5000);
    } else {
      const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([data], { type: "application/json" })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }
  }
  else if (act === "import") $("#importIn").click();
  else if (act === "upd-check") {
    const p = PW.plugin.updateCheck(); setTimeout(() => S.view === "settings" && renderSettings(), 300);
    await p; if (S.view === "settings") renderSettings();
  }
  else if (act === "upd-install") await PW.plugin.updateInstall();
  else if (act === "upd-tokdel") { await PW.plugin.updateToken({ token: "" }); toast("Token removed"); renderSettings(); }
  else if (act === "copylog") { try { await navigator.clipboard.writeText(PW.log.text()); toast("Log copied"); } catch { toast("Couldn't copy the log."); } }
}

document.addEventListener("click", e => {
  const b = e.target.closest && e.target.closest("[data-theme-set]"); if (!b) return;
  pwTheme.set(b.dataset.themeSet);
  $$("[data-theme-set]").forEach(x => x.setAttribute("aria-pressed", String(x === b)));
});
document.addEventListener("click", e => {
  const b = e.target.closest && e.target.closest("[data-askidx]"); if (!b) return;
  if (b.dataset.askidx === "stop") { AIX.stop = true; return; }
  let last = 0;
  aixFill({ read: true, onStep: () => { if (S.view === "settings" && Date.now() - last > 1500) { last = Date.now(); renderSettings(); } } }).then(() => { if (S.view === "settings") renderSettings(); toast("Your library is searchable."); });
  setTimeout(() => S.view === "settings" && renderSettings(), 300);
});
document.addEventListener("submit", async e => {
  if (e.target.id !== "keyForm") return;
  e.preventDefault();
  const v = $("#keyIn").value.trim(); $("#keyIn").value = "";
  if (!/^sk-ant-/.test(v)) { toast("That doesn't look like an Anthropic API key (it starts with sk-ant-)."); return; }
  try { await PW.keys.set(v, !!$("#keyRemember")?.checked); }
  catch (err) { toast("Couldn't save the key" + (err && err.message ? `: ${err.message}` : "."), 6000); return; }
  await PW.reloadClaude(); toast("API key saved"); renderSettings();
});
document.addEventListener("submit", async e => {
  if (e.target.id !== "tokForm") return;
  e.preventDefault();
  const v = $("#tokIn").value.trim(); $("#tokIn").value = "";
  if (!/^(github_pat_|ghp_)[A-Za-z0-9_]{20,}$/.test(v)) { toast("That doesn't look like a GitHub token (it starts with github_pat_)."); return; }
  toast("Token saved. Checking for updates…");
  try { const r = await PW.plugin.updateToken({ token: v }); if (r.status === "error") toast(`Couldn't check for updates: ${r.error}`, 7000); }
  catch (err) { toast("Couldn't save the token" + (err && err.message ? `: ${err.message}` : "."), 6000); }
  if (S.view === "settings") renderSettings();
});
document.addEventListener("change", async e => {
  if (e.target.id !== "importIn" || !e.target.files[0]) return;
  const f = e.target.files[0]; e.target.value = "";
  try { const n = await PW.backup.importData(await f.text(), { manual: true }); await PW.reloadSaved(); toast(`Imported ${n} records`); renderSettings(); }
  catch (err) { console.warn(err); toast("Couldn't read that file as a Panelwise backup."); }
});
