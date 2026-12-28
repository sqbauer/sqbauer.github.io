"use strict";
/* ----- review (spaced retrieval) ----- */
const DAY = 864e5;
// a card you have just written is first asked the next day (from 4 in the morning), like a highlight: answering it
// minutes after writing it tests nothing and would push its next question days away. "Practice" still asks it today.
function rvFirstDue(now = Date.now()) { const d = new Date(now); d.setHours(28, 0, 0, 0); return d.getTime(); }
function reviewTypes(card, img) { const t = []; if (img) t.push("fig"); t.push("who", "lab"); if (card.caveat) t.push("caveat"); return t; }
function processedRecs() { return allRecs().filter(r => r.card && r.card.finding); }
// a paper's cards: the first (r.card, its schedule under srs[type]) and any more (r.cards, under srs["c<at>:type"])
function cardsOfRec(r) {
  const out = r.card && r.card.finding ? [{ card: r.card, img: r.cardImg, pre: "" }] : [];
  for (const x of r.cards || []) if (x && x.finding && x.at) out.push({ card: x, img: x.img || null, pre: "c" + x.at + ":" });
  return out;
}
function reviewItems() {
  const out = [];
  for (const r of processedRecs()) for (const cd of cardsOfRec(r)) {
    const rr = cd.pre ? { ...r, card: cd.card, cardImg: cd.img } : r;   // the review screens read .card and .cardImg
    for (const t of reviewTypes(cd.card, cd.img)) out.push({ r: rr, t, key: cd.pre + t, s: (r.srs || {})[cd.pre + t] || { due: 0, ivl: 0, ease: 2.5, reps: 0, lapses: 0 } });
  }
  return [...out, ...hqItems()];          // and the highlights you asked to be quizzed on (recall.js)
}
const dueItems = () => reviewItems().filter(i => i.s.due <= Date.now());
function interleave(items) {
  const a = [...items].sort(() => Math.random() - .5), out = [];
  while (a.length) { const last = out[out.length - 1]; let k = a.findIndex(x => !last || x.r.id !== last.r.id); if (k < 0) k = 0; out.push(a.splice(k, 1)[0]); }
  return out;
}
// the library's review card: what's due, about how long it takes, and one button; Browse cards as a quiet link
function reviewBanner({ primary = false } = {}) {
  const tdue = typeof tbDue === "function" ? tbDue().length : 0;
  const tline = tdue ? `<button class="btn quiet" type="button" data-act="teachdue">Explain again: ${tdue}</button>` : "";
  const all = reviewItems(), n = new Set(all.map(i => i.r.id)).size; if (!n) return tdue ? `<article class="card lrev" aria-label="Review"><div class="lrev-t"><b>${tdue} explanation${tdue === 1 ? "" : "s"} to give again</b><span class="note">From memory, in your own words</span></div><div class="lrev-a">${tline}</div></article>` : "";
  const due = all.filter(i => i.s.due <= Date.now()), d = due.length, nhl = due.filter(i => i.t === "hl").length, papers = new Set(due.map(i => i.r.id)).size, ncards = new Set(due.filter(i => i.t !== "hl").map(i => i.r.id + "|" + (i.r.card.at || ""))).size;
  const mins = Math.max(1, Math.round(d * 30 / 60));   // about 30 seconds a card
  return `<article class="card lrev" aria-label="Review">
    <div class="lrev-t"><b>${d ? `${d} question${d === 1 ? "" : "s"} due` : "Review: all caught up"}</b><span class="note">${d ? `From ${[ncards ? `${ncards} card${ncards === 1 ? "" : "s"}` : "", nhl ? `${nhl} highlight${nhl === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ")} in ${papers} paper${papers === 1 ? "" : "s"} · about ${mins} min${d > RV_SESSION ? `, ${RV_SESSION} at a time` : ""}` : `${n} paper${n === 1 ? "" : "s"} · practice any time`}</span></div>
    <div class="lrev-a"><button class="btn ${primary && d ? "primary" : ""}" type="button" data-act="review">${d ? "Review" : "Open review"}</button><button class="btn quiet" type="button" data-act="cards">Browse cards</button>${tline}</div>
  </article>`;
}
function schedule(s, g) {
  s = { ...s };
  if (g === 1) { s.lapses = (s.lapses || 0) + 1; s.reps = 0; s.ease = Math.max(1.3, s.ease - .2); s.ivl = 0; s.due = Date.now() + 10 * 60e3; return s; }
  if (g === 2) { s.ivl = Math.max(1, Math.round((s.ivl || 1) * 1.2)); s.ease = Math.max(1.3, s.ease - .15); }
  if (g === 3) s.ivl = s.reps === 0 ? 1 : s.reps === 1 ? 3 : Math.round(s.ivl * s.ease);
  if (g === 4) { s.ivl = s.reps === 0 ? 3 : Math.round(Math.max(1, s.ivl) * s.ease * 1.3); s.ease += .15; }
  s.reps = (s.reps || 0) + 1; s.due = Date.now() + s.ivl * DAY; return s;
}
const ivlLabel = (s, g) => { const n = schedule(s, g); return g === 1 ? "10 min" : n.ivl === 1 ? "1 day" : n.ivl < 30 ? n.ivl + " days" : Math.round(n.ivl / 30) + " mo"; };
function patchRec(id, patch) {
  const key = keyOf(id), cur = recOf(id) || {};
  const r = { ...cur, ...patch, kind: "paper", id };
  // update only the changed fields; a record that is in memory but not (yet) in the database is written whole
  if (D.col) { D.recs.set(key, r); enqueue(key, () => D.col.doc(key).update(patch).catch(e => { if (/no document/.test(e && e.message)) return D.col.doc(key).set(D.recs.get(key) || r); throw e; })); }
  store.set("pw:" + id, localCopy(r));
  if (S.paper && S.paper.id === id) Object.assign(S.paper, patch);
}
const RV_SESSION = 20;                                 // a sitting: about ten minutes; what is left stays due
function startReview(practice, topic = "") {
  const t = topic.toLowerCase(), of = l => t ? l.filter(i => (i.r.tags || []).some(x => x.toLowerCase() === t)) : l;
  let q = practice ? interleave(of(reviewItems())).slice(0, 12) : interleave(of(dueItems())).slice(0, RV_SESSION);
  S.rv = { q, i: 0, shown: false, done: 0, practice, topic, total: q.length };
  S.view = "review"; render(); window.scrollTo(0, 0);
}
function cueFor(it) {
  if (it.t === "hl") return hqCue(it);
  const c = it.r.card, title = esc(it.r.title);
  if (it.t === "fig") return { type: "Key panel", q: "What does this show, and what did the authors conclude? Whose paper is it?", cue: `<div class="rvimg"><img src="${safeImg(it.r.cardImg)}" alt="Key panel, legend hidden"></div>` };
  if (it.t === "who") return { type: "Who found this", q: "Which lab, which year, which paper?", cue: `<div class="rvcue">${esc(c.finding)}</div>${c.prep ? `<div class="note">${esc(c.prep)}</div>` : ""}` };
  if (it.t === "lab") return { type: "Lab → finding", q: `What did the ${esc(c.lab)} lab show here?`, cue: `<div class="rvcue"><strong>${esc(c.lab)}</strong>${c.year ? ` · ${esc(c.year)}` : ""}</div><div class="note">${title}</div>` };
  return { type: "Caveat", q: "What's the main caveat or missing control?", cue: `<div class="rvcue">${title}</div><div class="note">${esc(c.finding)}</div>` };
}
function labsOverview() {
  const labs = new Map();
  for (const r of processedRecs()) { const k = r.card.lab.trim(); if (!labs.has(k)) labs.set(k, []); labs.get(k).push(r); }
  const list = [...labs.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  return `<div class="box"><h3><span>Labs you know</span><span class="mono" style="text-transform:none;letter-spacing:0">${list.length}</span></h3><div class="labs">${list.map(([lab, rs]) =>
    `<div><div class="lb">${esc(lab)}</div><ul>${rs.sort((a, b) => (b.card.year || 0) - (a.card.year || 0)).map(r => `<li>${esc(r.card.year || "")} ${esc(r.card.finding)}</li>`).join("")}</ul></div>`).join("") || `<p class="note" style="margin:0">None yet.</p>`}</div></div>`;
}
function renderReview() {
  $("#pTitle").textContent = "Review"; $("#pSub").textContent = `${processedRecs().length} processed paper${processedRecs().length === 1 ? "" : "s"}`;
  const R = S.rv, m = $("#main");
  const head = `<h2>${S.rv && S.rv.topic ? esc(S.rv.topic) : "Recall first, then look"}</h2>`;
  if (!reviewItems().length) {
    m.innerHTML = `<section class="view" style="max-width:980px">${head}<div class="card" style="margin-top:18px"><h3>Nothing to review yet</h3><p class="note">Open a paper, work through it, and write <strong>Your card</strong> in step 5: lab, finding, caveat and key panel. Then it shows up here. So does a highlight, when you choose <strong>Quiz me on this</strong>.</p></div></section>`;
    return;
  }
  if (!R || R.i >= R.q.length) {
    const next = reviewItems().map(i => i.s.due).filter(d => d > Date.now()).sort((a, b) => a - b)[0];
    m.innerHTML = `<section class="view" style="max-width:1100px">${head}<div class="rvwrap"><div class="rvcard" style="min-height:0">
      <div class="rvq">${R && R.total ? `Done: ${R.done} question${R.done === 1 ? "" : "s"} reviewed.` : "All caught up."}</div>
      <p class="note" style="margin:0">${dueItems().length ? `${dueItems().length} still due.` : next ? `Next card is due ${new Date(next).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}.` : ""} Short daily sessions work better than long occasional ones.</p>
      <div style="display:flex;gap:10px;flex-wrap:wrap">${dueItems().length ? `<button class="btn primary" type="button" data-act="review">${R && R.total ? "Review" : "Start with"} ${Math.min(RV_SESSION, dueItems().length)} ${R && R.total ? "more" : "of them"}</button>` : ""}<button class="btn" type="button" data-act="practice">Practice 12 random questions</button></div>
    </div>${labsOverview()}</div></section>`;
    return;
  }
  const it = R.q[R.i], cu = cueFor(it), c = it.r.card;
  const ans = `<div class="rvans">
      ${R.typed ? `<div class="note">Your answer: <span style="color:var(--ink)">${esc(R.typed)}</span></div>` : ""}
      ${it.t === "hl" ? hqAnswer(it) : `<div class="rvask-${it.t}">${onelinerHTML(c)}</div>`}
      <div class="note">${esc(it.r.title)}${it.r.authors?.length ? ` · ${esc(shortAuthors(it.r.authors))}` : ""}${c && c.fig ? ` · key panel Fig. ${esc(c.fig)}${esc(c.panel || "")}` : ""} · <button type="button" class="linkbtn" data-paperfrom="${esc(it.r.id)}">Open the paper</button>${it.t === "hl" ? ` · <button type="button" class="linkbtn" data-hqstop="1">Stop quizzing me on this</button>` : ""}</div>
      ${it.t !== "fig" && it.t !== "hl" && it.r.cardImg ? `<div class="rvimg"><img src="${safeImg(it.r.cardImg)}" alt="Key panel" style="max-height:220px"></div>` : ""}
      <div class="grades">${[[1, "Again"], [2, "Hard"], [3, "Good"], [4, "Easy"]].map(([g, l]) => `<button type="button" class="grade g${g}" data-grade="${g}">${l}<span>${R.practice ? "" : ivlLabel(it.s, g)}</span></button>`).join("")}</div>
      ${matchMedia("(hover: hover)").matches ? `<div class="note">Keys: 1–4 to grade.</div>` : ""}</div>`;
  m.innerHTML = `<section class="view" style="max-width:1100px">${head}
    <div class="rvbar" style="margin-top:14px"><span>${R.practice ? "Practice (your schedule doesn't change)" : "Due today"} · ${R.i + 1} of ${R.q.length}</span><div class="meter"><i style="width:${Math.round(R.i / R.q.length * 100)}%"></i></div></div>
    <div class="rvwrap"><div class="rvcard">
      <div class="rvtype">${esc(cu.type)}</div>
      <div class="rvq">${cu.q}</div>
      ${cu.cue}
      ${R.shown ? ans : `<textarea id="rvIn" aria-label="Your answer" placeholder="Type your answer (optional, but recalling it in words sticks better)">${esc(R.typed || "")}</textarea>
        <div><button class="btn primary" type="button" data-act="reveal-card">Show answer</button>${matchMedia("(hover: hover)").matches ? ` <span class="note">or press Enter</span>` : ""}</div>`}
    </div></div></section>`;   // (the list of labs and findings comes after the last question: beside one it gave the answer away)
  // the answer box takes focus on a computer; on a touch screen that would pop up the keyboard for every card
  if (!R.shown && !matchMedia("(hover:none) and (pointer:coarse)").matches) setTimeout(() => $("#rvIn")?.focus(), 0);
}
function gradeCard(g) {
  const R = S.rv; if (!R || !R.shown) return;
  const it = R.q[R.i];
  const cur = (recOf(it.r.id) || {}).srs || it.r.srs || {};       // the record's latest schedule (other cards of the paper may just have been graded)
  const before = { srs: cur, qLen: R.q.length, typed: R.typed };   // for Undo
  if (!R.practice) {
    const ns = schedule(it.s, g), srs = { ...cur, [it.key || it.t]: ns };
    patchRec(it.r.id, { srs }); it.r.srs = srs;
    if (g === 1) R.q.push({ ...it, s: ns });
  }
  R.done++; R.i++; R.shown = false; R.typed = "";
  renderReview(); window.scrollTo(0, 0);
  // a mis-tap on the wrong grade: put the card and its schedule back
  toastUndo(`Graded ${["", "Again", "Hard", "Good", "Easy"][g]}.`, () => {
    if (S.rv !== R) return;
    if (!R.practice) {
      patchRec(it.r.id, { srs: before.srs || {} }); it.r.srs = before.srs;
      R.q.length = before.qLen;
    }
    R.done--; R.i--; R.shown = true; R.typed = before.typed;
    if (S.view === "review") { renderReview(); window.scrollTo(0, 0); }
  }, null, 5000);
}
