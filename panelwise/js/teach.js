"use strict";
/* ---------- Teach it back (the Feynman technique) ----------
   Pick a part of a paper (the whole paper, a section, a figure, a paragraph), explain it from memory in plain
   words, and Claude reads your explanation against that part of the paper. It never explains it for you: it
   only names the gaps, as questions (left out, check this, jargon, leap), and when you're stuck it helps one step
   at a time: a narrower question and where to look, then smaller steps, and last the authors' own words.
   Hints are checked before they're shown: one that copies the paper or a number you didn't write is dropped.
   While you're teaching a paper back, the shortcuts that would do the work for you (chat, the figure brief,
   Claude's sentence explanations) are hidden. Every gap and strength is tagged with a skill, so "Your
   understanding" can show what you tend to miss and where you're strong. Explanations are saved ("tb~"
   documents, synced) and come back to teach again from memory after a while.
   Without an API key it is a self-check: compare with the paper and mark what you covered and what you missed. */
const TB = { cur: null, from: null, busy: false, ctl: null, y: 0, peek: false, back: null };
D.teach = D.teach || new Map();
const TB_SKILLS = {
  question: ["The question and why it matters", "I said what question it answers and why it matters"],
  design: ["What they did: design and controls", "I said what they did, and what it was compared with"],
  result: ["What they found", "I said what they found, including direction and size"],
  stats: ["Numbers and statistics", "I gave the numbers that matter (n, effect size, statistics)"],
  logic: ["From result to conclusion", "I said how the result supports their conclusion"],
  limits: ["Limits and other explanations", "I said what it doesn't show, or another explanation"],
  context: ["How it fits other work", "I said how it fits with what was already known"],
  terms: ["Explaining terms plainly", "Every technical term is explained in plain words"],
};
const TB_KINDS = { missing: ["Left out", "st-toread"], wrong: ["Check this", "j-no"], jargon: ["Jargon", "j-part"], leap: ["Leap in reasoning", "st-reading"] };
const TB_STUCK = ["Give me a hint", "Still stuck: break it down", "Show me the authors' words"];
const tbHash = s => Array.from(String(s)).reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36);
const tbId = (paper, key) => "tb~" + tbHash(paper + "|" + key) + "-" + String(key).length;
const tbList = () => [...D.teach.values()].sort((a, b) => (b.updated || 0) - (a.updated || 0));
const tbLast = d => d && d.attempts && d.attempts[d.attempts.length - 1];
const teachLocked = () => S.backTo === "teach";
function tbSave(d) {
  d.updated = Date.now(); D.teach.set(d.id, d);
  if (typeof nbStale === "function") nbStale();
  if (D.col) enqueue(d.id, () => D.col.doc(d.id).set(JSON.parse(JSON.stringify(d))));
  else store.set("pw:" + d.id, d);
}
// how long until an explained part comes back: 7, 21, 63 … days
const tbInterval = rounds => 7 * Math.pow(3, Math.max(0, rounds - 1)) * 864e5;
const tbDue = () => tbList().filter(d => d.status === "explained" && d.due && d.due <= Date.now());

/* ---- the parts of a paper you can teach back, and their text ---- */
const TB_SECS = [["intro", "Introduction"], ["results", "Results"], ["discussion", "Discussion"], ["methods", "Methods"]];
function tbScopes(P) {
  const out = [{ type: "paper", key: "paper", name: "The whole paper" }];
  for (const [k, n] of TB_SECS) if ((P.sections[k] || []).length) out.push({ type: "section", key: "sec:" + k, sec: k, name: n });
  for (const f of P.figures) out.push({ type: "figure", key: "fig:" + f.n, fig: f.n, name: `Figure ${f.n}` });
  return out;
}
function tbFigOf(keys) { for (const k of keys || []) { const n = parseInt(k); if (n) return { fig: n, panel: (String(k).replace(/^\d+/, "").match(/[A-Za-z]/) || [""])[0].toUpperCase() }; } return { fig: null, panel: "" }; }
// numbered passages for Claude, each with where it is (section, figure)
function tbPassages(P, sc) {
  const para = p => ({ text: p.text, sec: p.sec, ...tbFigOf(p.keys) });
  const cap = (list, max) => { const out = []; let n = 0; for (const p of list) { if (n + p.text.length > max) break; out.push(p); n += p.text.length; } return out; };
  if (sc.type === "figure") {
    const f = P.figures.find(x => x.n === sc.fig); if (!f) return [];
    return [{ text: String(f.legend || "").slice(0, 3000), sec: "legend", fig: f.n, panel: "" },
      ...cap(P.paras.filter(p => [...p.keys].some(k => parseInt(k) === f.n)).map(para), 18000)];
  }
  if (sc.type === "section") return cap(P.paras.filter(p => p.sec === sc.sec).map(para), 40000);
  if (sc.type === "passage") {
    const probe = askNorm(sc.quote || "").slice(0, 80), i = P.paras.findIndex(p => askNorm(p.text).includes(probe));
    if (i < 0) return sc.text ? [{ text: sc.text, sec: "other", fig: null, panel: "" }] : [];
    return P.paras.slice(Math.max(0, i - 1), i + 2).map(para);
  }
  return cap([{ text: P.abstract || "", sec: "abstract", fig: null, panel: "" }, ...P.paras.filter(p => p.sec !== "methods" && p.sec !== "other").map(para)].filter(p => p.text), 60000);
}
const tbWhereLabel = w => !w ? "" : w.fig ? `Fig. ${w.fig}${w.panel || ""}${w.sec === "legend" ? " legend" : ""}` : (SEC_LABEL[w.sec] || "The text");

