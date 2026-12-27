"use strict";
/* ---------- recall while reading ----------
   1. Before a figure you haven't seen: one optional line, what do you expect it to show? It is asked at the end of the
      step before it, because the figure's own title gives the answer away. On the figure you see your line again and say
      whether it held. Kept as an ordinary note on that figure ("Expected: …", then "Result: …").
   2. "Quiz me on this" on a highlight: it joins the review, first asked the next day, as the sentence with its key words
      left out (or your comment on it, when that is a question). Its schedule sits with the paper's card schedules:
      srs["m<hash of the sentence>:hl"], so changing the colour keeps it. The sentence itself stays in the highlight. */

/* ---- what you expect of a figure ---- */
const XP_HEAD = "Expected: ", XP_RES = "\nResult: ";
const XP_OPTS = ["as expected", "partly", "not as expected"];
const xpNote = (P, n) => (P.notes || []).filter(x => x.kind === "note" && x.fig === n && String(x.text).startsWith(XP_HEAD)).pop();
function xpParts(note) { const [a, b] = note.text.slice(XP_HEAD.length).split(XP_RES); return { text: a, res: b || "" }; }
function xpNext(P) { return S.view === "question" ? P.figures[S.figIdx] : S.view === "figures" ? P.figures[S.figIdx + 1] : null; }
function xpAskHTML(P) {
  const f = xpNext(P); if (!f || P.seen.has(f.n)) return "";
  const id = "xpIn" + f.n, was = xpNote(P, f.n), q = P.briefs?.[f.n]?.question;
  if (!DRAFT_IDS.includes(id)) DRAFT_IDS.push(id);      // a line being typed survives a re-render, like the other fields
  return `<div class="xp-ask"><label for="${id}">Before Figure ${f.n}: what do you expect it to show?</label>
    ${q ? `<p class="note">It asks: ${esc(q)}</p>` : ""}
    <input id="${id}" data-xpfig="${f.n}" type="text" maxlength="300" autocomplete="off" placeholder="One line, optional" value="${esc(was ? xpParts(was).text : "")}"></div>`;
}
function xpShownHTML(P, f) {
  const n = xpNote(P, f.n); if (!n) return "";
  const { text, res } = xpParts(n);
  return `<section class="xp-was" aria-label="What you expected"><div class="eyebrow">You expected</div><p>${esc(text)}</p>
    <div class="xp-res"><span class="note" id="xpQ">Did it hold?</span><div class="seg" role="group" aria-labelledby="xpQ">${XP_OPTS.map(o => `<button type="button" data-xpres="${o}" aria-pressed="${o === res}">${o[0].toUpperCase() + o.slice(1)}</button>`).join("")}</div></div></section>`;
}
function xpUpdate(P, note, text) {
  note.text = text;
  if (!P.demo) updChild(P.id, "notes", note._id, { text }).catch(e => { console.warn("expectation", e); toast("Couldn't save this. Try again."); });
  if (typeof nbStale === "function") nbStale();
}
function xpSave() {
  const el = document.querySelector("[data-xpfig]"), P = S.paper; if (!el || !P) return;
  const n = +el.dataset.xpfig, text = el.value.trim().replace(/\s+/g, " "), was = xpNote(P, n);
  draftsClear([el.id]);
  if (!text || (was && xpParts(was).text === text)) return;
  if (was) { xpUpdate(P, was, XP_HEAD + text); return; }
  const note = { kind: "note", text: XP_HEAD + text, fig: n, panel: null };
  addChild(P, "notes", note).catch(e => { console.warn("expectation", e); toast("Couldn't save this. Try again."); });
  P.notes = [...(P.notes || []), note]; persistPaper(P);
}
// leaving for a figure saves the line first (before the click handler in events.js draws the figure)
document.addEventListener("click", e => { if (e.target.closest && e.target.closest('[data-go="figures"], [data-fig-idx], .step[data-view="figures"]')) xpSave(); }, true);
document.addEventListener("keydown", e => {
  if (e.key !== "Enter" || e.isComposing || !e.target.dataset || !e.target.dataset.xpfig) return;
  e.preventDefault(); document.querySelector(S.view === "question" ? '.nextbar [data-go="figures"]' : `.figfoot [data-fig-idx="${S.figIdx + 1}"]`)?.click();
});
document.addEventListener("click", e => {
  const b = e.target.closest && e.target.closest("[data-xpres]"), P = S.paper; if (!b || !P) return;
  const f = P.figures[S.figIdx], n = f && xpNote(P, f.n); if (!n) return;
  const { text, res } = xpParts(n), v = b.dataset.xpres;
  xpUpdate(P, n, XP_HEAD + text + (res === v ? "" : XP_RES + v)); render();
  document.querySelector(`[data-xpres="${v}"]`)?.focus({ preventScroll: true });
});

