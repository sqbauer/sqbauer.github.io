"use strict";
/* ---------- moving around: one history for the whole app ----------
   render() (render.js) tells this file about every screen change, so all routes work the same way:
   - a place is a screen you can go back to: the library, a topic, saved work, a wiki term, Ask, your cards, a review,
     Settings, an explanation, or a paper. The steps inside a paper are not places: Back leaves the paper.
   - Back (top left, a swipe from the left edge, ⌘[, the browser's back button) returns to the last place, at the spot
     where you left it. ⌘] goes forward again. Arriving at the library empties the history.
   - the main sections (Papers, Topics, Notebook, Wiki, Review) are always one tap away, see renderNav().
   Nothing of this is saved. The plan behind it: design/NAVIGATION-PLAN-2026-12.md */
const NAV = { stack: [], fwd: [], cur: null, go: null, tab: "papers", tabY: {}, stepY: new Map(), ret: null, jump: false, replace: false, asTab: false, scroll: 0, guard: false };
const PAGE_TABS = { papers: "Library", topics: "Topics", notebook: "Notebook", wiki: "Wiki" };
const navRoot = () => PW.single ? "upload" : "library";
const navIsRoot = v => v === "library" || v === "upload";
const navOnPaper = () => PAPER_VIEWS.includes(S.view) && !!S.paper;
function navKey() {
  if (navOnPaper()) return "paper:" + S.paper.id;
  if (navIsRoot(S.view)) return "root";
  const of = { topic: S.topic, record: S.recId, wiki: S.wk, teach: TB.cur ? TB.cur.id : TB.pick ? "pick" : "all" }[S.view];
  return S.view + (of ? ":" + of : "");
}
const navStep = () => S.view + (S.view === "figures" ? S.figIdx : "");
function navSnap() {
  const P = navOnPaper() ? S.paper : null;
  return { key: navKey(), view: S.view, y: 0, tab: L.tab, topic: S.topic, recId: S.recId, wk: S.wk, tb: TB.cur, tbFrom: TB.from, tbPick: TB.pick,
    paper: P && P.id, demo: !!(P && P.demo), name: P ? navPaperName(P) : "", file: P && S.openFile && S.openFile.id === P.id ? S.openFile.file : null, fig: S.figIdx, pinned: P ? S.pinned : null, lock: P ? S.backTo : null, step: P ? navStep() : "" };
}
function navPaperName(P) {
  if (P.demo) return "Example paper";
  const a = shortAuthors(authorsFor(P)), y = paperYear(P);
  return a ? [a, y].filter(Boolean).join(" ") : P.title;
}
const navCut = s => s.length > 32 ? s.slice(0, 30).trim() + "…" : s;
function pageName(p) {
  if (!p || p.key === "root") return PW.single ? "Start" : PAGE_TABS[p ? p.tab : NAV.tab] || "Library";
  if (p.view === "topic") return navCut(p.topic);
  if (p.view === "wiki") { const a = WKI.agg && WKI.agg.get(p.wk); return navCut(a ? a.name : "Wiki"); }
  if (p.paper) return navCut(p.name || "Paper");
  return { record: "Saved work", ask: "Ask", cards: "Cards", review: "Review", settings: "Settings", teach: "Teach it back" }[p.view] || "Library";
}
const navPrev = () => NAV.stack[NAV.stack.length - 1] || null;
const navBackName = () => pageName(navPrev());