/* ---- opening ---- */
// from a paper: scope given, or the figure you're on, or the whole paper
function teachOpen(P, scope, pick) {
  if (!P || P.demo) { toast("Teach it back works on papers in your library, not on the example."); return; }
  if (!scope && !pick) scope = S.view === "figures" && P.figures[S.figIdx] ? { type: "figure", key: "fig:" + P.figures[S.figIdx].n, fig: P.figures[S.figIdx].n, name: `Figure ${P.figures[S.figIdx].n}` } : null;
  TB.from = { view: S.view, figIdx: S.figIdx, paper: P.id }; TB.peek = false;
  TB.cur = scope ? tbDocFor(P, scope) : null; TB.pick = !scope;
  S.view = "teach"; render(); window.scrollTo(0, 0);
}
function tbDocFor(P, sc) {
  const id = tbId(P.id, sc.key);
  return D.teach.get(id) || { id, kind: "teach", paper: P.id, ptitle: P.title, plabel: [shortAuthors(authorsFor(P)), paperYear(P)].filter(Boolean).join(" "),
    scope: { ...sc }, attempts: [], status: "open", rounds: 0, created: Date.now(), updated: Date.now(), isNew: true };
}
function teachOverview() { TB.cur = null; TB.pick = false; TB.from = null; S.view = "teach"; render(); window.scrollTo(0, 0); }
function teachOpenDoc(id) { const d = D.teach.get(id); if (!d) return; TB.cur = d; TB.pick = false; TB.peek = false; if (!TB.from) TB.from = { view: "overview" }; S.view = "teach"; render(); window.scrollTo(0, 0); }
// the paper must be open to read its text (checking, peeking, where to look)
async function tbEnsurePaper(d) {
  if (S.paper && S.paper.id === d.paper) return S.paper;
  const L_ = ixPapers().find(x => x.id === d.paper);
  if (!L_ || !L_.g.file) { toast("The PDF isn't in your Papers folder."); return null; }
  const view = S.view; await handleFile(fileForGroup(L_.g), L_.id);
  if (!S.paper || S.paper.id !== d.paper) return null;
  S.view = view; return S.paper;
}