/* ---- reading mode first for the long text: the main button until you've opened it ---- */
const RF = new Set();
const rfKey = P => P.id + "|" + (S.view === "discussion" ? "discussion" : "start");
function readFirst(P) {
  if (S.view === "background") return !RF.has(rfKey(P)) && !(!P.demo && P.id && (rmLoad(P.id) || {}).at);
  return S.view === "discussion" && !!(P.disc && P.disc.revealed) && discText(P).length > 0 && !RF.has(rfKey(P));
}
const readInHTML = P => `<div class="readin"><button type="button" class="btn${readFirst(P) ? " primary" : ""}" data-readin="1">Read in pages</button></div>`;
async function readIn() {
  const P = S.paper; if (!P) return;
  const disc = S.view === "discussion" && !!(P.disc && P.disc.revealed);
  RF.add(rfKey(P)); render(); await rmOpen();
  if (!disc) return;
  const go = () => { const t = (RM.toc || []).find(x => /^discussion/i.test(x.name)); if (t && !RM.el.hidden) rmGo(t.page, false); };
  go();
}
document.addEventListener("click", e => { if (e.target.closest && e.target.closest("[data-readin]")) readIn(); });

/* ---- quiz me on a highlight ---- */
const HQ_RE = /^m[0-9a-z]+:hl$/;
const HQ = { c: new Map(), busy: new Set() };          // marks of papers that have quizzed highlights: id → { at, col, marks }
function hqKey(text) { let h = 0x811c9dc5; for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0; return "m" + h.toString(36) + ":hl"; }
const hqCan = P => !!P && !P.demo && !PW.single;
const hqSrs = id => (recOf(id) || {}).srs || {};
const hqOn = (id, text) => hqKey(text) in hqSrs(id);
const hqClean = t => String(t).replace(/\s*refs(?=[\s.,;:)]|$)/g, "").replace(/\(\s*\)/g, "").replace(/\s+/g, " ").trim();
function hqSet(id, texts, on) {
  const before = hqSrs(id), srs = { ...before }, keys = texts.map(hqKey);
  for (const k of keys) { if (!on) delete srs[k]; else if (!srs[k]) srs[k] = { due: Date.now() + DAY, ivl: 0, ease: 2.5, reps: 0, lapses: 0 }; }
  patchRec(id, { srs });
  const undo = () => { const cur = { ...hqSrs(id) }; for (const k of keys) { if (k in before) cur[k] = before[k]; else delete cur[k]; } patchRec(id, { srs: cur }); hqRedraw(); };
  toastUndo(on ? `Added to your review. ${texts.length > 1 ? "First questions" : "First question"} tomorrow.` : "Taken out of your review.", undo);
}
const hqLabel = on => on ? "In your review ✓" : "Quiz me on this";
function hqMarks(id) {
  const P = S.paper; if (P && P.id === id && P.hydrated) return P.marks || [];
  const c = HQ.c.get(id), ok = c && c.col === D.col;
  if ((!ok || Date.now() - c.at > 60e3) && !HQ.busy.has(id)) {
    HQ.busy.add(id); const col = D.col;
    listChildren(id, "marks").then(marks => {
      HQ.c.set(id, { at: Date.now(), col, marks }); HQ.busy.delete(id);
      if (!ok || JSON.stringify(c.marks) !== JSON.stringify(marks)) hqRedraw();
    }, () => HQ.busy.delete(id));
  }
  return ok ? c.marks : [];
}
// the highlights arrived: refresh the count in the library, or the review's start page; never a question you are on
function hqRedraw() {
  if (S.view === "review" && (!S.rv || S.rv.i >= S.rv.q.length)) renderReview();
  else if (S.view === "library" && L.tab === "notebook") renderNotebook();
  else if (S.view === "library" && L.tab === "papers") {
    const el = $(".lrev"), a = document.activeElement;
    if (el) el.outerHTML = reviewBanner({ primary: !!el.querySelector('.primary') });
    else if (!(a && a.matches("input, textarea"))) renderLibrary();
  }
}
function hqItems() {
  const out = [];
  for (const r of allRecs()) {
    const keys = Object.keys(r.srs || {}).filter(k => HQ_RE.test(k)); if (!keys.length) continue;
    const by = new Map(hqMarks(r.id).filter(m => m.text).map(m => [hqKey(m.text), m]));
    for (const key of keys) if (by.has(key)) out.push({ r, t: "hl", key, s: r.srs[key], mk: by.get(key) });
  }
  return out;
}
// the sentence with its key words left out: what changed and which way, numbers, and the longer words near its end
const HQ_STOP = new Set("about above after again against also although among because been before being between both could does doing down during each either even from further have having here however into itself just more most much only other over same should since some such than that their them then there therefore these they this those through thus together toward towards under until upon very were what when where whether which while with within without would your using used show shows showed shown suggest suggests suggested indicate indicates indicating found find result results data study studies here figure".split(" "));
const HQ_DIR = /^(increas|decreas|reduc|enhanc|impair|abolish|suppress|inhibit|excit|activat|elevat|lower|higher|great|small|larger|faster|slower|earlier|later|delay|advanc|prevent|block|predict|correlat|necessary|sufficient|absent|before|unchanged|unaffected|not$|no$|only$|independent|dependent)/i;
function hqGaps(text) {
  const words = text.split(" "), cand = []; let depth = 0;
  words.forEach((w, i) => {
    const inside = depth > 0 || /^[([]/.test(w); depth = Math.max(0, depth + (w.match(/[([]/g) || []).length - (w.match(/[)\]]/g) || []).length);
    const core = w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}%]+$/gu, ""); if (!core || inside) return;
    const num = /^\d/.test(core), dir = HQ_DIR.test(core);
    if (!num && !dir && (core.length < 4 || HQ_STOP.has(core.toLowerCase()))) return;
    cand.push({ i, core, v: (dir ? 4 : num ? 3 : 0) + (core.length >= 7 ? 1 : 0) + (/^[A-Z0-9-]{2,}$/.test(core) ? 1 : 0) + 1.5 * i / words.length });
  });
  const n = words.length < 12 ? 1 : words.length < 25 ? 2 : 3, pick = [];
  for (const c of cand.sort((a, b) => b.v - a.v || a.i - b.i)) { if (pick.length === n) break; if (pick.every(p => Math.abs(p.i - c.i) > 2)) pick.push(c); }
  return { words, gaps: new Map(pick.map(p => [p.i, p.core])) };
}
function hqSentence(text, open) {
  const { words, gaps } = hqGaps(hqClean(text));
  return words.map((w, i) => {
    const g = gaps.get(i); if (!g) return esc(w);
    const at = w.indexOf(g);
    return esc(w.slice(0, at)) + (open ? `<mark class="hq-ans">${esc(g)}</mark>` : `<span class="hq-gap" role="img" aria-label="gap"></span>`) + esc(w.slice(at + g.length));
  }).join(" ");
}
function hqCue(it) {
  const c = (it.mk.comment || "").trim(), own = /\?$/.test(c), title = `<div class="note">${esc(it.r.title)}</div>`;
  if (own) return { type: "Your question", q: esc(c), cue: title };
  return { type: "Your highlight", q: "What goes in the gaps, and why does it matter?", cue: `<div class="rvcue hq-cue">${hqSentence(it.mk.text, false)}</div>${title}` };
}
function hqAnswer(it) {
  const c = (it.mk.comment || "").trim();
  return `<div class="rvcue hq-cue">${hqSentence(it.mk.text, true)}</div>${c && !/\?$/.test(c) ? `<div class="note">Your comment: ${esc(c)}</div>` : ""}`;
}
// from the step pages (the bar above a selection): highlights in yellow first what isn't highlighted yet
async function hqFromStep() {
  const P = S.paper, sel = HL.sel; if (!hqCan(P) || !sel) return;
  const texts = sel.hits.map(h => h.text), on = texts.every(t => hqOn(P.id, t));
  try {
    if (!on) for (const h of sel.hits) if (!(P.marks || []).some(m => m.text === h.text)) P.marks = [...(P.marks || []), await addChild(P, "marks", { text: h.text, para: h.para, color: "y" })];
  } catch { toast("Couldn't save the highlight."); return; }
  getSelection().removeAllRanges(); hlHide(); render(); hqSet(P.id, texts, !on);
}
async function hqFromReader() {
  const P = S.paper, t = RM.sel && RM.sel.sentence; if (!hqCan(P) || !t) return;
  const has = (RM.marks || []).some(m => m.text === t), on = has && hqOn(P.id, t);
  if (has) rmSheetClose(); else { await rmHighlight("y"); if (!(RM.marks || []).some(m => m.text === t)) return; }
  hqSet(P.id, [t], !on);
}
document.addEventListener("click", e => {
  const b = e.target.closest && e.target.closest("[data-nbquiz], [data-hqstop]"); if (!b) return;
  if (b.dataset.nbquiz) { const it = nbFind(b.dataset.nbquiz); if (it) { hqSet(it.paper.id, [it.text], !hqOn(it.paper.id, it.text)); renderNotebook(); } return; }
  const R = S.rv, it = R && R.q[R.i]; if (!it || it.t !== "hl") return;
  R.q = R.q.filter((x, i) => i < R.i || x.key !== it.key || x.r.id !== it.r.id); R.shown = false; R.typed = "";
  hqSet(it.r.id, [it.mk.text], false); renderReview();
});

