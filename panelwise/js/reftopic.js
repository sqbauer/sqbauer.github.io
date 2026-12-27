"use strict";
/* ---------- a new topic from a document's references ----------
   Pick a manuscript, review or paper (PDF or Word). Its text is read on this device, Claude lists the entries of
   its reference list (first author, year, title, DOI), and each is matched to your library on this device: DOI,
   then title, then first author and year. You confirm the matches and they become one topic, new or existing.
   Nothing new is stored: the papers get the topic as with "Add all to a topic". */
const RT = { stage: null, file: "", name: "", step: "", refs: [], err: "" };

/* ---- reading the document ---- */
// a .docx is a zip: find word/document.xml through the central directory and inflate it
async function rtDocxText(buf) {
  const u8 = new Uint8Array(buf), dv = new DataView(buf);
  let e = u8.length - 22; while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error("This isn't a Word (.docx) file.");
  const n = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true);
  for (let i = 0; i < n && p + 46 <= u8.length; i++) {
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nl));
    if (name === "word/document.xml") {
      const start = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true), data = u8.subarray(start, start + csize);
      const raw = method === 0 ? data : new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new window.DecompressionStream("deflate-raw"))).arrayBuffer());
      return rtXmlText(new TextDecoder().decode(raw));
    }
    p += 46 + nl + xl + cl;
  }
  throw new Error("No text found in this Word file.");
}
// one line per paragraph, the visible text only (field codes such as citation-manager instructions are left out)
function rtXmlText(xml) {
  const ent = s => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&amp;/g, "&");
  return xml.split(/<\/w:p>/).map(par => {
    let s = ""; const re = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\/>/g; let m;
    while ((m = re.exec(par))) s += m[1] != null ? ent(m[1]) : " ";
    return s.trim();
  }).filter(Boolean).join("\n");
}
async function rtPdfText(buf) {
  const lib = await ensurePdfJs();
  const doc = await lib.getDocument({ data: new Uint8Array(buf), ...PDF_OPTS }).promise;
  try {
    const out = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i), tc = await page.getTextContent();
      out.push(tc.items.map(t => t.str + (t.hasEOL ? "\n" : "")).join("")); page.cleanup();
      if (i % 5 === 0) { RT.step = `Reading the PDF (page ${i} of ${doc.numPages})`; rtRender(); }
    }
    return out.join("\n");
  } finally { doc.destroy(); }
}
// the reference list: from the last "References" heading on (or the last part of the text if there is none)
function rtRefSection(text) {
  const lines = text.split("\n"), head = /^\s*(\d+\.?\s*)?(references( and notes| cited)?|bibliography|literature cited|works cited|reference list|citations)\s*:?\s*$/i;
  let at = -1; for (let i = lines.length - 1; i >= 0; i--) if (head.test(lines[i])) { at = i; break; }
  const s = at >= 0 ? lines.slice(at + 1).join("\n") : text.slice(-60000);
  return { text: s.slice(0, 120000), found: at >= 0 };
}