/* ---- checking ---- */
const tbWords = t => askNorm(t).split(" ").filter(Boolean);
function tbGrams(texts, n = 6) { const s = new Set(); for (const t of texts) { const w = tbWords(t); for (let i = 0; i + n <= w.length; i++) s.add(w.slice(i, i + n).join(" ")); } return s; }
// does a question or hint give the paper away: a run of six words from it, or one of its numbers the reader didn't write?
function tbLeaks(str, paperGrams, mineGrams, paperText, mineText) {
  const w = tbWords(str);
  for (let i = 0; i + 6 <= w.length; i++) { const g = w.slice(i, i + 6).join(" "); if (paperGrams.has(g) && !mineGrams.has(g)) return true; }
  for (const m of String(str).matchAll(/(?<!(?:fig\.?|figure|panel|panels|passage|step)\s*)(\d+(?:[.,]\d+)?\s*%?)/gi)) {
    const n = m[1].replace(/\s/g, ""); if (!/[.,%]/.test(n) && n.length < 2) continue;
    if (paperText.includes(n) && !mineText.includes(n)) return true;
  }
  return false;
}
async function tbCheck(text) {
  const d = TB.cur; if (!d || TB.busy) return;
  text = String(text || "").trim();
  if (text.split(/\s+/).length < 8) { toast("Write a few sentences first: explain it as you'd tell a colleague."); return; }
  const prev = tbLast(d), round = d.status === "explained" ? (d.rounds || 0) + 1 : (prev ? prev.round || 1 : 1);
  const at = { at: Date.now(), round, text, peeks: TB.peeks || 0, gaps: [], strong: [], fixed: [], overall: "" };
  if (!S.sample) { at.self = {}; tbPush(d, at); TB.peeks = 0; render(); return; }
  TB.busy = true; renderTeach();
  try {
    const P = await tbEnsurePaper(d); if (!P) throw { message: "The paper couldn't be opened." };
    const ps = tbPassages(P, d.scope); if (!ps.length) throw { message: "No text was found for this part of the paper." };
    const earlier = prev && prev.round === round ? prev.gaps : [];
    const scopeWords = { paper: "the whole paper", section: `the ${d.scope.name} section`, figure: `${d.scope.name} (what it shows and what it means)`, passage: "one paragraph of the paper", core: "the paper's core question" }[d.scope.type] || d.scope.name;
    const prompt = `You are a tutor using the Feynman technique. A researcher explained ${scopeWords} of a paper in their own words, from memory. Find where their understanding has gaps, and help them close the gaps THEMSELVES. Never supply the explanation, the answer, a fact or number from the paper they didn't write, or a corrected version. You only ask, and point to where to look.
Reply with only JSON:
{"gaps": [{"kind": "missing" | "wrong" | "jargon" | "leap", "skill": "question" | "design" | "result" | "stats" | "logic" | "limits" | "context" | "terms", "q": "a question to the reader", "p": 3, "panel": "B or empty", "hint": "a narrower question that says exactly where to look", "steps": ["2 or 3 smaller questions that lead there one at a time"]}],
 "fixed": [numbers of EARLIER GAPS their new version now addresses],
 "strong": [{"skill": "...", "note": "what they explained well, one short sentence"}],
 "overall": "one honest, encouraging sentence on where the explanation stands, with no facts from the paper"}
Kinds: missing = something essential for understanding this part is left out; wrong = something contradicts the passages; jargon = a technical term used without saying in plain words what it is or does; leap = a step in the reasoning that doesn't follow or is skipped.
Skills: question = the question and why it matters; design = what was done and what it was compared with (controls); result = what was found, direction and size; stats = the numbers that matter (n, statistics); logic = how the result supports the conclusion; limits = what it doesn't show, other explanations; context = how it fits prior work; terms = explaining terms plainly.
Rules:
- At most 6 gaps, the most important first, only ones that matter for understanding ${scopeWords}. Ignore style, spelling and length. If the explanation is accurate and complete enough for its scope, return no gaps.
- For "wrong", ask a question that makes them re-check it against the paper; never say what is right.
- "q", "hint" and "steps" must not contain results, numbers, conclusions or wording from the passages that the reader didn't write. Never quote the passages.
- "p" is the number of the passage that holds what they need.
- "strong": 1 to 4 things explained well and accurately, each with its skill. Be specific.
- Speak to the reader as "you". Plain words.

${earlier.length ? `EARLIER GAPS (in their previous version):\n${earlier.map((g, i) => `${i + 1}. [${g.kind}, ${g.skill}] ${g.q}`).join("\n")}\n\n` : ""}THEIR EXPLANATION:
${text}

PASSAGES
${ps.map((p, i) => `[${i + 1}] ${SEC_LABEL[p.sec] || "Text"}${p.fig ? ` · Fig. ${p.fig}${p.panel}` : ""}\n${p.text}`).join("\n\n")}`;
    TB.ctl = new AbortController();
    const r = await S.sample.json(prompt, { maxTokens: 3500, effort: "medium", signal: TB.ctl.signal, cache: false });
    const paperText = ps.map(p => p.text).join("\n"), pg = tbGrams(ps.map(p => p.text)), mg = tbGrams([text]);
    const leak = s => tbLeaks(s, pg, mg, paperText, text);
    const GENERIC = { missing: "Something that matters for this part is missing from your explanation. What is it?", wrong: "Something here doesn't match the paper. Which part of your explanation would you check first?", jargon: "Is there a term here you used without saying what it means?", leap: "Is there a step in your reasoning you skipped?" };
    at.gaps = (r.gaps || []).filter(g => g && g.q).slice(0, 6).map((g, i) => {
      const kind = TB_KINDS[g.kind] ? g.kind : "missing", skill = TB_SKILLS[g.skill] ? g.skill : "result", p = ps[(+g.p || 0) - 1];
      return { n: i + 1, kind, skill, q: leak(g.q) ? GENERIC[kind] : String(g.q), hint: g.hint && !leak(g.hint) ? String(g.hint) : "",
        steps: (g.steps || []).map(String).filter(s => s && !leak(s)).slice(0, 3),
        where: p ? { fig: p.fig || null, panel: String(g.panel || p.panel || "").slice(0, 1).toUpperCase(), sec: p.sec, quote: (askSentences(p.text)[0] || p.text).slice(0, 160) } : null,
        src: p ? p.text.slice(0, 1800) : "", lvl: 0 };
    });
    at.strong = (r.strong || []).filter(s => s && s.note && TB_SKILLS[s.skill]).slice(0, 4).map(s => ({ skill: s.skill, note: String(s.note) }));
    at.fixed = (r.fixed || []).map(Number).filter(n => earlier[n - 1]);
    at.overall = leak(r.overall || "") ? "" : String(r.overall || "");
    tbPush(d, at);
    TB.peeks = 0; tbDraft(d.id, "");
  } catch (e) {
    if (!(e && e.code === "cancelled")) { PW.log.error("teach check", e); toast("Couldn't check it: " + (e && e.message ? e.message : errCopy(e))); }
  } finally { TB.busy = false; if (S.view === "teach") renderTeach(); }
}
function tbPush(d, at) {
  delete d.isNew; d.attempts.push(at);
  const done = at.self ? false : !at.gaps.length;
  if (done) tbExplained(d); else d.status = "open";
  tbSave(d);
}
function tbExplained(d) { d.status = "explained"; d.rounds = (d.rounds || 0) + 1; d.explainedAt = Date.now(); d.due = Date.now() + tbInterval(d.rounds); }
function tbDraft(id, v) { try { if (v == null) return localStorage.getItem("pw:tbdraft:" + id) || ""; if (v) localStorage.setItem("pw:tbdraft:" + id, v); else localStorage.removeItem("pw:tbdraft:" + id); } catch {} return ""; }