/* ---- one line from memory at the end of a section (reading mode) ----
   After the Introduction, the Results and the Discussion the reader is asked what the section said, in one line and
   without looking. Recalling it right away, before reading on, is what makes it stay; rereading does not. The line is an
   ordinary note on the paper ("Results in one line: …"), so it shows with the notes, in the notebook and in the export.
   When Claude's one-line summaries exist (Contents), the section's summary is shown after saving, to check against. */
const srHead = sec => `${sec} in one line: `;
const srNote = (P, sec) => (P.notes || []).filter(x => x.kind === "note" && !x.fig && String(x.text).startsWith(srHead(sec))).pop();
const srMine = (P, sec) => { const n = srNote(P, sec); return n ? n.text.slice(srHead(sec).length) : ""; };
function srHTML(P, sec) {
  if (rmPref("recall", "1") !== "1") return "";
  const mine = srMine(P, sec);
  return `<button type="button" class="rdm-figcard rdm-recall${mine ? " done" : ""}" data-recall="${esc(sec)}"><span class="k">${mine ? `${esc(sec)} in your words` : "Before you go on"}</span><span class="t">${mine ? esc(mine) : `From memory, in one line: what did the ${esc(sec)} say?`}</span><span class="go">${mine ? "Change ›" : "Write it ›"}</span></button>`;
}
function srOpen(sec, saved) {
  const P = S.paper; if (!P) return;
  const mine = srMine(P, sec), sum = (typeof rmSums === "function" && rmSums() || {})[sec];
  RM.sheetKind = "recall";
  if (saved) {
    rmSheet(`${sec} in one line`, `<div class="rdm-sr"><div class="cmp"><div class="lbl">Yours</div><p>${esc(mine)}</p></div><div class="cmp"><div class="lbl">Claude's summary</div><p>${esc(sum)}</p></div>
      <p class="note">Anything in the summary you left out is worth a second look before you read on.</p><button type="button" class="rdm-btn primary" data-rm="sheet-close">Done</button></div>`);
    return;
  }
  rmSheet(`${sec} in one line`, `<div class="rdm-sr"><label class="sr-only" for="srIn">What did the ${esc(sec)} say?</label>
    <textarea id="srIn" maxlength="400" placeholder="Without looking back: what did it say?" enterkeyhint="done">${esc(mine)}</textarea>
    <p class="note">Kept with this paper's notes${P.demo ? " (example paper: not saved)" : ""}.</p>
    <button type="button" class="rdm-btn primary" data-sheet="recall-save" data-v="${esc(sec)}">Save</button></div>`);
  $("#srIn")?.focus({ preventScroll: true });
}
async function srSave(sec) {
  const P = S.paper, el = $("#srIn"); if (!P || !el) return;
  const text = el.value.trim().replace(/\s+/g, " "), was = srNote(P, sec);
  if (!text || (was && srMine(P, sec) === text)) { rmSheetClose(); return; }
  try {
    if (was) xpUpdate(P, was, srHead(sec) + text);
    else { const n = await addChild(P, "notes", { kind: "note", text: srHead(sec) + text, fig: null, panel: null }); P.notes = [...(P.notes || []), n]; persistPaper(P); }
  } catch (e) { console.warn("section line", e); toast("Couldn't save this. Try again."); return; }
  // the line takes the prompt's place in the text; the pages are laid out again around it, keeping the place
  const b = [...RM.flow.querySelectorAll(".rdm-recall")].find(x => x.dataset.recall === sec);
  if (b) { b.outerHTML = srHTML(P, sec); rmLayout(RM.pages > 1 ? RM.page / (RM.pages - 1) : 0); }
  if ((typeof rmSums === "function" && rmSums() || {})[sec]) srOpen(sec, true); else { rmSheetClose(); toast(P.demo ? "Saved for now (example paper: not kept)" : "Saved to this paper's notes"); }
}
document.addEventListener("keydown", e => {
  if (e.key !== "Enter" || e.shiftKey || e.isComposing || e.target.id !== "srIn") return;
  e.preventDefault(); const b = document.querySelector('[data-sheet="recall-save"]'); if (b) srSave(b.dataset.v);
});
