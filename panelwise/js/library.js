"use strict";
/* ---------- library ---------- */
const L = { files: new Map(), meta: store.get("pw:lib") || { folder: "", scannedAt: 0, items: [] }, q: "", field: "all", folderSel: "*", sort: "added", queue: false };
function openFromLibrary(keyOrId) {
  const groups = buildGroups();
  const gr = groups.find(g => g.key === keyOrId) || groups.find(g => g.id === keyOrId || g.members.some(m => m.id === keyOrId));
  const f = gr ? fileForGroup(gr) : null;
  if (!f) { toast(PW.native ? "This paper isn't in your Papers folder." : "Re-select the folder to open this paper."); if (!PW.native) pickFolderAction(); return; }
  handleFile(f, gr.id);
}
function saveLib() { BG_MEMO = null; store.set("pw:lib", L.meta); }
// quiet: a rescan while a paper is open updates the library without switching the screen to it
function onFolderPicked(list, { quiet = false } = {}) {
  BG_MEMO = null; L.scanning = false; L.lost = false;
  // skip helper folders such as _duplicates (anything starting with "_") and "Claude outputs"
  const pdfs = [...list].filter(f => /\.pdf$/i.test(f.name) && !(f.webkitRelativePath || "").split("/").slice(1, -1).some(seg => seg.startsWith("_") || seg === "Claude outputs"));
  if (!pdfs.length) { toast("No PDFs found in that folder."); return; }
  const old = new Map(L.meta.items.map(it => [it.id, it]));
  L.files.clear();
  const items = pdfs.map(f => {
    const rel = f.webkitRelativePath || f.name, parts = rel.split("/");
    const id = `${f.name}:${f.size}`; L.files.set(rel, f);
    const o = old.get(id) || {};
    return { id, path: rel, name: f.name, folder: parts.slice(1, -1).join(" / "), size: f.size, mtime: f.lastModified, title: o.title || null, year: o.year || null, authors: o.authors || [], head: o.head || "", doi: o.doi || null, tried: o.tried || false, mv: o.mv || 0 };
  });
  L.meta = { folder: (pdfs[0].webkitRelativePath || "").split("/")[0] || "Papers", scannedAt: Date.now(), items };
  saveLib();
  if (!quiet) { S.view = "library"; render(); }
  else if (S.view === "library") renderLibList();
  runMetaQueue();
}
const pathOf = it => it.path || it.id;
const hasFile = it => L.files.has(pathOf(it));
const normTitle = t => (t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 160);
function groupKey(it) {
  const nt = normTitle(it.title);
  if (nt.length >= 25) return "t:" + nt;
  if (it.doi) return "doi:" + it.doi;
  return "f:" + it.id;
}
// a render asks for the groups several times; build them once per task (never across tasks, so they can't go stale)
let BG_MEMO = null;
function buildGroups() {
  if (BG_MEMO) return BG_MEMO;
  BG_MEMO = buildGroupsNow(); setTimeout(() => { BG_MEMO = null; }, 0);
  return BG_MEMO;
}
function buildGroupsNow() {
  const g = new Map();
  for (const it of L.meta.items) { const k = groupKey(it); if (!g.has(k)) g.set(k, []); g.get(k).push(it); }
  // a DOI group and a title-only group can be the same paper: merge by title
  const byTitle = new Map();
  for (const [k, members] of [...g.entries()]) {
    const nt = normTitle(members.find(m => m.title)?.title);
    if (nt.length < 25) continue;
    if (byTitle.has(nt) && byTitle.get(nt) !== k) { const into = byTitle.get(nt); g.get(into).push(...members); g.delete(k); }
    else byTitle.set(nt, k);
  }
  const out = [];
  for (const [key, members] of g) {
    const withRec = members.find(m => recOf(m.id));
    const newest = [...members].sort((a, b) => b.mtime - a.mtime)[0];
    const rep = withRec || newest;
    const best = members.find(m => m.title) || rep;
    const sizes = new Set(members.map(m => m.size));
    out.push({ key, members, id: rep.id, rep, title: best.title, year: best.year || members.find(m => m.year)?.year, authors: (members.find(m => m.authors && m.authors.length) || rep).authors || [],
      head: members.map(m => m.head || "").join(" "), doi: members.find(m => m.doi)?.doi, name: rep.name, folders: [...new Set(members.map(m => m.folder))], mtime: Math.max(...members.map(m => m.mtime)),
      copies: members.length, versions: sizes.size, file: members.some(hasFile) });
  }
  return out;
}
function fileForGroup(gr) {
  const pref = gr.members.find(m => m.id === gr.id && hasFile(m)) || gr.members.filter(hasFile).sort((a, b) => b.mtime - a.mtime)[0];
  return pref ? L.files.get(pathOf(pref)) : null;
}
function guessFromName(name) {
  const base = name.replace(/\.pdf$/i, "").replace(/[_]+/g, " ").trim();
  const y = base.match(/\b(19[5-9]\d|20[0-4]\d)\b/);
  return { label: base, year: y ? y[1] : null };
}
async function extractMeta(file) {
  const lib = await ensurePdfJs();
  const doc = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), ...PDF_OPTS }).promise;
  try {
    const pg1 = await doc.getPage(1), tc = await pg1.getTextContent(), W1 = pg1.getViewport({ scale: 1 }).width;
    const lines = []; let cur = null;
    for (const it of tc.items) { if (typeof it.str !== "string") continue; const h = Math.abs(it.transform[3]) || 0, y = it.transform[5];
      if (!cur || Math.abs(y - cur.y) > .6 * Math.max(h, cur.h) || Math.abs(h - cur.h) > .2 * cur.h || (it.str.trim() && it.transform[4] < cur.x - 4 * h)) { cur = { t: "", y, h, x: it.transform[4] }; lines.push(cur); }
      cur.t += it.str; }
    const good = lines.filter(l => l.t.trim().length > 2 && !/^(article|research|original|letter|report|open access|review)\b/i.test(l.t.trim()));
    const goodT = good.filter(l => l.t.trim().split(/\s+/).length >= 3 && !/journal|www\.|doi|©/i.test(l.t));
    const maxH = Math.max(0, ...(goodT.length ? goodT : good).map(l => l.h));
    const tl = good.filter(l => l.h >= maxH * .92).filter((l, i, a) => !(i === 0 && a.length > 1 && l.t.trim().split(/\s+/).length === 1)).slice(0, 6);
    let title = tl.map(l => l.t.trim()).join(" ").replace(/\s+/g, " ").replace(/[\uE000-\uF8FF]/g, "").trim();
    let info = {}; try { info = (await doc.getMetadata()).info || {}; } catch {}
    // authors: lines right after the title, until affiliations / abstract
    let authors = [], head = "";
    const ti = lines.indexOf(tl[tl.length - 1]);
    if (ti >= 0) {
      let buf = "", baseH = 0;
      for (const l of lines.slice(ti + 1, ti + 90)) {   // 90: each superscript affiliation number is a line of its own here
        const t = l.t.trim(); if (!t) continue;
        if (l.x > W1 * .52 && t.length > 40) continue;   // the right column's text beside the authors (two-column first pages, Neuron 2002)
        if (/department|universit|institut|cent(?:er|re)\b|school of|laborator|abstract|received|correspond|@|doi|https?:|keywords|edited by/i.test(t)) { if (buf) break; else continue; }
        if (!baseH && /[A-Z][a-z]+/.test(t) && t.length > 6) baseH = l.h;
        if (baseH && t.length > 30 && Math.abs(l.h - baseH) > .07 * baseH) break;
        if (t.length > 40 && (t.match(/\b(the|of|in|that|with|we|are|is|to|for|during)\b/gi) || []).length >= 3) break;
        buf += " " + t;
      }
      authors = parseAuthors(buf);
      head = lines.slice(ti + 1, ti + 14).map(l => l.t).join(" ").replace(/[\d*†‡§¶#✉⁎∗✝]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 450);
    }
    // Cell Press: a short "Authors" box on page 1 (often truncated with "...") and the full list on page 2
    const ai = lines.findIndex(l => /^authors$/i.test(l.t.trim()));
    if (ai >= 0 && (authors.length < 2 || /\.\.\.|…/.test(head))) {
      let box = ""; for (const l of lines.slice(ai + 1, ai + 8)) { if (/correspondence|in brief|highlights/i.test(l.t)) break; box += " " + l.t; }
      const boxA = parseAuthors(box.replace(/\.\.\.|…/g, ","));
      if (boxA.length) authors = boxA;
      if (/\.\.\.|…/.test(box) && doc.numPages > 1 && boxA[0]) {
        try { const t2 = await (await doc.getPage(2)).getTextContent(); const txt2 = t2.items.map(i => i.str + (i.hasEOL ? "\n" : "")).join("");
          const k = txt2.indexOf(boxA[0]); if (k >= 0) { const full = parseAuthors(txt2.slice(k, k + 700).split(/\n\s*\n|SUMMARY|Summary|\d\s*Department/)[0].replace(/\n/g, " ")); if (full.length > boxA.length) authors = full; } } catch {}
      }
      head = (head + " " + box).slice(0, 600);
    }
    if (authors.length < 1 && info.Author && !/^(user|admin|author|unknown)/i.test(info.Author)) authors = parseAuthors(info.Author.replace(/;/g, ","));
    const it = (info.Title || "").trim();
    if ((title.length < 15 || title.length > 260) && it.length > 15 && !/microsoft|\.docx?|untitled|^doi/i.test(it)) title = it;
    const txt = good.map(l => l.t).join(" ");
    const y = (txt.match(/\b(?:©|\(|published|received|accepted)\s*:?\s*(?:\d{1,2}\s+\w+\s+)?(19[6-9]\d|20[0-4]\d)\b/i) || [])[1] || ((info.CreationDate || "").match(/^D:(\d{4})/) || [])[1] || null;
    const dm = (txt + " " + (info.Subject || "") + " " + (info.doi || "")).match(/\b(10\.\d{4,9}\/[^\s"<>,;]+)/i);
    const doi = dm ? dm[1].replace(/[.)\]]+$/, "").toLowerCase() : null;
    return { title: title.slice(0, 260) || null, year: y, authors, head, doi };
  } finally { doc.destroy(); }
}
const META_V = 7;
// v6 reads further down for authors (long lists were cut off after about ten names): only lists of 9+ are read again.
// v7 ignores the right column beside the authors; not re-read in the background (each paper re-reads its authors when opened)
const metaDone = it => it.tried && (it.mv === META_V || it.mv === 6 || (it.mv === 5 && (it.authors || []).length < 9) || (it.mv === 4 && (it.authors || []).length >= 2 && (it.authors || []).length < 9 && !/^(the journal|journal|biomedicines|cell|neuron|elife)\b/i.test(it.title || "")));
function parseAuthors(raw) {
  const t = (raw || "").replace(/[\uE000-\uF8FF]/g, "").replace(/\([^)]*\)/g, " ").replace(/[\d*†‡§¶#✉⁎∗✝]+/g, " ").replace(/\s+/g, " ");
  const out = [];
  for (let n of t.split(/,|;|&|\band\b|\s·\s/)) {
    n = n.replace(/^[\s.,]+|[\s.,]+$/g, "").replace(/\s+/g, " ");
    if (n.length < 4 || n.length > 45) continue;
    if (!/^[\p{Lu}][\p{L}'’.\-]*(?:\s+[\p{L}'’.\-]+){1,4}$/u.test(n)) continue;
    if (/\b(university|department|institute|abstract|article|journal|review|research|neuroscience|received|MC|medical|cent(?:er|re)|hospital|school|faculty)\b/i.test(n)) continue;
    out.push(n);
  }
  return [...new Set(out)].slice(0, 60);
}
async function runMetaQueue() {
  if (L.queue) return; L.queue = true;
  let n = 0;
  const todo = L.meta.items.filter(it => !metaDone(it) && hasFile(it));
  const done = new Map();
  const apply = (it, m) => { it.title = m.title; it.year = m.year || guessFromName(it.name).year; it.authors = m.authors; it.head = m.head; it.doi = m.doi; };
  const worker = async () => { while (todo.length && S.view === "library") { const it = todo.shift();
    try { let m = done.get(it.id); if (!m) { m = await extractMeta(L.files.get(pathOf(it))); done.set(it.id, m); } apply(it, m); } catch { }
    it.tried = true; it.mv = META_V; n++; if (n % 8 === 0) { saveLib(); renderLibList(); } } };
  await Promise.all([worker(), worker()]);
  saveLib(); renderLibList(); L.queue = false;
  if (S.view === "library" && L.meta.items.some(it => !metaDone(it) && hasFile(it))) setTimeout(runMetaQueue, 500);
}
function progressOf(id) {
  const c = recOf(id);
  if (!c) return { cls: "", label: "New", last: 0 };
  if (c.card && c.card.finding) return { cls: "p3", label: "Card ✓", last: c.lastOpened || 0 };
  if (!c.lastOpened) return { cls: "", label: "New", last: 0 };
  const seen = (c.seen || []).length;
  if (seen && c.nfig && seen >= c.nfig) return { cls: "p3", label: "All figures", last: c.lastOpened || 0 };
  if (seen) return { cls: "p2", label: `Fig ${seen}/${c.nfig || "?"}`, last: c.lastOpened || 0 };
  if (c.revealed) return { cls: "p1", label: "Question done", last: c.lastOpened || 0 };
  return { cls: "p1", label: "Started", last: c.lastOpened || 0 };
}
const FMT_DATE = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });   // one formatter for every row
const fmtDate = t => t ? FMT_DATE.format(new Date(t)) : "";
function libItems() {
  const q = L.q.trim().toLowerCase();
  const groups = buildGroups();
  const ids = new Set(L.meta.items.map(it => it.id)), titles = new Set(groups.map(g => normTitle(g.title)).filter(t => t.length >= 25));
  const extra = allRecs().filter(r => r.id && !ids.has(r.id) && !titles.has(normTitle(r.title))).map(r => ({ key: "r:" + r.id, id: r.id, members: [], name: r.name || r.id.split(":")[0], folders: [r.folder || ""], mtime: r.lastOpened || 0, title: r.title, year: r.year, authors: r.authors || [], copies: 0, versions: 0, file: false, notInFolder: true }));
  let items = [...groups, ...extra].map(it => { const r = recOf(it.id) || (it.members || []).map(m => recOf(m.id)).find(Boolean); return { ...it, authors: libAuthors(it.authors), prog: progressOf(it.id), label: libTitle(it.title) || guessFromName(it.name).label, tags: r?.tags || [], nNotes: r?.nNotes || 0, nChat: r?.nChat || 0 }; });
  if (L.status) items = items.filter(it => L.status === "fav" ? isFav(it.id) : L.status === "none" ? !statusOf(it.id) : statusOf(it.id) === L.status);
  if (L.folderSel === "~dup") items = items.filter(it => it.copies > 1);
  else if (L.folderSel !== "*") items = items.filter(it => it.folders.includes(L.folderSel));
  if (q) {
    const norm = x => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    // word by word, in any order: "morton bastian" finds Morton & Bastian (each word somewhere in the paper's
    // title, authors, year, folder or topics), not only papers containing that exact phrase
    const words = libQueryWords(q);
    items = items.filter(it => {
      const au = (it.authors || []).join(" | ") + " | " + (it.head || "");
      const hay = norm(L.field === "authors" ? au : L.field === "title" ? it.label : [it.label, au, (it.members || []).map(m => m.name).join(" "), it.folders.join(" "), it.year || "", it.doi || "", it.tags.join(" ")].join(" "));
      return words.every(w => hay.includes(w));
    });
  }
  const by = { added: (a, b) => b.mtime - a.mtime, read: (a, b) => b.prog.last - a.prog.last || b.mtime - a.mtime, title: (a, b) => a.label.localeCompare(b.label), year: (a, b) => (b.year || 0) - (a.year || 0) }[L.sort];
  return items.sort(by);
}
/* ---- the library screen (design A, plus the Continue card and universal search from B) ----
   one primary action per state: Continue (normal), Choose Papers folder (first launch), Re-select Papers folder
   (folder access lost); rare actions sit in the More menu */
const LIB_MAC = /Mac/.test(navigator.platform || "") && matchMedia("(hover: hover)").matches;   // the Mac (not the iPhone/iPad)
const libKey = k => LIB_MAC ? k : "";
const LIB_SVG = {
  search: `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.6-3.6"/></svg>`,
  more: `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>`,
  alert: `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 8v5M12 16.5v.5"/><circle cx="12" cy="12" r="9"/></svg>`,
  lock: `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>`,
};
const relTime = t => {
  if (!t) return ""; const m = (Date.now() - t) / 6e4;
  if (m < 1) return "just now"; if (m < 60) return `${Math.round(m)} min ago`;
  const h = m / 60; if (h < 24) return `${Math.round(h)} h ago`;
  const d = h / 24; if (d < 7) return `${Math.round(d)} day${Math.round(d) === 1 ? "" : "s"} ago`;
  return fmtDate(t);
};
// L.scanning, L.lost and L.booted are set by platform/files.js (scan, restore)
const libLost = () => !!PW.native && L.meta.items.length > 0 && !L.scanning && (L.lost || (L.booted && !PW.files.folderName));
// where you were in a paper: the step (render.js) and the reading position (readmode.js)
function libWhere(r) {
  const w = typeof stepLoad === "function" ? stepLoad(r.id) : null;
  const nums = Object.keys(r.figs || {}).map(Number).filter(n => n > 0).sort((a, b) => a - b);
  let step = 0, label = "Background";
  if (w && w.view === "question") { step = 1; label = "Goal & question"; }
  else if (w && w.view === "figures") { step = 2; const n = nums[w.fig || 0] || (w.fig || 0) + 1; label = `Figure ${n}${r.nfig ? ` of ${r.nfig}` : ""}`; }
  else if (w && w.view === "discussion") { step = 3; label = "Discussion"; }
  else if (w && w.view === "card") { step = 4; label = "Your card"; }
  const read = typeof rmProgressLabel === "function" ? rmProgressLabel(r.id) : "";
  const rm = typeof rmLoad === "function" ? rmLoad(r.id) : null;
  const fig = step === 2 ? nums[w.fig || 0] || (w.fig || 0) + 1 : 0;
  return { step, fig, label, read, t: Math.max(r.lastOpened || 0, (w && w.t) || 0, (rm && rm.t) || 0) };
}
// papers you've started and not finished (no card yet), most recent first
function libInProgress() {
  const groups = buildGroups();
  return allRecs().filter(r => r.id && r.lastOpened && !(r.card && r.card.finding) && r.id !== "demo")
    .map(r => {
      const nt = normTitle(r.title);
      const g = groups.find(x => x.id === r.id || x.members.some(m => m.id === r.id)) || (nt.length >= 25 ? groups.find(x => normTitle(x.title) === nt) : null);
      return { r, g, w: libWhere(r), canOpen: !!(g && g.file) };
    })
    .sort((a, b) => b.w.t - a.w.t);
}
// how far you got, drawn as the paper's figures: seen, where you are, still to come (at most 12; more would wrap)
function figCells(n, seen, cur = 0, big = false) {
  if (!n || n > 12) return "";
  const s = new Set((seen || []).map(Number));
  return `<span class="fcells${big ? " lg" : ""}" aria-hidden="true">${Array.from({ length: n }, (_, i) => `<i class="${i + 1 === cur ? "cur" : s.has(i + 1) ? "on" : ""}"></i>`).join("")}</span>`;
}
const libMeter = step => `<span class="lmeter" aria-hidden="true">${[0, 1, 2, 3, 4].map(i => `<i class="${i < step ? "on" : i === step ? "cur" : ""}"></i>`).join("")}</span>`;
function continueCard(list) {
  if (!list.length) return "";
  const c = list[0], r = c.r, g = c.g || {};
  const au = (g.authors && g.authors.length ? g.authors : r.authors) || [];
  const sur = famName;
  const who = au.length ? sur(au[0]) + (au.length > 2 ? " et al." : au.length === 2 ? " & " + sur(au[1]) : "") : "";
  const year = g.year || r.year;
  const openAttr = x => x.canOpen ? `data-open="${esc(x.g.key)}"` : `data-record="${esc(x.r.id)}"`;
  const btn = c.canOpen ? `<button type="button" class="btn primary" data-open="${esc(g.key)}">Continue reading <span aria-hidden="true">›</span></button>`
    : `<button type="button" class="btn" data-record="${esc(r.id)}">Your saved work</button>`;
  const fig = c.w.fig || 1, plate = c.canOpen && !(typeof PW !== "undefined" && PW.single);
  return `<article class="card lcont${plate ? " has-plate" : ""}" aria-labelledby="lcontT"><div class="lcont-b">
    <h3 class="lcont-t" id="lcontT">${esc(libTitle(r.title) || guessFromName(g.name || r.name || r.id).label)}</h3>
    <div class="lcont-m">${esc([who, year, relTime(c.w.t)].filter(Boolean).join(" · "))}</div>
    <div class="lcont-w">${figCells(r.nfig, r.seen, c.w.fig, true) || libMeter(c.w.step)}<span>You were on <b>${esc(c.w.label)}</b>${c.w.read ? ` · ${esc(c.w.read)}` : ""}</span></div>
    <div class="lcont-a">${btn}</div></div>
    ${plate ? `<button type="button" class="lcont-fig" data-platewrap data-open="${esc(g.key)}" tabindex="-1" aria-hidden="true">${plateBox(g.id, fig)}<span class="plate-n">Figure ${fig}</span></button>` : ""}
  </article>`;
}
// the other papers you're in the middle of, beside the Continue card
function alsoInProgress(list) {
  const openAttr = x => x.canOpen ? `data-open="${esc(x.g.key)}"` : `data-record="${esc(x.r.id)}"`, more = list.slice(1);
  return more.length ? `<div class="lcont-more"><h3>Also in progress</h3>${more.slice(0, 2).map(x => `<button type="button" class="lcont-row" ${openAttr(x)}><span class="t">${esc(libTitle(x.r.title) || x.r.name || x.r.id)}</span><span class="m">${esc(x.w.label)} · ${esc(relTime(x.w.t))}</span></button>`).join("")}</div>` : "";
}
function libMoreMenu(btn) {
  const native = !!PW.native, folder = native && PW.files.folderName;
  openMenu(btn, [
    { label: folder || L.files.size ? "Rescan folder" : L.meta.items.length ? "Re-select Papers folder" : "Choose Papers folder", key: libKey(native ? "⌘R" : ""), run: () => folder ? PW.files.scan() : pickFolderAction() },
    { label: "Open one PDF…", key: libKey("⌘O"), run: () => $("#fileIn").click() },
    { label: "Example paper", run: () => openPaper(DEMO) },
    { label: "Ask your library…", run: () => askOpen("") },
    { label: `Your understanding${typeof tbDue === "function" && tbDue().length ? ` · ${tbDue().length} to explain again` : ""}`, run: () => teachOverview() },
    { label: "Mouse brain sections", key: libKey("⌘B"), run: () => brainOpen("", btn) },
    ...(matchMedia("(hover: hover)").matches ? [{ label: "Keyboard shortcuts", key: libKey("?"), run: () => showKeys() }] : []),
    "-",
    { label: "Settings", key: libKey("⌘,"), run: () => { S.view = "settings"; render(); window.scrollTo(0, 0); } },
  ]);
}
document.addEventListener("click", e => {
  const b = e.target.closest && e.target.closest('[data-act="libmore"]'); if (b) libMoreMenu(b);
});
// the library's shortcuts on the Mac (labels in the More menu): ⌘O open a PDF, ⌘, settings, ⌘R rescan (the app only)
document.addEventListener("keydown", e => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || S.view !== "library" || PW.single) return;
  if (document.documentElement.classList.contains("rdm-open") || document.documentElement.classList.contains("fd-on") || openMenu.cur) return;
  if (e.key === "o") { e.preventDefault(); $("#fileIn").click(); }
  else if (e.key === ",") { e.preventDefault(); S.view = "settings"; render(); window.scrollTo(0, 0); }
  else if (e.key === "r" && PW.native && PW.files.folderName) { e.preventDefault(); PW.files.scan(); }
  else if (e.key === "b") { e.preventDefault(); brainOpen(""); }
});
// the library's search field: typing on another tab shows the papers; Enter searches everything
document.addEventListener("input", e => {
  if (e.target.id !== "libQ" || S.view !== "library" || L.tab === "papers") return;
  L.q = e.target.value; L.tab = "papers"; renderLibrary();
  const i = $("#libQ"); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); }
});
document.addEventListener("keydown", e => {
  if (e.target.id === "libQ" && e.key === "Enter" && !e.isComposing && typeof lsOpen === "function") { e.preventDefault(); lsOpen(e.target.value); }
});
function libSearchHTML(n) {
  return `<div class="lsearch-row"><div class="lfield">${LIB_SVG.search}
      <label for="libQ" class="sr-only">Search papers</label>
      <input id="libQ" type="search" autocomplete="off" spellcheck="false" enterkeyhint="search" value="${esc(L.q)}" placeholder="${L.field === "authors" ? "Author name, e.g. Romano" : n ? `Search ${n} papers` : "Search papers"}">
      <button type="button" class="chip lfield-all" data-act="lsearch" title="Search papers, wiki terms and the text of every paper">Everything${LIB_MAC ? ` <kbd>⌘K</kbd>` : matchMedia("(hover: hover)").matches ? ` <kbd>Ctrl K</kbd>` : ""}</button></div></div>`;
}
function libWelcome() {
  const tap = PW_TOUCH_LIB ? "Tap" : "Click";
  return `<section class="view lwelcome">
    <span class="lbigmark" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
    <h2>Point Panelwise at your papers folder</h2>
    <p class="lede">Panelwise lists every PDF in the folder and its subfolders, reads each title and author, and remembers how far you got in each paper.</p>
    <ol class="lsteps">
      <li><div>${tap} <strong>Choose Papers folder</strong>.</div></li>
      <li><div>${PW.desktop ? "Select your Papers folder in iCloud Drive (iCloud for Windows puts it in your user folder), for example" : PW.native ? "In Files, open iCloud Drive and select the folder where your PDFs end up, for example" : "Pick the folder where your PDFs end up, for example"}<span class="path">${PW.desktop ? "iCloud Drive / Papers" : PW.native ? "iCloud Drive / Papers" : "Documents / Papers"}</span></div></li>
      <li><div>${PW.native ? "Panelwise keeps access and rescans it each time it opens. New PDFs simply appear." : "Your browser asks to “upload” the files. They are only read on this page; pick the folder again next time."}</div></li>
      <li><div><strong>Optional:</strong> add your Anthropic API key in <button type="button" class="linkbtn" data-act="tosettings">Settings</button> for figure briefs, panel detection, card checks and chat. Reading works without it.</div></li>
    </ol>
    <div class="lacts"><button class="btn primary" type="button" data-act="pickdir">Choose Papers folder</button><button class="btn" type="button" data-act="demo">Try the example paper</button><button class="btn quiet" type="button" data-act="pickfile">Open one PDF</button></div>
    <p class="note lprivacy">${LIB_SVG.lock}<span>PDFs stay on this device. Only text you choose to send to Claude leaves it.</span></p>
  </section>`;
}
const PW_TOUCH_LIB = matchMedia("(hover: none)").matches;
const libSkel = n => [70, 55, 80, 62, 48].slice(0, n).map(w => `<div class="lskel" aria-hidden="true"><div><span class="sk" style="width:${w}%"></span><span class="sk sm" style="width:${w - 25}%"></span></div><span class="sk" style="width:60%"></span></div>`).join("");
function libLostCard() {
  const f = L.meta.folder || "Papers";
  return `<section class="card lalert" role="alert">
    <span class="lalert-i">${LIB_SVG.alert}</span>
    <div><h3>Papers folder access lost</h3>
      <p class="note">Panelwise can't reach <span class="path">${esc(f)}</span>, so PDFs can't be opened right now. Your notes, cards and progress are saved, and review still works.</p>
      <div class="lacts"><button class="btn primary" type="button" data-act="pickdir">Re-select Papers folder</button><button class="btn" type="button" data-act="pickfile">Open one PDF</button></div>
      <details><summary>Why did this happen?</summary><ul><li>The system can drop folder access after an update.</li><li>The folder was moved, renamed, or is still downloading from iCloud.</li><li>Re-selecting the same folder restores everything; nothing is imported twice.</li></ul></details>
    </div></section>`;
}
function renderLibrary() {
  $("#pTitle").textContent = "Library";
  const M = L.meta, have = L.files.size > 0;
  const nPapers = M.items.length ? buildGroups().length : 0;
  $("#pSub").textContent = M.items.length ? `${M.folder} · ${nPapers} papers${nPapers !== M.items.length ? ` in ${M.items.length} PDFs` : ""}` : "Your papers, read figure by figure";
  L.tab = L.tab || "papers";
  const m = $("#main");
  // first scan of a newly picked folder (the app): a progress line and placeholder rows
  if (!M.items.length && L.scanning) {
    m.innerHTML = `<section class="view lib"><div class="libhead"><div><div class="eyebrow">${esc(PW.files.folderName || "Papers")}</div><h2>Library</h2></div></div>
      <div class="card lstatus" role="status" aria-live="polite"><span class="lspin" aria-hidden="true"></span><div><b>Scanning your Papers folder</b><div class="note">Listing the PDFs in ${esc(PW.files.folderName || "the folder")} and its subfolders…</div></div><div class="lbar ind"><i></i></div></div>
      <div class="liblist" aria-busy="true">${libSkel(5)}</div></section>`;
    return;
  }
  if (!M.items.length && !allRecs().length) { m.innerHTML = libWelcome(); return; }
  const lost = libLost();
  const groups = buildGroups(), nDup = groups.filter(g => g.copies > 1).length;
  const folders = new Map(); for (const gr of groups) for (const f of gr.folders) folders.set(f, (folders.get(f) || 0) + 1);
  const fl = [...folders.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const prog = libInProgress(), cont = continueCard(prog);
  const next = lost ? "" : upNext();
  const rev = typeof reviewBanner === "function" ? reviewBanner({ primary: !cont && !lost }) : "";
  const sub = [M.folder || (M.items.length ? "" : "Saved work"), lost ? `last scan ${fmtDate(M.scannedAt)}` : M.scannedAt ? `scanned ${relTime(M.scannedAt)}` : ""].filter(Boolean).join(" · ");
  m.innerHTML = `<section class="view lib">
    <div class="libhead"><div><h2>${L.tab === "papers" ? "Library" : PAGE_TABS[L.tab]}</h2>${sub && L.tab === "papers" ? `<div class="eyebrow">${esc(sub)}</div>` : ""}</div>
      <div class="libacts">${have && M.items.length ? `<button class="btn" type="button" data-act="asklib" title="Ask a question, or check a statement, against your papers">Ask</button><button class="btn" type="button" data-act="feed">Feed</button>` : ""}<button class="btn quiet icon" type="button" data-act="libmore" aria-haspopup="menu" aria-expanded="false" aria-label="More" title="More">${LIB_SVG.more}</button></div>${libSearchHTML(nPapers)}</div>
    ${lost ? libLostCard() : ""}
    ${!have && !lost && M.items.length && !L.scanning ? `<div class="lnote note">Showing your last scan from ${fmtDate(M.scannedAt)}. To open a PDF, <button type="button" class="linkbtn" data-act="pickdir">re-select the folder</button> (browsers don't let pages keep folder access). Papers you've worked on open as a read-back of your notes and chat.</div>` : ""}
    ${L.tab === "papers" && (cont || rev || next) ? `<div class="libtop ${cont && (rev || next || prog.length > 1) ? "two" : ""}">${cont}<div class="libside">${rev}${next}${alsoInProgress(prog)}</div></div>` : ""}
    ${L.tab === "papers" ? `<div class="libnav"><h3>Papers</h3><div class="lsorts"><button type="button" class="btn quiet lselbtn" data-act="selmode" aria-pressed="${!!L.sel}">${L.sel ? "Done" : "Select"}</button><select class="sort" id="libField" aria-label="Search in">${[["all", "All fields"], ["authors", "Authors only"], ["title", "Titles only"]].map(([v, l]) => `<option value="${v}" ${L.field === v ? "selected" : ""}>${l}</option>`).join("")}</select><select class="sort" id="libStatus" aria-label="Reading status"><option value="">Any status</option><option value="fav" ${L.status === "fav" ? "selected" : ""}>★ Favourites</option>${Object.entries(STATUS_NAMES).map(([v, l]) => `<option value="${v}" ${L.status === v ? "selected" : ""}>${l}</option>`).join("")}<option value="none" ${L.status === "none" ? "selected" : ""}>No status</option></select><select class="sort" id="libSort" aria-label="Sort papers">${[["added", "Newest"], ["read", "Last read"], ["title", "Title A–Z"], ["year", "By year"]].map(([v, l]) => `<option value="${v}" ${L.sort === v ? "selected" : ""}>${l}</option>`).join("")}</select></div></div>` : ""}
    ${L.tab === "wiki" ? `<div id="wkBox" style="margin-top:16px"></div>` : L.tab === "topics" ? topicsTab() : L.tab === "notebook" ? `<div id="nbBox" style="margin-top:16px"><div class="thinking"><span class="dot"></span>Gathering your notes…</div></div>` : `
    ${fl.length > 1 || nDup ? `<div class="lchips" role="group" aria-label="Folders"><button class="chip" type="button" data-folder="*" aria-pressed="${L.folderSel === "*"}">All <span class="c">${groups.length}</span></button>${fl.length > 1 ? fl.map(([f, c]) => `<button class="chip" type="button" data-folder="${esc(f)}" aria-pressed="${L.folderSel === f}">${esc(f || "Top level")} <span class="c">${c}</span></button>`).join("") : ""}${nDup ? `<button class="chip" type="button" data-folder="~dup" aria-pressed="${L.folderSel === "~dup"}">Duplicates <span class="c">${nDup}</span></button>` : ""}</div>` : ""}
    <div id="libScan" class="lscan"></div>
    <div class="liblist ${lost ? "lost" : ""}" id="libList"></div>`}</section>`;
  plateFill(m); NAV.tab = L.tab;
  if (L.tab === "notebook") renderNotebook(); else if (L.tab === "wiki") renderWikiTab(); else if (L.tab !== "topics") renderLibList();
}
// the status above the list: scanning, reading titles (with a count), or how many are shown
function libStatusHTML(shown) {
  const n = L.meta.items.length;
  const pending = L.meta.items.filter(it => !metaDone(it) && hasFile(it)).length;
  const unread = L.meta.items.filter(it => !metaDone(it)).length;
  if (L.scanning) return `<div class="card lstatus" role="status" aria-live="polite"><span class="lspin" aria-hidden="true"></span><div><b>Rescanning your Papers folder</b><div class="note">The papers below can be opened now. New PDFs appear when the scan finishes.</div></div><div class="lbar ind"><i></i></div></div>`;
  if (pending) { const done = n - pending;
    return `<div class="card lstatus" role="status" aria-live="polite"><span class="lspin" aria-hidden="true"></span><div><b>Reading titles and authors</b><div class="note">${done} of ${n} PDFs · papers already listed can be opened now. Author search is complete when this finishes.</div></div><div class="lbar"><i style="width:${Math.round(done / Math.max(1, n) * 100)}%"></i></div></div>`; }
  if (unread && !libLost()) return `<p class="note lcount"><span class="pill p2">Authors not read for ${unread} of ${n} papers</span> Author search only covers file names for those. <button type="button" class="linkbtn" data-act="pickdir">Re-select the folder</button> to read them.</p>`;
  const on = (L.q || "").trim() || L.status || L.folderSel !== "*";
  return !on ? "" : `<p class="note lcount" role="status">${shown} paper${shown === 1 ? "" : "s"}${shown ? ` <button type="button" class="linkbtn" data-act="tagall">Add ${shown === 1 ? "it" : `all ${shown}`} to a topic…</button>` : ""} <button type="button" class="linkbtn" data-act="clearfilter">Show all papers</button></p>${L.tagAll && shown ? libTagAllHTML(shown) : ""}`;
}
/* ---- add every paper a search found to a topic, in one go ---- */
function libTagAllHTML(shown) {
  const ts = allTopics();
  return `<div class="card ltagall"><label for="libTagIn" class="eyebrow">Add the ${shown} paper${shown === 1 ? "" : "s"} found to a topic</label>
    <div class="ltag-row"><input id="libTagIn" placeholder="A topic, new or existing, then Enter" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="done">
    <button type="button" class="btn primary" data-act="tagall-go">Add</button><button type="button" class="btn quiet" data-act="tagall-cancel">Cancel</button></div>
    ${ts.length ? `<div class="ltag-sug">${ts.map(t => `<button type="button" class="tchip" data-tagall-name="${esc(t)}">${esc(t)}</button>`).join("")}</div>` : ""}</div>`;
}
function libTagAll(name) { libTagItems(name, libItems()); }
// put these papers in a topic (new or existing): from a search, or from a document's references (reftopic.js)
function libTagItems(name, items, { quiet = false } = {}) {
  name = String(name || "").trim(); if (!name) { toast("Type a topic name first."); return; }
  const n = name.toLowerCase(), changes = [];
  for (const it of items) {
    const r = recOf(it.id), key = keyOf(it.id);
    if (r) {
      const tags = r.tags || []; if (tags.some(t => t.toLowerCase() === n)) continue;
      changes.push({ id: it.id, before: tags }); patchRec(it.id, { tags: [...tags, name] });
    } else {
      // never opened: a small record that carries the topic (the paper's own file and title)
      const rec = { kind: "paper", id: it.id, name: it.name || it.id.split(":")[0], title: it.title || it.label || "", year: it.year || null, folder: (it.folders || [])[0] || "", tags: [name], updated: Date.now() };
      D.recs.set(key, rec); store.set("pw:" + it.id, localCopy(rec));
      if (D.col) enqueue(key, () => D.col.doc(key).set(rec));
      changes.push({ id: it.id, before: [] });
    }
  }
  const k = topicKey(name);
  if (D.col && !D.topics.has(k)) { const v = { kind: "topic", name, created: Date.now() }; D.topics.set(k, v); enqueue(k, () => D.col.doc(k).set(v)); }
  L.tagAll = false; if (typeof BG_MEMO !== "undefined") BG_MEMO = null; if (quiet) return; renderLibrary();
  if (!changes.length) { toast(`All of them were already in “${name}”.`); return; }
  toastUndo(`Added ${changes.length} paper${changes.length === 1 ? "" : "s"} to “${name}”.`, () => {
    for (const c of changes) patchRec(c.id, { tags: c.before });
    if (typeof BG_MEMO !== "undefined") BG_MEMO = null; renderLibrary();
  }, null);
}
document.addEventListener("click", e => {
  const t = e.target.closest && e.target.closest("[data-act=tagall], [data-act=tagall-go], [data-act=tagall-cancel], [data-tagall-name]"); if (!t) return;
  if (t.dataset.tagallName) libTagAll(t.dataset.tagallName);
  else if (t.dataset.act === "tagall") { L.tagAll = true; renderLibList(); setTimeout(() => $("#libTagIn")?.focus(), 0); }
  else if (t.dataset.act === "tagall-go") libTagAll($("#libTagIn")?.value);
  else { L.tagAll = false; renderLibList(); }
});
document.addEventListener("click", e => {
  if (!(e.target.closest && e.target.closest('[data-act="clearfilter"]'))) return;
  L.q = ""; L.status = ""; L.folderSel = "*"; L.tagAll = false; renderLibrary(); $("#libQ")?.focus({ preventScroll: true });
});
document.addEventListener("keydown", e => { if (e.target.id === "libTagIn" && e.key === "Enter") { e.preventDefault(); libTagAll(e.target.value); } });
// first and last author in bold (they usually did the work and led it); middle ones shortened
// a name as read from a PDF, tidied for showing: no degrees ("PhD"), footnote marks or a stray capital in front ("X Lila Davachi")
function libCleanName(n) {
  let s = String(n || "").replace(/[*†‡§¶#\d]+/g, " ").replace(/,?\s+\b(Ph\.?\s?D|M\.?D|M\.?Sc|B\.?Sc|D\.?Phil|MPH|MA|MS|BA|BS|DVM|FRS|Jr\.?|Sr\.?)\.?(?=\s|,|$)/g, "").replace(/^Dr\.?\s+/, "").replace(/\s+/g, " ").trim().replace(/,$/, "");
  const w = s.split(" ");
  if (w.length >= 3 && /^[A-Z]$/.test(w[0]) && /^[A-Z][a-z]/.test(w[1])) s = w.slice(1).join(" ");
  return s;
}
function libAuthorsBold(a) {
  a = (a || []).map(libCleanName).filter(Boolean);
  if (!a.length) return "";
  const b = n => `<b>${esc(n)}</b>`;
  if (a.length === 1) return b(a[0]);
  if (a.length === 2) return `${b(a[0])}, ${b(a[1])}`;
  return `${b(a[0])} … ${b(a[a.length - 1])} <span class="rn">(${a.length})</span>`;
}
// the right side of a row: your status, how far you got (one line and a bar), when
function libProgressHTML(it) {
  const c = recOf(it.id), p = it.prog, rm = typeof rmLoad === "function" ? rmLoad(it.id) : null;
  const readF = rm && rm.at != null ? Math.min(1, rm.at) : 0;
  let label = p.label === "New" ? "" : p.label;
  if ((p.label === "Started" || p.label === "Question done") && readF > 0) label = readF >= .99 ? "Read to the end" : `Read ${Math.round(readF * 100)}%`;
  // the paper's figures as panels; a paper only read (not stepped through) says how far in words
  const cells = c && (c.seen || []).length ? figCells(c.nfig, p.label === "Card ✓" ? Array.from({ length: c.nfig || 0 }, (_, i) => i + 1) : c.seen) : "";
  return `<span class="rs">${cells}${label ? `<span class="rp ${p.cls}">${esc(label)}</span>` : ""}${favBtn(it.id, "span")}${rowMenuBtn(it.id)}</span>${statusPill(it.id)}<span class="rd">${it.prog.last ? "read " + fmtDate(it.prog.last) : "added " + fmtDate(it.mtime)}</span>`;
}
// the words of a library search: lower case, accents off, split on spaces and punctuation ("Morton & Bastian")
function libQueryWords(q) {
  return (q || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[\s,;&+]+/).map(w => w.replace(/^[.()"']+|[.()"']+$/g, "")).filter(Boolean);
}
function authorsHTML(a) {
  const words = libQueryWords(L.q), norm = x => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (!words.length || L.field === "title") return libAuthorsBold(a);
  // each author a search word names (up to three): "morton bastian" marks both
  const hit = a.filter(n => words.some(w => w.length > 1 && norm(n).includes(w))).slice(0, 3);
  if (!hit.length) return libAuthorsBold(a);
  return libAuthorsBold(a) + hit.map(h => { const pos = a.indexOf(h) + 1; return ` <span class="pill p2" style="margin-left:4px">${esc(h)} · author ${pos} of ${a.length}${pos === a.length && a.length > 1 ? " (last)" : ""}</span>`; }).join("");
}
function renderLibList() {
  if (S.view !== "library") return;
  const box = $("#libList"); if (!box) return;
  const items = libItems();
  { const np = buildGroups().length, M = L.meta; if (M.items.length) $("#pSub").textContent = `${M.folder} · ${np} papers${np !== M.items.length ? ` in ${M.items.length} PDFs` : ""}`; }
  const sc = $("#libScan");
  if (sc) sc.innerHTML = libStatusHTML(items.length);
  const lost = libLost(), nIn = new Map(); for (const it of items) { const f = it.folders[0]; nIn.set(f, (nIn.get(f) || 0) + 1); }
  const common = f => L.folderSel !== "*" || nIn.get(f) > items.length * .5;   // the folder most rows share says nothing about a paper
  libCounts(); selBar(items);
  clearTimeout(L.moreT);
  const rowHTML = it => {
    const g = guessFromName(it.name), off = !it.file && !it.synced, hasRec = it.prog.last > 0;
    const yr = it.year || g.year, isNew = !hasRec && it.prog.label === "New" && Date.now() - it.mtime < 14 * 864e5;
    const extras = [it.nNotes ? `${it.nNotes} note${it.nNotes > 1 ? "s" : ""}` : "", it.nChat ? `${it.nChat} chat` : "", it.notInFolder ? "not in folder" : ""].filter(Boolean).join(" · ");
    const meta = [it.copies > 1 || common(it.folders[0]) ? null : it.folders[0], extras].filter(Boolean).join(" · "), jn = typeof journalOf === "function" ? journalOf(it) : "";
    const dup = it.copies > 1 ? `<div class="rm"><span class="pill p2">${it.copies} copies${it.versions > 1 ? " · files differ" : ""}</span> ${esc(it.members.map(m => (m.folder || "Top level") + " / " + m.name).join("  ·  "))}</div>` : "";
    return `<button type="button" class="row ${off && (!hasRec || lost) ? "off" : ""}" ${L.sel ? `data-selid="${esc(it.id)}" aria-pressed="${L.sel.has(it.id)}"` : ""} ${off && hasRec ? `data-record="${esc(it.id)}"` : `data-open="${esc(it.key)}"`}><span class="ry">${L.sel ? `<i class="selbox" aria-hidden="true">${L.sel.has(it.id) ? "✓" : ""}</i>` : ""}${esc(yr || "")}</span><div class="rmain"><div class="rt">${isNew ? `<span class="rnew" title="Added recently, not opened yet"></span>` : ""}${esc(it.label)}</div>${it.authors && it.authors.length ? `<div class="ra">${authorsHTML(it.authors)}</div>` : ""}${jn || meta ? `<div class="rm">${jn ? `<i class="rj">${esc(jn)}</i>${meta ? " · " : ""}` : ""}${esc(meta)}</div>` : ""}${dup}${it.tags.length ? `<div class="tags" style="margin-top:5px">${it.tags.map(t => `<span class="tchip ro">${esc(t)}</span>`).join("")}</div>` : ""}</div>
      <div class="rr">${lost && !it.synced ? `<span class="loff">${LIB_SVG.lock}Re-select to open</span>` : libProgressHTML(it)}</div></button>`;
  };
  // while you type, the first rows come at once and the rest when you pause: drawing 400 rows for every letter is slow on a phone
  const typing = document.activeElement === $("#libQ") && items.length > 60, tail = () => items.slice(typing ? 60 : 0, 400).map(rowHTML).join("") + (items.length > 400 ? `<div class="row note">Showing 400 of ${items.length}. Search to narrow down.</div>` : "") + (L.scanning ? libSkel(3) : "");
  box.innerHTML = items.length ? (typing ? items.slice(0, 60).map(rowHTML).join("") : tail())
    : `<div class="row note lnone">No papers match${L.q.trim() ? ` “${esc(L.q.trim())}”` : ""}.${L.q.trim().length >= 2 ? ` <button type="button" class="linkbtn" data-act="lsearch">Search everything, including the text of every paper</button>` : ""}</div>`;
  if (typing) L.moreT = setTimeout(() => { if (box.isConnected) box.insertAdjacentHTML("beforeend", tail()); }, 350);
}
// the counts in the tabs, chips and search field, while titles are still being read (copies of one paper merge then)
function libCounts() {
  if (!L.meta.items.length) return;
  const n = buildGroups().length, set = (sel, t) => { const el = $(sel); if (el && el.textContent !== String(t)) el.textContent = t; };
  set('.lseg [data-ltab="papers"] .c', n); set('.lchips [data-folder="*"] .c', n);
  const q = $("#libQ"); if (q && L.field !== "authors") q.placeholder = `Search ${n} papers`;
}
function papersInTopic(name) {
  const n = name.toLowerCase(), sur = r => ((r.authors || [])[0] || r.title || "").trim().split(/\s+/).pop().toLowerCase();
  return allRecs().filter(r => (r.tags || []).some(t => t.toLowerCase() === n)).sort((a, b) => sur(a).localeCompare(sur(b)) || String(a.year || "").localeCompare(String(b.year || "")));
}
function topicsTab() {
  const ts = allTopics(), rt = `<div id="rtBox">${RT.stage ? rtHTML() : rtButtonHTML()}</div>`;
  if (RT.stage) return rt;
  // a topic exists only as a name on its papers, so a new one is made by naming it and ticking its first papers
  const nw = `<div class="rt-start" id="tnewBox"><button type="button" class="btn primary" data-tnew="1">New topic</button><span class="note">Name it, then tick the papers that belong in it.</span></div>`;
  if (!ts.length) return nw + rt + `<div class="card" style="margin-top:16px"><h3>No topics yet</h3><p class="note">A topic is any theme you read about, for example "whisker premotor circuits" or "cerebellar nuclei". Start one with <strong>New topic</strong>, or file a paper while you read it with <strong>+ Topic</strong> under its title. Each topic gets an overview page that Claude writes from your saved work across its papers.</p></div>`;
  return nw + rt + `<div class="tlist">${ts.map(t => { const ps = papersInTopic(t), tv = D.topics.get(topicKey(t)); const nn = ps.reduce((a, r) => a + (r.nNotes || 0), 0);
    return `<button type="button" class="tcard" data-topic="${esc(t)}"><span class="tn">${esc(t)}</span><span class="tm">${ps.length} paper${ps.length === 1 ? "" : "s"} ${nn ? ` · ${nn} note${nn === 1 ? "" : "s"}` : ""}${(k => k ? ` · ${k} to read` : "")(ps.filter(r => statusOf(r.id) === "toread").length)}</span><span class="tm">${tv?.synthAt ? "Overview written " + fmtDate(tv.synthAt) : "No overview yet"}</span></button>`; }).join("")}</div>`;
}
// the papers side by side, from your cards and verdicts (no Claude needed)
function topicTableHTML(ps) {
  const rows = ps.map((r, i) => {
    if (!(r.card || (r.cards || []).length || Object.keys(r.judge || {}).length)) return "";   // nothing of yours to compare yet
    const cs = [r.card, ...(r.cards || [])].filter(c => c && c.finding), c = cs[0] || {};
    const j = Object.values(r.judge || {}), cnt = k => j.filter(x => x.v === k).length;
    const verdict = j.length ? Object.keys(JUDGE_NAMES).filter(cnt).map(k => `<span class="pill j-${k}">${cnt(k)} ${JUDGE_NAMES[k].toLowerCase()}</span>`).join(" ") : "";
    return `<tr><td><button type="button" class="linkbtn" data-paperfrom="${esc(r.id)}">[${i + 1}]</button></td><td>${esc(c.lab || shortAuthors(r.authors || []) || "")}${r.year || c.year ? ` <span class="note">${esc(c.year || r.year)}</span>` : ""}</td>
      <td>${esc(c.prep || "")}</td><td>${cs.map(x => esc(x.finding)).join("<br>") || `<span class="note">${esc(r.primer?.coreQuestion || "")}</span>`}</td><td>${cs.map(x => esc(x.caveat || "")).filter(Boolean).join("<br>")}</td><td>${verdict}${statusPill(r.id)}</td></tr>`;
  }).join("");
  if (!ps.some(r => r.card || Object.keys(r.judge || {}).length)) return "";
  return `<div class="box" style="margin-top:18px"><h3><span>Side by side</span><span class="note">from your cards and verdicts</span></h3>
    <div class="ttable-wrap"><table class="ttable"><thead><tr><th></th><th>Lab · year</th><th>Preparation</th><th>Finding</th><th>Caveat</th><th>Your verdict</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
}
/* Papers in an overview are named, not only numbered: "[3]" is saved as "[3] Bosman 2011", because the numbers move
   when a paper is added to the topic later. Shown as "Bosman 2011", a link; a name that matches no paper stays text. */
const topicWho = ps => { const gs = new Map(buildGroups().map(g => [g.id, g])); return ps.map(r => ({ ...thWho(r, gs.get(r.id)), id: r.id, title: r.title })); };
function topicNamed(text, ps) {
  const who = topicWho(ps);
  return String(text).replace(/\[(\d{1,3}(?:\s*,\s*\d{1,3})*)\](?!\s+[\p{L}][\p{L}'’-]*(?:\s+(?:et al\.?,?|(?:&|and)\s+[\p{L}'’-]+))?\s+\d{4})/gu, (m, list) => {
    const ns = list.split(",").map(x => +x.trim()); if (!ns.every(n => who[n - 1] && who[n - 1].first && who[n - 1].year)) return m;
    return ns.map(n => `[${n}] ${who[n - 1].first} ${who[n - 1].year}`).join(", ");
  });
}
function topicCites(html, ps) {
  const who = topicWho(ps);
  return html.replace(/\[(\d{1,3})\]\s+([\p{L}][^\[\]<>\d]{0,60}?)\s+(\d{4})/gu, (m, n, name, yr) => {
    const fits = w => w && w.year === yr && thNorm(name).startsWith(thNorm(w.first)), same = who.filter(fits), w = fits(who[n - 1]) ? who[n - 1] : same.length === 1 ? same[0] : null;
    return w ? `<button type="button" class="linkbtn" data-paperfrom="${esc(w.id)}" title="${esc(libTitle(w.title))}">${name} ${yr}</button>` : `${name} ${yr}`;
  });
}
function renderTopic() {
  const name = S.topic, ps = papersInTopic(name), tv = D.topics.get(topicKey(name)) || {}, all = libItemsAll();
  const st = k => ps.filter(r => statusOf(r.id) === k).length, n = ps.length;
  const facts = [`${n} paper${n === 1 ? "" : "s"}`, st("read") ? `${st("read")} read` : "", st("reading") ? `${st("reading")} reading` : "", st("toread") ? `${st("toread")} to read` : ""].filter(Boolean).join(" · ");
  $("#pTitle").textContent = name; $("#pSub").textContent = `Topic · ${n} paper${n === 1 ? "" : "s"}`;
  const write = S.sample ? `<div style="margin-top:10px"><button class="btn ${tv.synthesis ? "" : "primary"}" type="button" data-act="synth" ${S.synthBusy || !n ? "disabled" : ""}>${S.synthBusy ? esc(S.synthStep || "Writing…") : tv.synthesis ? "Rewrite overview" : "Write overview"}</button></div>` : `<p class="note">${NO_CLAUDE_HTML}</p>`;
  const papers = `<div class="tp-ph"><h3>Papers</h3><button type="button" class="btn" data-topicadd="1">Add papers</button></div>
    ${n ? `<div class="plist">${ps.map((r, i) => { const it = all.find(x => x.id === r.id || (x.members || []).some(m => m.id === r.id)), jn = it && typeof journalOf === "function" ? journalOf(it) : "", pr = progressOf(r.id).label, au = (it && it.authors && it.authors.length ? it.authors : r.authors) || [];
      const saved = r.nNotes || r.nChat || r.card || r.primer || r.restate;
      return `<div class="pcard go" data-paperfrom="${esc(r.id)}"><span class="num">[${i + 1}]</span><div class="pc-m">
      <button type="button" class="pt" data-paperfrom="${esc(r.id)}">${esc(it ? it.label : libTitle(r.title) || r.name || "")}</button>
      <div class="pm">${[esc(shortAuthors(au)), esc(r.year || it && it.year || ""), jn ? `<i>${esc(jn)}</i>` : ""].filter(Boolean).join(" · ")}</div>
      ${r.primer?.coreQuestion ? `<div class="pq">${esc(r.primer.coreQuestion)}</div>` : ""}
      ${r.restate ? `<div class="pm">Your version: ${esc(r.restate)}</div>` : ""}
      ${saved || pr !== "New" ? `<div class="pm">${esc([pr !== "New" ? pr : "", r.nNotes ? `${r.nNotes} note${r.nNotes === 1 ? "" : "s"}` : "", r.nChat ? r.nChat + " chat messages" : ""].filter(Boolean).join(" · "))}${saved ? ` <button type="button" class="linkbtn" data-record="${esc(r.id)}">Your saved work</button>` : ""}</div>` : ""}</div>
      <div class="pc-r">${statusPill(r.id)}${favBtn(r.id, "span")}${rowMenuBtn(r.id)}</div></div>`; }).join("")}</div>` : `<p class="note">No papers in this topic yet. Add some from your library, or tick this topic in a paper's ⋯ menu.</p>`}`;
  $("#main").innerHTML = `<section class="view" style="max-width:980px">
    <h2 class="tp-h" id="tpName">${esc(name)}</h2><p class="eyebrow">${esc(facts)}</p>
    ${n ? `<div class="tp-acts"><button type="button" class="btn" data-topicask="1">Ask these papers</button>${ps.some(r => r.card && r.card.finding) ? `<button type="button" class="btn" data-topicprac="1">Practice your cards</button>` : ""}</div>` : ""}
    ${tv.synthesis || S.synthBusy ? `<div class="box" style="margin-top:18px"><h3><span>Overview across papers</span>${tv.synthAt ? `<span class="savebadge">written ${fmtDate(tv.synthAt)}</span>` : ""}</h3>
      <div id="synthBox" class="synth">${tv.synthesis ? topicCites(md(thSplit(tv.synthesis).rest), ps) : ""}</div>${write}</div>
    ${theoryBoxHTML(tv, ps)}` : `<div class="box" style="margin-top:18px"><h3><span>Overview across papers</span></h3>
      <div id="synthBox" class="synth"><p class="note">Claude can compare these papers' questions, approaches and findings with your notes: where they agree and conflict, what's still open, and which theories they are for or against.</p></div>${write}</div>`}
    ${topicTableHTML(ps)}
    ${papers}
    <div class="rec-tools tp-tools"><button type="button" class="btn quiet" data-topicren="1">Rename topic</button><button type="button" class="btn quiet" data-mdtopic="${esc(name)}">Export as Markdown</button><button type="button" class="btn quiet" data-bibtopic="${esc(name)}">Export BibTeX</button><button type="button" class="btn quiet danger" data-deltopic="${esc(name)}" title="Takes the topic off its papers. The papers stay in your library.">Delete topic</button></div>
  </section>`;
}
// delete a topic: off every paper that has it, and its saved overview gone, on all devices; Undo puts both back
function deleteTopic(name) {
  const n = name.toLowerCase(), k = topicKey(name), tv = D.topics.get(k);
  const before = papersInTopic(name).map(r => ({ id: r.id, tags: [...(r.tags || [])] }));
  for (const r of before) patchRec(r.id, { tags: r.tags.filter(t => t.toLowerCase() !== n) });
  if (tv) { D.topics.delete(k); if (D.col) enqueue(k, () => D.col.doc(k).delete()); }
  if (typeof BG_MEMO !== "undefined") BG_MEMO = null;
  S.view = "library"; L.tab = "topics"; render();
  toastUndo(`Topic "${name}" deleted${before.length ? ` from ${before.length} paper${before.length === 1 ? "" : "s"}` : ""}.`, () => {
    for (const r of before) patchRec(r.id, { tags: r.tags });
    if (tv) { D.topics.set(k, tv); if (D.col) enqueue(k, () => D.col.doc(k).set(tv)); }
    if (typeof BG_MEMO !== "undefined") BG_MEMO = null;
    render();
  });
}
document.addEventListener("click", e => { const b = e.target.closest && e.target.closest("[data-deltopic]"); if (b) deleteTopic(b.dataset.deltopic); });
async function synthTopic(name) {
  if (!S.sample || S.synthBusy) return;
  const ps = papersInTopic(name); if (!ps.length) return;
  const here = () => S.view === "topic" && S.topic === name;
  const step = t => { S.synthStep = t; const b = here() && $('[data-act="synth"]'); if (b) b.textContent = t; };
  S.synthBusy = true; S.synthStep = "Reading the papers…"; renderTopic();
  let notes = [], texts = new Map();
  try { notes = await gatherNotes(ps); }
  catch (e) { S.synthBusy = false; toast("Couldn't read your notes for this topic. Try again."); if (S.view === "topic") renderTopic(); return; }
  try { texts = await thTexts(ps, (k, n) => step(`Reading paper ${k} of ${n}…`)); } catch (e) { PW.log.error("topic texts", e); }
  step("Writing…");
  // every paper gets an equal share of the request, so a long topic doesn't lose its last papers
  const share = Math.floor(190000 / ps.length), gs = new Map(buildGroups().map(g => [g.id, g]));
  const blocks = ps.map((r, i) => {
    const w = thWho(r, gs.get(r.id)), said = thPassages(texts.get(r.id), Math.min(6000, Math.floor(share * .6)));
    const pn = notes.filter(n => n.paper.id === r.id).slice(0, 25).map(n => `- ${n.fig ? `(Fig. ${n.fig}${n.panel || ""}) ` : ""}${n.q ? "Q: " + n.q + " A: " : ""}${n.text}`.slice(0, 1200)).join("\n");
    const br = [...new Set([...Object.keys(r.briefs || {}), ...Object.keys(r.judge || {})])].map(k => { const b = (r.briefs || {})[k] || {}, j = (r.judge || {})[k]; return `- Fig. ${k}: ${b.claim || ""}${j ? ` (reader: ${JUDGE_NAMES[j.v] || j.v}${j.why ? ", " + j.why : ""})` : ""}`; }).join("\n");
    const cds = [r.card, ...(r.cards || [])].filter(c => c && c.finding).map(c => `- ${c.lab}${c.year ? " " + c.year : ""}: ${c.finding}${c.prep ? " | preparation: " + c.prep : ""}${c.caveat ? " | caveat: " + c.caveat : ""}`).join("\n");
    return `[${i + 1}] ${w.cite}${w.group ? ` (senior author: ${w.group})` : ""}: ${r.title}
Core question: ${r.primer?.coreQuestion || "unknown"}
Approach: ${r.primer?.approach || "unknown"}
Gap addressed: ${r.primer?.gap || "unknown"}
Authors' hypothesis: ${r.primer?.hypothesis || "unknown"}
What the authors say (excerpts from the paper):\n${said || "- text not available"}
Figure claims:\n${br || "- none recorded"}
Reader's cards (their one-line summaries):\n${cds || "- none"}
Reader's own version of the question: ${r.restate || "none"}
Reader's notes and saved answers:\n${pn || "- none"}`.slice(0, share);
  }).join("\n\n");
  const prompt = `You are a rigorous, unsentimental academic collaborator. A neuroscience researcher has filed these papers under the topic "${name}". Using ONLY the material below, write an overview in Markdown with these headings (use ##):
## Shared question
## ${TH_HEAD}
## How the approaches differ
## What the findings add up to
## Tensions and confounds
## Open questions and what to read or check next
Cite papers as [1], [2]. Weave in the reader's own notes where they matter and say when a point comes from them. Keep it under 450 words, not counting the theories section. Do not invent results that are not in the material; say where the material is too thin to judge.

${TH_PROMPT}

${blocks}`;
  try {
    const { text } = await S.sample(prompt, { cache: false, onText: ({ text }) => { if (here()) topicPaint(text, ps); } });
    const k = topicKey(name), v = { kind: "topic", name, ...(D.topics.get(k) || {}), synthesis: topicNamed(text, ps), synthAt: Date.now() };
    D.topics.set(k, v); if (D.col) enqueue(k, () => D.col.doc(k).set(v));
  } catch (e) { toast(errCopy(e)); claudeOff(e); }
  S.synthBusy = false; if (S.view === "topic") renderTopic();
}
async function renderRecord() {
  const r = recOf(S.recId); if (!r) { S.view = "library"; renderLibrary(); return; }
  const canOpen = buildGroups().some(g => (g.id === r.id || g.members.some(m => m.id === r.id) || (normTitle(r.title).length >= 25 && normTitle(g.title) === normTitle(r.title))) && g.file);
  $("#pTitle").textContent = r.title; $("#pSub").textContent = "Your saved work";
  const pr = r.primer || {};
  $("#main").innerHTML = `<section class="view" style="max-width:980px">
    <div class="libhead"><div style="min-width:0"><h2>${esc(libTitle(r.title) || r.title)}</h2><p class="eyebrow">Your saved work · last opened ${fmtDate(r.lastOpened)}</p>
      ${(r.tags || []).length ? `<div class="tags" style="margin-top:8px">${r.tags.map(t => `<button type="button" class="tchip ro" data-topic="${esc(t)}" style="border:0">${esc(t)}</button>`).join("")}</div>` : ""}</div>
      ${canOpen ? `<button class="btn primary" type="button" data-act="openrec">Open the PDF</button>`
        : `<div style="text-align:right"><button class="btn" type="button" data-act="pickdir">${PW.native ? "Choose Papers folder" : "Re-select folder to open the PDF"}</button>${PW.native ? `<div class="note" style="margin-top:4px">The PDF isn't in your Papers folder.</div>` : ""}</div>`}</div>
    <div class="rec-tools">${favBtn(r.id)}${statusSelectHTML(r.id)}<button type="button" class="btn quiet" data-cite="${esc(r.id)}">Copy citation</button><button type="button" class="btn quiet" data-mdpaper="${esc(r.id)}">Export as Markdown</button></div>
    <div class="reveal" style="margin-top:18px">
      <div class="card wide"><div class="eyebrow">Core question</div><div style="font-family:var(--f-read);font-size:19px;margin-top:4px">${esc(pr.coreQuestion || "Not generated")}</div></div>
      <div class="card"><div class="eyebrow">Your version</div><p style="margin:6px 0 0">${esc(r.restate || "Not written")}</p>${r.verdict ? `<p class="note" style="margin:6px 0 0">${esc(r.verdict.feedback)}</p>` : ""}</div>
      <div class="card"><div class="eyebrow">Progress</div><p style="margin:6px 0 0">${esc(progressOf(r.id).label)}</p></div>
      ${r.card ? `<div class="card wide"><div class="eyebrow">Your card${(r.cards || []).length ? `s · ${1 + r.cards.length}` : ""}</div>${[r.card, ...(r.cards || [])].map(c => `<div style="margin-top:6px">${onelinerHTML(c)}</div>`).join("")}</div>` : ""}
      ${Object.keys({ ...(r.briefs || {}), ...(r.judge || {}) }).length ? `<div class="card wide"><div class="eyebrow">Figures: the claim and your verdict</div><ul style="margin:6px 0 0;padding-left:18px">${[...new Set([...Object.keys(r.briefs || {}), ...Object.keys(r.judge || {})])].sort((a, b) => a - b).map(k => { const b = (r.briefs || {})[k] || {}, j = (r.judge || {})[k]; return `<li><strong>Fig. ${esc(k)}</strong> ${esc(b.claim || "")}${j ? ` <span class="pill j-${esc(j.v)}">${esc(JUDGE_NAMES[j.v] || "")}</span>${j.why ? ` <span class="note">${esc(j.why)}</span>` : ""}` : ""}</li>`; }).join("")}</ul></div>` : ""}
    </div>
    <div class="box" style="margin-top:18px"><h3><span>Notes</span></h3><div class="notes" id="recNotes"><div class="thinking"><span class="dot"></span>Loading…</div></div></div>
    <div class="box" style="margin-top:18px"><h3><span>Conversation</span></h3><div class="transcript" id="recChat"><div class="thinking"><span class="dot"></span>Loading…</div></div></div>
  </section>`;
  const [notes, chat] = await Promise.all([listChildren(r.id, "notes"), listChildren(r.id, "chat")]);
  if (S.view !== "record" || S.recId !== r.id) return;
  $("#recNotes").innerHTML = notes.map(n => noteHTML(n, false)).join("") || `<p class="note" style="margin:0">No notes.</p>`;
  $("#recChat").innerHTML = chat.map(m => m.role === "user" ? `<div class="msg u" style="margin-left:auto;width:fit-content">${esc(m.content)}</div>` : `<div class="msg a">${md(m.content)}</div>`).join("") || `<p class="note" style="margin:0">No conversation.</p>`;
}
async function addNote(figN) {
  const P = S.paper, ta = $("#noteIn"), text = (ta?.value || "").trim();
  if (!text) { toast("Write the note first."); return; }
  const panel = figN && S.pinned && S.pinned.fig === figN ? S.pinned.panel : null;
  const n = await addChild(P, "notes", { kind: "note", text, fig: figN, panel });
  draftsClear(["noteIn"]);
  P.notes = [...(P.notes || []), n]; persistPaper(P); render();
  toast(P.demo ? "Note added (example paper: not saved)" : "Note saved");
}
async function saveMsg(i) {
  const P = S.paper, m = S.chat[i]; if (!P || !m || m.saved) return;
  let q = ""; for (let k = i - 1; k >= 0; k--) if (S.chat[k].role === "user") { q = S.chat[k].content; break; }
  const f = S.view === "figures" ? P.figures[S.figIdx] : null;
  const n = await addChild(P, "notes", { kind: "saved", text: m.content, q, fig: f ? f.n : null, panel: f && S.pinned && S.pinned.fig === f.n ? S.pinned.panel : null });
  m.saved = true; P.notes = [...(P.notes || []), n]; persistPaper(P);
  if (D.col && m._id) enqueue(keyOf(P.id) + "/chat", () => D.col.doc(keyOf(P.id)).collection("chat").doc(m._id).update({ saved: true }));
  renderChat(); render();
}