/* ---- called by render(): before drawing, what kind of move is this? ---- */
function navTrack() {
  const c = NAV.cur, key = navKey(), jump = NAV.jump, replace = NAV.replace, asTab = NAV.asTab; NAV.jump = NAV.replace = NAV.asTab = false;
  if (S.view !== "cards") document.documentElement.classList.remove("cb-open");      // left with a card open: the page must scroll again
  if (!c) return "";
  const y = window.scrollY;
  if (key === c.key) {
    if (key === "root") { if (L.tab === NAV.tab) return ""; NAV.tabY[NAV.tab] = y; return "tab"; }
    if (!c.paper || c.step === navStep()) return "";
    NAV.scroll++;
    NAV.stepY.set(c.paper + "|" + c.step, y);
    if (!jump) NAV.ret = null;
    const at = s => PAPER_VIEWS.indexOf(s.replace(/\d+$/, "")) * 1000 + +(/\d+$/.exec(s) || [0])[0];
    return at(navStep()) > at(c.step) ? "next" : "prev";
  }
  if (!navOnPaper()) S.backTo = null;                                  // Claude's help is only hidden in the paper itself; Back to it hides it again
  NAV.scroll++; NAV.ret = null;
  c.y = y; if (c.key === "root") { c.tab = NAV.tab; NAV.tabY[NAV.tab] = y; }
  if (c.paper) NAV.stepY.set(c.paper + "|" + c.step, y);
  const g = NAV.go; NAV.go = null;
  if (g && g.to.key === key) {
    if (g.how === "back") { const i = NAV.stack.lastIndexOf(g.to); NAV.fwd.push(c); NAV.stack.length = Math.max(0, i); }
    else { NAV.stack.push(c); NAV.fwd = NAV.fwd.filter(x => x !== g.to); }
    return g.how;
  }
  NAV.fwd = [];
  if (key === "root") { NAV.stack = []; return asTab ? "tab" : "back"; }
  const top = navPrev();
  // (a look-up from your explanation goes deeper, also when it is in the paper you came from)
  if (top && top.key === key && S.backTo !== "teach") { NAV.stack.pop(); return "back"; }
  if (!replace && c.key !== "teach:pick") NAV.stack.push(c);          // choosing what to explain, and "next paper", aren't places to return to
  if (NAV.stack.length > 60) NAV.stack.splice(1, 1);
  return asTab ? "tab" : "fwd";
}
/* ---- and after drawing ---- */
function navShow(how) {
  NAV.cur = navSnap(); if (navIsRoot(S.view)) NAV.tab = L.tab;
  navReturnLink();
  if (how) navMove(how);
  navGuard();
}
const NAV_CALM = matchMedia("(prefers-reduced-motion: reduce)");
function navMove(how) {
  const m = $("#main"); if (!m || !m.animate || NAV_CALM.matches || document.hidden) return;
  const dx = { fwd: 22, back: -22, next: 12, prev: -12, tab: 0 }[how], big = how === "fwd" || how === "back";
  const go = el => el.animate([{ opacity: 0, transform: `translateX(${dx}px)` }, { opacity: 1, transform: "none" }], { duration: big ? 200 : 150, easing: "cubic-bezier(.2,.7,.2,1)" });
  (m.getAnimations ? m.getAnimations() : []).forEach(a => a.cancel()); go(m);
  if (big && !$("#paperHead").hidden) go($("#paperHead"));
}
// back to a height on the page; lists that fill in a moment later (the notebook, a long library) get there as they grow
function navScroll(y) {
  const id = ++NAV.scroll, t0 = performance.now(); window.scrollTo(0, y || 0);
  if (!y) return;
  const step = () => { if (id !== NAV.scroll || performance.now() - t0 > 1500 || window.scrollY >= y - 2) return; window.scrollTo(0, y); requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
for (const ev of ["wheel", "touchstart", "keydown", "mousedown"]) addEventListener(ev, () => { NAV.scroll++; }, { passive: true, capture: true });

/* ---- going back and forward ---- */
async function navTo(to, how) {
  if (to.view === "record" && !recOf(to.recId)) { NAV.stack = NAV.stack.filter(x => x !== to); if (how === "back") return navBack(); return; }
  const go = NAV.go = { to, how };
  S.backTo = to.lock || null;
  if (to.paper && !(S.paper && S.paper.id === to.paper)) {
    if (to.demo) openPaper(DEMO);
    else { const g = groupWithPdf(to.paper); await handleFile((g && fileForGroup(g)) || to.file, to.paper); }
    if (!S.paper || S.paper.id !== to.paper) {                       // moved or deleted meanwhile: skip it (handleFile said why)
      if (NAV.go === go) { NAV.go = null; if (how === "back") NAV.stack = NAV.stack.filter(x => x !== to); else NAV.fwd = NAV.fwd.filter(x => x !== to); renderHeader(navOnPaper()); }
      return;
    }
  }
  if (to.paper) { S.view = to.view; S.figIdx = Math.max(0, Math.min(S.paper.figures.length - 1, to.fig || 0)); S.pinned = to.pinned; S.backTo = to.lock || null; }
  else { S.view = to.view; S.topic = to.topic; S.recId = to.recId; S.wk = to.wk; L.tab = to.key === "root" ? to.tab : L.tab;
    if (to.view === "teach") { TB.cur = to.tb; TB.from = to.tbFrom; TB.pick = to.tbPick; }
    if (to.view === "cards") { CB.open = CB_FEED() ? -1 : (CB.back ?? -1); CB.back = -1; } }
  render(); navScroll(to.y); viewFocus();
  if (to.key === "root" && !PW.single) runMetaQueue();
}
function navBack() {
  const to = navPrev();
  if (!to) { if (!navIsRoot(S.view)) { S.backTo = null; S.view = navRoot(); L.tab = NAV.tab; render(); navScroll(NAV.tabY[NAV.tab]); } return; }
  return navTo(to, "back");
}
function navForward() { const to = NAV.fwd[NAV.fwd.length - 1]; if (to) return navTo(to, "fwd"); }
// for reading mode opened from a page: closing it goes back to that page (if a paper's own screen came in between)
function navReturn() {
  const c = NAV.cur; if (!c) return null; const key = c.key;
  return () => { const to = [...NAV.stack].reverse().find(x => x.key === key); if (to) navTo(to, "back"); };
}
// a topic got another name: the places that show it follow
function navTopic(from, to) { for (const p of [...NAV.stack, ...NAV.fwd, NAV.cur]) if (p && p.view === "topic" && p.topic === from) { p.topic = to; p.key = "topic:" + to; } }

/* ---- something covering the page: Back belongs to that first ---- */
const navCovered = () => ["rdm-open", "fd-on", "fv-open", "au-open", "brain-open", "cb-open", "reg-open", "keys-open", "tp-open", "pw-chat"].some(c => document.documentElement.classList.contains(c)) || !!openMenu.cur || !$("#progress").hidden;
addEventListener("keydown", e => {
  const br = (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key === "[" || e.key === "]");
  const ar = !LS_MAC && e.altKey && !e.metaKey && !e.ctrlKey && (e.key === "ArrowLeft" || e.key === "ArrowRight");
  if ((!br && !ar) || e.defaultPrevented) return;
  e.preventDefault(); const back = e.key === "[" || e.key === "ArrowLeft";
  if (back && document.documentElement.classList.contains("rdm-open") && !document.documentElement.classList.contains("fv-open")) { rmClose(); return; }
  if (navCovered()) return;
  if (back) navBack(); else navForward();
});
// in a browser: its back button moves inside the app instead of leaving it. One spare history entry is kept while there is somewhere to go back to.
function navGuard() {
  if ((PW.native && !window.pwDesktop) || NAV.guard || !NAV.stack.length) return;
  try { history.pushState({ pw: 1 }, ""); NAV.guard = true; } catch {}
}
addEventListener("popstate", () => {
  if (!NAV.guard) return; NAV.guard = false;
  const top = document.documentElement.classList;
  if (top.contains("fv-open")) fvClose(); else if (top.contains("rdm-open")) rmClose(); else if (top.contains("fd-on")) { if (FEED.open && !FEED.el.hidden) feedClose(); else lsClose(); }
  else if (!navCovered()) navBack();
  else if ($("#progress").hidden) (document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));   // a window on top: close that
  navGuard();
});
// a swipe from the left edge
{
  let g = null, pill = null;
  const end = ok => { if (!g) return; const on = g.on; g = null; document.removeEventListener("touchmove", move); if (pill) { pill.hidden = true; pill.classList.remove("ready"); } if (on && ok) navBack(); };
  const move = e => {
    if (!g || e.touches.length !== 1) { end(false); return; }
    const dx = e.touches[0].clientX - g.x, dy = e.touches[0].clientY - g.y;
    if (!g.on) { if (Math.abs(dy) > 12 && Math.abs(dy) > dx) { end(false); return; } if (dx < 12) return; g.on = true;
      if (!pill) { pill = document.createElement("div"); pill.className = "navpill"; pill.setAttribute("aria-hidden", "true"); document.body.appendChild(pill); }
      pill.innerHTML = chev("l") + `<span>${esc(navBackName())}</span>`; pill.hidden = false; }
    e.preventDefault(); g.dx = dx; const k = Math.min(1, dx / 90);
    pill.style.transform = `translate(${Math.round(-100 + 100 * k)}%,-50%)`; pill.classList.toggle("ready", dx >= 90);
  };
  document.addEventListener("touchstart", e => {
    if (e.touches.length !== 1 || e.touches[0].clientX > 24 || !NAV.stack.length || navCovered()) { end(false); return; }
    g = { x: e.touches[0].clientX, y: e.touches[0].clientY, on: false, dx: 0 }; document.addEventListener("touchmove", move, { passive: false });
  }, { passive: true });
  document.addEventListener("touchend", () => end(!!g && g.dx >= 90), { passive: true });
  document.addEventListener("touchcancel", () => end(false), { passive: true });
}

/* ---- the main sections: in the top bar, on a phone at the bottom ---- */
const NAV_ICONS = { papers: "M6 3.5h8l4 4V20.5H6zM14 3.5v4h4M9 12h6M9 15.5h6", topics: "M4 4.5h7.5l8 8-7 7-8.5-8zM8.2 8.7h.01", notebook: "M6 3.5h12v17H6zM9.5 3.5v17M12.5 8h3M12.5 11.5h3", wiki: "M12 6.5C10 5 7 4.5 4 5v13.5c3-.5 6 0 8 1.500 2-1.500 5-2 8-1.500V5c-3-.5-6 0-8 1.500zM12 6.500V20", review: "M8 7.500h12v12H8zM5 16.500H4v-12h12v1M11.500 13.500l2 2 3.500-4" };
const navSection = () => S.view === "library" ? L.tab : { topic: "topics", record: "papers", wiki: "wiki", review: "review", cards: "review" }[S.view] || "";
function renderNav(onPaper) {
  let n = $("#mainNav");
  if (!n) { n = document.createElement("nav"); n.id = "mainNav"; n.className = "mainnav lseg"; n.setAttribute("aria-label", "Main sections"); $("#brandBtn").after(n); }
  const on = !onPaper && !PW.single && S.view !== "upload" && !!(L.meta.items.length || allRecs().length);
  n.hidden = !on; document.documentElement.classList.toggle("has-nav", on); if (!on) return;
  const recs = allRecs(), cur = navSection(), due = dueItems().length;
  const tabs = [["papers", "Papers", L.meta.items.length ? buildGroups().length : recs.length], ["topics", "Topics", allTopics().length], ["notebook", "Notebook", recs.reduce((a, r) => a + (r.nNotes || 0), 0)],
    ["wiki", "Wiki", WKI.agg ? [...WKI.agg.values()].filter(a => a.show).length : ""], ["review", "Review", due || ""]];
  const html = tabs.map(([k, l, c]) => `<button type="button" ${k === "review" ? "data-navrev" : "data-ltab"}="${k}"${k === cur ? ' aria-current="page"' : ""}><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="${NAV_ICONS[k]}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/></svg><span class="nl">${l}</span> <span class="c${k === "review" && due ? " due" : ""}"${k === "review" && due ? ` aria-label="${due} due"` : ""}>${c}</span></button>`).join("");
  if (n._html !== html) { const f = n.contains(document.activeElement) && document.activeElement.className !== undefined ? [...n.children].indexOf(document.activeElement) : -1; n.innerHTML = n._html = html; if (f >= 0) n.children[f]?.focus({ preventScroll: true }); }
}
document.addEventListener("click", e => {
  const t = e.target.closest && e.target.closest("[data-ltab], [data-navrev], .step[data-view]"); if (!t) return;
  if (t.matches(".step")) {                                            // the numbered steps return to where you were on that step
    if (!navOnPaper() || t.dataset.view === S.view) return;
    const P = S.paper, k = P.id + "|" + t.dataset.view + (t.dataset.view === "figures" ? S.figIdx : ""), y = NAV.stepY.get(k);
    if (y) requestAnimationFrame(() => { if (S.paper === P && S.view === t.dataset.view) navScroll(y); });
    return;
  }
  S.backTo = null; NAV.asTab = true;
  if (t.dataset.navrev) {
    if (S.view === "review") { NAV.asTab = false; navScroll(0); return; }
    // in the middle of a review: carry on; otherwise a new one with what is due now
    const R = S.rv; if (R && !R.practice && !R.topic && R.i > 0 && R.i < R.q.length) { S.view = "review"; render(); window.scrollTo(0, 0); } else startReview(false);
    return;
  }
  const k = t.dataset.ltab, same = S.view === "library" && L.tab === k;
  requestAnimationFrame(() => { if (S.view === "library" && L.tab === k) navScroll(same ? 0 : NAV.tabY[k] || 0); });
}, true);

/* ---- a figure reference took you to a figure: back to the sentence ---- */
function navJump() { if (navOnPaper()) { NAV.ret = { paper: S.paper.id, view: S.view, fig: S.figIdx, y: window.scrollY, pinned: S.pinned }; NAV.jump = true; } }
function navReturnLink() {
  const r = NAV.ret; if (!r || !navOnPaper() || S.paper.id !== r.paper || $("#navRet")) return;
  const box = $("#main > .view"); if (!box) return;
  const name = r.view === "figures" ? `Figure ${S.paper.figures[r.fig].n}` : { background: "Background", question: "Goal & question", discussion: "Discussion", card: "Your card" }[r.view];
  box.insertAdjacentHTML("afterbegin", `<button class="btn navret" id="navRet" type="button" data-navret="1">${chev("l")}Back to ${esc(name)}</button>`);
}

/* ---- opening things from a page ---- */
// a paper from the library list, at a step or figure; returns the paper, or null when it didn't open
async function openPaperAt(L_, view, fig, panel) {
  if (!S.paper || S.paper.id !== L_.id) await handleFile(fileForGroup(L_.g), L_.id);
  const P = S.paper; if (!P || P.id !== L_.id) return null;
  if (fig) { const i = P.figures.findIndex(f => f.n === +fig); if (i < 0) { toast(`Figure ${fig} wasn't found in this paper.`); view = navOnPaper() ? S.view : "background"; } else { S.figIdx = i; S.pinned = panel ? { fig: +fig, panel } : null; } }
  S.view = view; render(); window.scrollTo(0, 0); return P;
}
// a paper's saved work (notes, card, chat)
function openRecord(id) { S.recId = id; S.view = "record"; render(); window.scrollTo(0, 0); }
// the library entry with a PDF for a record: by id, else the same title under another file
function groupWithPdf(id) {
  const r = recOf(id) || {}, nt = normTitle(r.title || ""), gs = buildGroups();
  const g = gs.find(x => x.id === id || x.members.some(m => m.id === id)) || (nt.length >= 25 ? gs.find(x => normTitle(x.title) === nt) : null);
  return g && fileForGroup(g) ? g : null;
}
// open the paper itself; without its PDF, your saved work on it
async function openPaperFrom(id) {
  const g = groupWithPdf(id);
  if (!g) { if (S.view !== "record") openRecord(id); toast("The PDF isn't in your Papers folder, so this is your saved work on it.", 5000); return; }
  if (S.paper && S.paper.id === g.id && !S.paper.demo) { const w = stepLoad(g.id); S.view = w && PAPER_VIEWS.includes(w.view) ? w.view : "background"; render(); window.scrollTo(0, 0); return; }
  await handleFile(fileForGroup(g), g.id);
}
document.addEventListener("click", e => {
  const t = e.target.closest && e.target.closest("[data-navret], [data-paperfrom]"); if (!t) return;
  if (t.dataset.navret) { const r = NAV.ret; NAV.ret = null; if (!r || !S.paper) return; S.view = r.view; S.figIdx = r.fig; S.pinned = r.pinned; render(); navScroll(r.y); viewFocus(); return; }
  const inner = e.target.closest("button, a"); if (inner && inner !== t && t.contains(inner)) return;   // a button inside the card does its own thing
  if (t.tagName !== "BUTTON" && !getSelection().isCollapsed) return;                                                              // selecting text isn't a tap
  openPaperFrom(t.dataset.paperfrom);
});