/* ---- where to look ---- */
async function teachGo(gi) {
  const d = TB.cur, g = tbLast(d)?.gaps[gi]; if (!g || !g.where) return;
  TB.y = window.scrollY;
  const P = await tbEnsurePaper(d); if (!P) return;
  if (g.where.fig) {
    const k = P.figures.findIndex(f => f.n === +g.where.fig); if (k < 0) { toast(`Figure ${g.where.fig} wasn't found.`); return; }
    S.view = "figures"; S.figIdx = k; S.pinned = g.where.panel ? { fig: +g.where.fig, panel: g.where.panel } : null; S.backTo = "teach"; render(); window.scrollTo(0, 0);
  } else {
    // reading mode, at the passage's first sentence (the Methods are shown if it's there)
    S.backTo = "teach"; S.view = TB.from && PAPER_VIEWS.includes(TB.from.view) ? TB.from.view : "background"; render();
    if (typeof rmClose === "function" && RM.el && !RM.el.hidden) { RM.onClose = null; rmClose(); }
    await rmOpen(); RM.onClose = () => { if (S.backTo === "teach") teachBack(); };
    const q = g.where.quote || "";
    if (q && !ixFindQuote(q) && !RM.showMethods && RM.flow.querySelector('[data-rm="methods"]')) {
      RM.showMethods = true; rmRender(null); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); ixFindQuote(q);
    }
  }
}
function teachBack() { S.backTo = null; S.view = "teach"; render(); requestAnimationFrame(() => window.scrollTo(0, TB.y || 0)); }
// the back link on the teach screen
function tbLeave() {
  const f = TB.from;
  if (f && f.view === "overview" && TB.cur) { teachOverview(); return; }
  if (f && f.paper && S.paper && S.paper.id === f.paper && PAPER_VIEWS.includes(f.view)) { S.view = f.view; S.figIdx = f.figIdx || 0; TB.from = null; render(); window.scrollTo(0, 0); return; }
  TB.from = null; $("#brandBtn").click();
}

/* ---- the core question step (Goal & question) counts too ---- */
function teachRecordCore(P, text, v) {
  if (!P || P.demo || !v || !v.verdict) return;
  const d = tbDocFor(P, { type: "core", key: "core", name: "The core question" });
  const at = { at: Date.now(), round: (d.rounds || 0) + 1, text, peeks: 0, gaps: [], strong: [], fixed: [], overall: v.feedback || "", core: true };
  if (v.verdict === "match") at.strong = [{ skill: "question", note: "You named the core question." }];
  else at.gaps = [{ n: 1, kind: v.verdict === "miss" ? "wrong" : "missing", skill: "question", q: "Your version of the core question is " + (v.verdict === "miss" ? "off." : "incomplete."), hint: "", steps: [], where: null, src: "", lvl: 0 }];
  delete d.isNew; d.attempts.push(at);
  if (v.verdict === "match") tbExplained(d); tbSave(d);
}