/* ---- Claude lists the references ---- */
async function rtExtract(section) {
  // pieces of about 12,000 characters, split between lines, read three at a time
  const parts = []; let cur = "";
  for (const l of section.split("\n")) { if (cur.length + l.length > 12000 && cur) { parts.push(cur); cur = ""; } cur += l + "\n"; }
  if (cur.trim()) parts.push(cur);
  const out = []; let done = 0;
  const one = async part => {
    const prompt = `Below is part of the reference list of a scientific document. List every bibliography entry in it, in order. Skip anything that is not a reference entry (headings, figure legends, page numbers, footnotes). An entry cut off at the start or end of this part: include it with what you can read. Reply with only JSON: {"refs": [{"a": "first author's surname", "y": year as a number or null, "t": "the title of the work, or null", "d": "DOI if printed, else null"}]}

TEXT:
${part}`;
    const j = await S.sample.json(prompt, { maxTokens: 12000, cache: { gcTime: 864e5 * 30 }, check: j => !!j && Array.isArray(j.refs) });
    done++; RT.step = `Listing the references (${done} of ${parts.length} part${parts.length === 1 ? "" : "s"})`; rtRender();
    return j.refs;
  };
  const res = new Array(parts.length);
  let next = 0;
  await Promise.all([0, 1, 2].map(async () => { while (next < parts.length) { const i = next++; res[i] = await one(parts[i]); } }));
  for (const r of res) for (const x of r || []) if (x && (x.t || x.a)) out.push({ a: String(x.a || "").trim(), y: +x.y || null, t: String(x.t || "").trim(), d: String(x.d || "").trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, "").toLowerCase() || null });
  // the same entry twice (split over two parts, or listed twice)
  const seen = new Set();
  return out.filter(r => { const k = r.d || `${rtNorm(r.a)}|${r.y}|${rtNorm(r.t).slice(0, 60)}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

/* ---- matching on this device ---- */
const rtNorm = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const RT_STOP = new Set("the and for with from into that this are was were its their our of in on at to by an a as or via during between within after before".split(" "));
const rtWords = s => new Set(rtNorm(s).split(" ").filter(w => w.length > 2 && !RT_STOP.has(w)));
function rtSim(a, b) {
  if (!a.size || !b.size) return 0;
  let n = 0; for (const w of a) if (b.has(w)) n++;
  // a title read from a PDF often carries its authors and journal too: count how much of the reference's
  // title it contains, not only how alike the two are
  return Math.max(2 * n / (a.size + b.size), a.size >= 4 ? .95 * n / a.size : 0);
}
// every paper in the library, whatever the search box and filters show
function rtLibrary() {
  const keep = { q: L.q, status: L.status, folderSel: L.folderSel };
  L.q = ""; L.status = ""; L.folderSel = "*";
  try { return libItems(); } finally { Object.assign(L, keep); }
}
function rtMatch(refs) {
  const lib = rtLibrary().map(it => {
    const r = recOf(it.id) || {}, title = it.title || r.title || "";
    const sur = (it.authors || r.authors || []).map(n => rtNorm(n).split(" ").pop()).filter(Boolean);
    const fileSur = rtNorm((it.name || "").replace(/\.pdf$/i, "")).split(" ")[0];
    return { it, doi: String(it.doi || r.doi || "").toLowerCase() || null, words: rtWords(title || guessFromName(it.name || "").label), hasTitle: !!title,
      first: sur[0] || fileSur, all: new Set([...sur, fileSur]), year: +(it.year || r.year || guessFromName(it.name || "").year) || null };
  });
  return refs.map(ref => {
    const tw = rtWords(ref.t), a = rtNorm(ref.a).split(" ").pop();
    let best = null, bestScore = 0, conf = null;
    for (const L2 of lib) {
      if (ref.d && L2.doi && ref.d === L2.doi) { best = L2; conf = "sure"; break; }
      const sim = rtSim(tw, L2.words), surFirst = !!a && a === L2.first, sur = surFirst || (!!a && L2.all.has(a)), yr = !!ref.y && ref.y === L2.year;
      let c = null;
      if (sim >= .8 || (sim >= .55 && (sur || yr)) || (surFirst && yr && sim >= .3)) c = "sure";
      else if ((surFirst && yr) || (sim >= .45 && sur)) c = "maybe";
      if (!c) continue;
      const score = (c === "sure" ? 10 : 0) + sim * 2 + (surFirst ? .6 : sur ? .3 : 0) + (yr ? .4 : 0);
      if (score > bestScore) { bestScore = score; best = L2; conf = c; }
    }
    return { ...ref, item: best ? best.it : null, conf, on: conf === "sure" };
  });
}

/* ---- the flow ---- */
function rtStart() { const i = $("#rtFile"); if (i) { i.value = ""; i.click(); } }
async function rtRun(file) {
  if (!S.sample) { toast("Reading a reference list needs Claude: add your API key in Settings.", 6000); return; }
  Object.assign(RT, { stage: "reading", file: file.name, name: file.name.replace(/\.(pdf|docx)$/i, "").replace(/[_]+/g, " ").trim(), step: "Reading the document", refs: [], err: "" });
  rtRender();
  try {
    const buf = await file.arrayBuffer();
    const isPdf = /\.pdf$/i.test(file.name) || new Uint8Array(buf.slice(0, 5)).every((b, i) => b === [37, 80, 68, 70, 45][i]);
    const text = isPdf ? await rtPdfText(buf) : await rtDocxText(buf);
    if (text.trim().length < 200) throw new Error(isPdf ? "No text could be read from this PDF (is it a scan?)." : "This document has almost no text.");
    const sec = rtRefSection(text);
    RT.step = "Listing the references"; rtRender();
    const refs = await rtExtract(sec.text);
    if (!refs.length) throw new Error(sec.found ? "No references were found under its References heading." : "No reference list was found in this document.");
    RT.step = "Matching them to your library"; rtRender();
    RT.refs = rtMatch(refs); RT.stage = "review";
  } catch (e) {
    console.warn(e); RT.stage = "error"; RT.err = e && e.code ? errCopy(e) : (e && e.message) || "Something went wrong."; if (e && e.code) claudeOff(e);
  }
  rtRender();
}
function rtCreate() {
  const name = ($("#rtName")?.value || "").trim();
  if (!name) { toast("Give the topic a name first."); return; }
  const ids = new Set(), items = [];
  for (const r of RT.refs) if (r.on && r.item && !ids.has(r.item.id)) { ids.add(r.item.id); items.push(r.item); }
  if (!items.length) { toast("Tick at least one paper."); return; }
  rtCancel(false);
  libTagItems(name, items);
}
function rtCancel(draw = true) { Object.assign(RT, { stage: null, refs: [], err: "" }); if (draw) rtRender(); }

/* ---- the screen (in the Topics tab) ---- */
function rtButtonHTML() {
  return `<div class="rt-start"><button type="button" class="btn" data-rt="start">New topic from a document…</button>
    <span class="note">A manuscript, review or paper (PDF or Word): the papers in its reference list that are in your library become one topic.</span>
    <input type="file" id="rtFile" accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" hidden></div>`;
}
function rtHTML() {
  if (RT.stage === "reading") return `<div class="card lstatus" role="status" aria-live="polite" style="margin-top:16px"><span class="lspin" aria-hidden="true"></span><div><b>${esc(RT.file)}</b><div class="note">${esc(RT.step)}…</div></div><div class="lbar ind"><i></i></div></div>
    <div class="setrow"><button type="button" class="btn quiet" data-rt="cancel">Cancel</button></div>`;
  if (RT.stage === "error") return `<div class="card" style="margin-top:16px"><h3>Couldn't make a topic from ${esc(RT.file)}</h3><p class="note">${esc(RT.err)}</p>
    <div class="setrow"><button type="button" class="btn" data-rt="start">Choose another document</button><button type="button" class="btn quiet" data-rt="cancel">Close</button></div></div>`;
  const sure = RT.refs.filter(r => r.conf === "sure"), maybe = RT.refs.filter(r => r.conf === "maybe"), none = RT.refs.filter(r => !r.item);
  const nOn = new Set(RT.refs.filter(r => r.on && r.item).map(r => r.item.id)).size;
  const cite = r => `${esc(r.a || "?")}${r.y ? ` ${esc(r.y)}` : ""}${r.t ? ` · ${esc(r.t)}` : ""}`;
  const row = r => { const i = RT.refs.indexOf(r), it = r.item;
    return `<label class="rt-row"><input type="checkbox" data-rt-i="${i}" ${r.on ? "checked" : ""}><span><span class="rt-ref">${cite(r)}</span><span class="rt-lib">In your library: ${esc(it.label || it.title || it.name)}${it.year ? ` (${esc(it.year)})` : ""}</span></span></label>`; };
  const ts = allTopics();
  return `<div class="card rt" style="margin-top:16px">
    <div class="eyebrow">New topic from ${esc(RT.file)}</div>
    <h3>${RT.refs.length} references · ${sure.length + maybe.length} in your library</h3>
    <div class="ltag-row"><input id="rtName" value="${esc(RT.name)}" aria-label="Topic name" autocomplete="off" autocorrect="off" spellcheck="false">
      <button type="button" class="btn primary" data-rt="create">Add ${nOn} paper${nOn === 1 ? "" : "s"} to this topic</button><button type="button" class="btn quiet" data-rt="cancel">Cancel</button></div>
    ${ts.length ? `<div class="ltag-sug"><span class="note">Or an existing topic:</span> ${ts.map(t => `<button type="button" class="tchip" data-rt-name="${esc(t)}">${esc(t)}</button>`).join("")}</div>` : ""}
    ${sure.length ? `<h4>Found (${sure.length})</h4>${sure.map(row).join("")}` : ""}
    ${maybe.length ? `<h4>Possible matches (${maybe.length})</h4><p class="note">Same first author and year, or a similar title. Tick the ones that are right.</p>${maybe.map(row).join("")}` : ""}
    ${none.length ? `<details class="rt-none"><summary>Not in your library (${none.length})</summary><ol>${none.map(r => `<li>${cite(r)}${r.d ? ` · <span class="mono">${esc(r.d)}</span>` : ""}</li>`).join("")}</ol>
      <button type="button" class="btn quiet" data-rt="copy">Copy this list</button></details>` : ""}
  </div>`;
}
function rtRender() {
  if (S.view !== "library" || L.tab !== "topics") return;
  const box = $("#rtBox"); if (box) box.innerHTML = RT.stage ? rtHTML() : rtButtonHTML();
}

document.addEventListener("click", e => {
  const b = e.target.closest && e.target.closest("[data-rt],[data-rt-name]"); if (!b) return;
  if (b.dataset.rtName) { const i = $("#rtName"); if (i) { i.value = b.dataset.rtName; RT.name = b.dataset.rtName; } return; }
  const a = b.dataset.rt;
  if (a === "start") rtStart();
  else if (a === "cancel") rtCancel();
  else if (a === "create") rtCreate();
  else if (a === "copy") {
    const t = RT.refs.filter(r => !r.item).map(r => `${r.a}${r.y ? " " + r.y : ""}. ${r.t || ""}${r.d ? " doi:" + r.d : ""}`).join("\n");
    navigator.clipboard.writeText(t).then(() => toast("List copied"), () => toast("Couldn't copy the list."));
  }
});
document.addEventListener("change", e => {
  if (e.target.id === "rtFile" && e.target.files[0]) rtRun(e.target.files[0]);
  else if (e.target.dataset && e.target.dataset.rtI != null) {
    const r = RT.refs[+e.target.dataset.rtI]; if (r) r.on = e.target.checked;
    const n = new Set(RT.refs.filter(x => x.on && x.item).map(x => x.item.id)).size, btn = $('[data-rt="create"]');
    if (btn) btn.textContent = `Add ${n} paper${n === 1 ? "" : "s"} to this topic`;
  }
});
document.addEventListener("input", e => { if (e.target.id === "rtName") RT.name = e.target.value; });