/* ---- your understanding: what you tend to miss, where you're strong ---- */
function tbStats() {
  const sk = Object.fromEntries(Object.keys(TB_SKILLS).map(k => [k, { miss: 0, good: 0, ex: [] }]));
  const kinds = Object.fromEntries(Object.keys(TB_KINDS).map(k => [k, 0]));
  const firsts = []; let fixedNoHelp = 0, fixedHelp = 0, peeks = 0;
  for (const d of D.teach.values()) {
    const byRound = new Map();
    d.attempts.forEach((a, i) => { if (!byRound.has(a.round)) byRound.set(a.round, i); });
    for (const i of byRound.values()) {
      const a = d.attempts[i]; if (a.err) continue;
      firsts.push({ at: a.at, n: a.self ? Object.values(a.self).filter(v => v === "miss").length : a.gaps.length });
      peeks += a.peeks || 0;
      for (const g of a.gaps) { sk[g.skill] && (sk[g.skill].miss++, sk[g.skill].ex.push({ q: g.q, id: d.id, at: a.at, name: d.scope.name, paper: d.plabel })); kinds[g.kind] = (kinds[g.kind] || 0) + 1; }
      for (const s of a.strong) sk[s.skill] && sk[s.skill].good++;
      for (const [k, v] of Object.entries(a.self || {})) if (sk[k]) v === "ok" ? sk[k].good++ : sk[k].miss++;
    }
    // how gaps got closed: on your own, or with hints
    d.attempts.forEach((a, i) => { const nx = d.attempts[i + 1]; if (!nx || nx.round !== a.round) return; for (const n of nx.fixed || []) { const g = a.gaps[n - 1]; if (g) g.lvl ? fixedHelp++ : fixedNoHelp++; } });
  }
  firsts.sort((a, b) => a.at - b.at);
  return { sk, kinds, firsts, fixedNoHelp, fixedHelp, peeks };
}
function tbStatsHTML() {
  const st = tbStats(), n = st.firsts.length;
  if (!n) return `<div class="card"><h3>Nothing here yet</h3><p class="note">Teach back a figure, a section or a whole paper (from a paper's More menu, the figure view, or reading mode). Each gap and strength is noted here, so over time you see what you tend to miss and where you're strong.</p></div>`;
  const rows = Object.entries(st.sk).map(([k, v]) => ({ k, ...v, t: v.miss + v.good })).filter(r => r.t);
  const verdict = r => r.t < 3 ? ["Too early to say", "st-skimmed"] : r.good / r.t >= .7 ? ["A strength", "j-yes"] : r.good / r.t >= .4 ? ["Mixed", "j-part"] : ["Often missed", "j-no"];
  const work = rows.filter(r => r.miss > r.good).sort((a, b) => b.miss - a.miss), good = rows.filter(r => r.miss <= r.good).sort((a, b) => b.good - a.good);
  const row = r => `<li class="tb-sk"><div class="tb-skh"><b>${esc(TB_SKILLS[r.k][0])}</b>${r.t >= 3 ? `<span class="pill ${verdict(r)[1]}">${verdict(r)[0]}</span>` : ""}</div>
    <div class="tb-skbar" aria-label="${r.good} times strong, ${r.miss} times a gap"><i class="g" style="flex:${r.good}"></i><i class="m" style="flex:${r.miss}"></i></div>
    <div class="note">${r.good} time${r.good === 1 ? "" : "s"} strong · ${r.miss} gap${r.miss === 1 ? "" : "s"}</div>
    ${r.ex.length ? `<details class="tb-ex"><summary>What you missed</summary><ul>${r.ex.sort((a, b) => b.at - a.at).slice(0, 4).map(e => `<li><button type="button" class="linkbtn" data-tbopen="${esc(e.id)}">${esc(e.paper)} · ${esc(e.name)}</button><div>${esc(e.q)}</div></li>`).join("")}</ul></details>` : ""}</li>`;
  // trend: gaps on the first try, recent explanations against earlier ones
  let trend = "";
  if (n >= 6) {
    const h = Math.min(10, Math.floor(n / 2)), avg = a => a.reduce((s, x) => s + x.n, 0) / a.length;
    const a = avg(st.firsts.slice(0, n - h)), b = avg(st.firsts.slice(n - h));
    trend = `<p class="tb-trend">${b < a - .3 ? "Getting better: " : b > a + .3 ? "More gaps lately: " : "Steady: "}<b>${b.toFixed(1)}</b> gaps on a first try in your last ${h}, against <b>${a.toFixed(1)}</b> before.</p>`;
  }
  const fx = st.fixedNoHelp + st.fixedHelp;
  const total = Object.values(st.kinds).reduce((s, x) => s + x, 0);
  return `<section class="tb-stats">
    <p class="note">${n} explanation${n === 1 ? "" : "s"} · ${total} gap${total === 1 ? "" : "s"} found on first tries${fx ? ` · ${Math.round(st.fixedNoHelp / fx * 100)}% of the gaps you closed, you closed without a hint` : ""}${st.peeks ? ` · peeked ${st.peeks} time${st.peeks === 1 ? "" : "s"}` : ""}</p>
    ${trend}
    ${total ? `<div class="tags tb-kinds">${Object.entries(st.kinds).filter(([, c]) => c).sort((a, b) => b[1] - a[1]).map(([k, c]) => `<span class="pill ${TB_KINDS[k][1]}">${TB_KINDS[k][0]} · ${c}</span>`).join("")}</div>` : ""}
    ${work.length ? `<h3 class="ask-h">To work on</h3><ul class="tb-sks">${work.map(row).join("")}</ul>` : ""}
    ${good.length ? `<h3 class="ask-h">Where you're good</h3><ul class="tb-sks">${good.map(row).join("")}</ul>` : ""}
  </section>`;
}

/* ---- the screen ---- */
function tbGapHTML(g, i, live) {
  const k = TB_KINDS[g.kind] || TB_KINDS.missing, rungs = [g.hint ? 1 : 0, g.steps.length ? 2 : 0, g.src ? 3 : 0].filter(Boolean);
  const next = rungs.find(r => r > g.lvl);
  return `<article class="tb-gap" id="tbgap-${i}">
    <div class="tb-gh"><span class="pill ${k[1]}">${k[0]}</span><span class="note">${esc(TB_SKILLS[g.skill][0])}</span></div>
    <p class="tb-q">${esc(g.q)}</p>
    ${g.lvl >= 1 && g.hint ? `<p class="tb-hint"><b>Hint</b> ${esc(g.hint)}</p>` : ""}
    ${g.lvl >= 1 && g.where ? `<button type="button" class="btn quiet tb-where" data-tbgo="${i}">Where to look: ${esc(tbWhereLabel(g.where))}</button>` : ""}
    ${g.lvl >= 2 && g.steps.length ? `<ol class="tb-steps">${g.steps.map(s => `<li>${esc(s)}</li>`).join("")}</ol>` : ""}
    ${g.lvl >= 3 && g.src ? `<blockquote class="tb-src">${esc(g.src)}</blockquote><p class="note">These are the authors' words. Now put it in yours, in your explanation above.</p>` : ""}
    ${live && next ? `<button type="button" class="linkbtn tb-stuck" data-tbstuck="${i}" data-to="${next}">${g.lvl === 0 ? "I'm stuck" : TB_STUCK[next - 1]}</button>` : ""}
  </article>`;
}
function tbSelfHTML(d, a) {
  const keys = d.scope.type === "passage" ? ["result", "logic", "terms"] : d.scope.type === "figure" ? ["question", "design", "result", "stats", "logic", "terms"] : ["question", "design", "result", "logic", "limits", "terms"];
  const all = keys.every(k => a.self[k]);
  return `<div class="card tb-self"><h3>Compare with the paper</h3><p class="note">Without an API key there's no check by Claude: read the part of the paper below, then mark honestly what your explanation covered. It feeds "Your understanding" all the same.</p>
    <ul class="tb-checks">${keys.map(k => `<li><span>${esc(TB_SKILLS[k][1])}</span><span class="seg"><button type="button" data-tbself="${k}" data-v="ok" aria-pressed="${a.self[k] === "ok"}">Covered</button><button type="button" data-tbself="${k}" data-v="miss" aria-pressed="${a.self[k] === "miss"}">Missed</button></span></li>`).join("")}</ul>
    ${all ? `<button type="button" class="btn primary" data-tbselfdone="1">${keys.every(k => a.self[k] === "ok") ? "Done: mark as explained" : "Save, and try again later"}</button>` : ""}
    ${ADD_KEY_BTN}</div>`;
}
function tbPeekHTML(d) {
  const P = S.paper && S.paper.id === d.paper ? S.paper : null;
  if (!P) return `<p class="note">Open the paper to peek.</p>`;
  const ps = tbPassages(P, d.scope);
  return ps.map(p => `<p><span class="note">${esc(tbWhereLabel(p))}</span><br>${esc(p.text)}</p>`).join("") || `<p class="note">No text found.</p>`;
}
function renderTeach() {
  $("#pTitle").textContent = "Teach it back"; $("#pSub").textContent = "";
  const d = TB.cur, back = TB.from && TB.from.view === "overview" && d ? "Your understanding" : TB.from && TB.from.paper && S.paper && S.paper.id === TB.from.paper ? "Back to the paper" : "Library";
  let body;
  if (TB.pick && S.paper) {
    const P = S.paper;
    body = `<div class="eyebrow" style="margin-top:12px">Teach it back</div><h2>What do you want to explain?</h2><p class="note">${esc(P.title)}</p>
      <p class="tb-intro">Pick a part, then explain it from memory in plain words, as if to a smart colleague from another field. You don't need the whole paper: a figure or a section is often enough.</p>
      <div class="tags tb-scopes">${tbScopes(P).map(sc => { const ex = D.teach.get(tbId(P.id, sc.key)); return `<button type="button" class="chip" data-tbscope="${esc(sc.key)}">${esc(sc.name)}${ex ? ex.status === "explained" ? " ✓" : " ·" : ""}</button>`; }).join("")}</div>`;
  } else if (d) {
    const a = tbLast(d), live = d.status !== "explained";
    const again = d.status === "explained", due = again && d.due && d.due <= Date.now();
    const writing = !again || TB.again;
    const draft = tbDraft(d.id) || (a && !again ? a.text : "");
    const prevGaps = a && !again && a.gaps.length ? a.gaps : [];
    const fixedNow = a && d.attempts.length > 1 ? (a.fixed || []).map(n => d.attempts[d.attempts.length - 2].gaps[n - 1]).filter(Boolean) : [];
    body = `<div class="eyebrow" style="margin-top:12px">Teach it back${d.plabel ? " · " + esc(d.plabel) : ""}</div><h2>${esc(d.scope.name)}</h2><p class="note">${esc(d.ptitle || "")}</p>
      ${again && !TB.again ? `<div class="card tb-done"><h3>Explained ✓</h3><p class="note">${d.rounds > 1 ? `Explained ${d.rounds} times. ` : ""}${due ? "It's time to explain it again from memory." : `It comes back to explain again from memory on ${fmtDate(d.due)}.`}</p><button type="button" class="btn ${due ? "primary" : ""}" data-tbagain="1">Explain it again from memory</button></div>` : ""}
      ${writing ? `<form id="tbForm" class="tb-form">
        <label for="tbIn" class="eyebrow">${a && !again ? "Your explanation: revise it" : "Your explanation"}</label>
        ${!a || (again && TB.again) ? `<p class="tb-intro">From memory, in plain words. Say what question it answers, what was done, what was found, and why it matters. If a term needs explaining, explain it.</p>` : ""}
        <textarea id="tbIn" rows="9" placeholder="Explain it as you'd tell a colleague from another field…">${esc(again && TB.again ? tbDraft(d.id) : draft)}</textarea>
        <div class="tb-acts"><button class="btn primary" type="submit" ${TB.busy ? "disabled" : ""}>${TB.busy ? "Checking…" : S.sample ? (a && !again ? "Check again" : "Check my explanation") : "Compare with the paper"}</button>
          <button type="button" class="btn quiet" data-tbpeek="1" aria-expanded="${TB.peek}">${TB.peek ? "Hide the paper" : "Peek at the paper"}</button>${TB.busy ? `<button type="button" class="btn quiet" data-tbstop="1">Stop</button>` : ""}</div>
        ${TB.peek ? `<div class="tb-peek">${tbPeekHTML(d)}</div>` : ""}
      </form>` : ""}
      ${a && a.self && !again ? tbSelfHTML(d, a) + `<details class="tb-peek" open><summary>The paper</summary>${tbPeekHTML(d)}</details>` : ""}
      ${a && !a.self && !(again && TB.again) ? `<section class="tb-res">
        ${a.overall ? `<p class="tb-overall">${esc(a.overall)}</p>` : ""}
        ${fixedNow.length ? `<div class="tb-fixed"><b>Closed since your last version</b><ul>${fixedNow.map(g => `<li>${esc(g.q)}</li>`).join("")}</ul></div>` : ""}
        ${prevGaps.length ? `<h3 class="ask-h">Gaps to close <span class="note">${prevGaps.length}</span></h3><p class="note">Work them out yourself, then revise your explanation above and check again. Stuck? Take one step of help at a time.</p>${prevGaps.map((g, i) => tbGapHTML(g, i, live)).join("")}` : ""}
        ${a.strong.length ? `<h3 class="ask-h">What you explained well</h3><ul class="tb-strong">${a.strong.map(s => `<li><span class="note">${esc(TB_SKILLS[s.skill][0])}</span> ${esc(s.note)}</li>`).join("")}</ul>` : ""}
      </section>` : ""}
      ${d.attempts.length > 1 || (again && a) ? `<details class="tb-hist"><summary>Your earlier versions · ${d.attempts.length}</summary>${d.attempts.slice().reverse().map(x => `<div class="tb-v"><span class="note">${fmtDate(x.at)} · ${x.self ? "self-check" : x.gaps.length ? `${x.gaps.length} gap${x.gaps.length === 1 ? "" : "s"}` : "no gaps"}${x.peeks ? ` · peeked` : ""}</span><p>${esc(x.text)}</p></div>`).join("")}</details>` : ""}
      ${!d.isNew ? `<p><button type="button" class="linkbtn danger" data-tbdel="${esc(d.id)}">Delete this explanation</button></p>` : ""}`;
  } else {
    const due = tbDue(), list = tbList();
    body = `<div class="eyebrow" style="margin-top:12px">Teach it back</div><h2>Your understanding</h2>
      ${due.length ? `<div class="card"><h3>Explain again from memory · ${due.length}</h3><ul class="tb-list">${due.map(tbRow).join("")}</ul></div>` : ""}
      ${tbStatsHTML()}
      ${list.length ? `<h3 class="ask-h">Your explanations</h3><ul class="tb-list">${list.map(tbRow).join("")}</ul>` : ""}`;
  }
  $("#main").innerHTML = `<section class="view tb-view" style="max-width:860px"><button class="backlink" type="button" data-tbleave="1">${esc(back)}</button>${body}</section>`;
}
const tbRow = d => { const a = tbLast(d); return `<li><button type="button" class="ask-past" data-tbopen="${esc(d.id)}"><span>${d.plabel ? `<b>${esc(d.plabel)}</b> · ` : ""}${esc(d.scope.name)}<span class="note"> ${esc(d.ptitle || "")}</span></span><span class="note">${d.status === "explained" ? "Explained ✓" : a ? `${a.self ? "self-check" : a.gaps.length + " gap" + (a.gaps.length === 1 ? "" : "s") + " open"}` : ""} · ${fmtDate(d.updated)}</span></button></li>`; };

document.addEventListener("submit", e => { if (e.target.id !== "tbForm") return; e.preventDefault(); tbCheck($("#tbIn").value); });
document.addEventListener("input", e => { if (e.target.id === "tbIn" && TB.cur) tbDraft(TB.cur.id, e.target.value); });
document.addEventListener("click", e => {
  if (S.view !== "teach") return;
  const t = e.target.closest && e.target.closest("[data-tbscope], [data-tbopen], [data-tbgo], [data-tbstuck], [data-tbpeek], [data-tbstop], [data-tbagain], [data-tbdel], [data-tbleave], [data-tbself], [data-tbselfdone]"); if (!t) return;
  const d = TB.cur;
  if (t.dataset.tbleave) tbLeave();
  else if (t.dataset.tbscope && S.paper) { const sc = tbScopes(S.paper).find(x => x.key === t.dataset.tbscope); if (sc) { TB.cur = tbDocFor(S.paper, sc); TB.pick = false; TB.again = false; renderTeach(); window.scrollTo(0, 0); } }
  else if (t.dataset.tbopen) { if (!TB.from) TB.from = { view: "overview" }; else if (!TB.cur) TB.from = { view: "overview" }; TB.again = false; teachOpenDoc(t.dataset.tbopen); }
  else if (t.dataset.tbgo) teachGo(+t.dataset.tbgo);
  else if (t.dataset.tbstuck && d) { const g = tbLast(d).gaps[+t.dataset.tbstuck]; if (g) { g.lvl = Math.max(g.lvl, +t.dataset.to); tbSave(d); renderTeach(); $("#tbgap-" + t.dataset.tbstuck)?.scrollIntoView({ block: "nearest" }); } }
  else if (t.dataset.tbpeek && d) { TB.peek = !TB.peek; if (TB.peek) { TB.peeks = (TB.peeks || 0) + 1; tbEnsurePaper(d).then(() => S.view === "teach" && renderTeach()); } const v = $("#tbIn")?.value; renderTeach(); if (v != null && $("#tbIn")) $("#tbIn").value = v; }
  else if (t.dataset.tbstop) TB.ctl?.abort();
  else if (t.dataset.tbagain) { TB.again = true; TB.peek = false; tbDraft(d.id, ""); renderTeach(); $("#tbIn")?.focus(); }
  else if (t.dataset.tbself && d) { const a = tbLast(d); a.self[t.dataset.tbself] = t.dataset.v; tbSave(d); renderTeach(); }
  else if (t.dataset.tbselfdone && d) { const a = tbLast(d); if (Object.values(a.self).every(v => v === "ok")) tbExplained(d); tbSave(d); TB.again = false; tbDraft(d.id, ""); renderTeach(); window.scrollTo(0, 0); }
  else if (t.dataset.tbdel) {
    const id = t.dataset.tbdel, old = D.teach.get(id); D.teach.delete(id); TB.cur = null; renderTeach();
    toastUndo("Explanation deleted.", () => { if (old) { D.teach.set(id, old); TB.cur = old; renderTeach(); } }, () => { if (D.col) enqueue(id, () => D.col.doc(id).delete()); else { try { localStorage.removeItem("pw:" + id); } catch {} } });
  }
});

/* ---- entry points on the paper: the figure view, reading mode ---- */
document.addEventListener("click", e => {
  const b = e.target.closest && e.target.closest("[data-tbfig]"); if (!b || !S.paper) return;
  const f = S.paper.figures[S.figIdx]; if (f) teachOpen(S.paper, { type: "figure", key: "fig:" + f.n, fig: f.n, name: `Figure ${f.n}` });
});
const TB_SECNAME = n => { n = String(n || "").toLowerCase(); return /intro|background/.test(n) ? "intro" : /result/.test(n) ? "results" : /discuss|conclu/.test(n) ? "discussion" : /method|material/.test(n) ? "methods" : null; };
function rmTeach(kind) {
  const P = S.paper; if (!P || P.demo) { toast("Teach it back works on papers in your library, not on the example."); return; }
  let scope = null;
  if (kind === "para" && RM.sel) {
    const t = RM.sel.paragraph || RM.sel.raw || "", w = t.split(/\s+/);
    scope = { type: "passage", key: "p:" + tbHash(t.slice(0, 200)), name: `The paragraph “${w.slice(0, 7).join(" ")}…”`, quote: t.slice(0, 160), text: t.slice(0, 3000) };
  } else if (kind === "sec") {
    let cur = null; (RM.toc || []).forEach(x => { if (!x.sub && x.page <= RM.page) cur = x; });
    const k = cur && TB_SECNAME(cur.name), sc = k && tbScopes(P).find(x => x.key === "sec:" + k);
    if (sc) scope = sc;
  }
  RM.onClose = null; rmClose();
  teachOpen(P, scope, !scope);
}

// the header button on a paper: pick what to explain (whole paper, a section or a figure)
$("#teachBtn").onclick = () => { if (S.paper && !S.paper.demo) teachOpen(S.paper, null, true); };
