"use strict";
/* ---------- feed: scroll through what your papers found, one card per screen ----------
   Each paper becomes a handful of cards: key findings, concepts, the authors' own theories and opinions, how they
   did it, open questions, figure panels, a "guess first" card and recall questions, plus the sentences you
   highlighted. Across papers there are two more kinds: the people who keep turning up in your library, and, per
   topic, where its papers agree, disagree and are heading. Cards are made once per paper (one Claude call; figure
   and people cards need no Claude) and saved in the database (collection "pwfeed", so they are in the backup), so
   the feed works offline afterwards.

   What makes a feed easy to keep scrolling is used here for learning, and only as far as it stays honest:
   - one swipe per card and no end to hit: the next round is added before you reach the last card;
   - a mix you can't predict: kinds and papers alternate, with the rarer cards (people, the field, your own
     highlights) in between;
   - every card opens on a small question (its "hook") that its own text answers, never a tease;
   - you take part: guess before you see a result, and recall something from a few cards or days ago;
   - it learns from you: each card is scored by how much of it you read and what you did with it, and the feed
     leans towards the kinds of card and the styles (the same content as a question, a takeaway, a tap-to-see, the
     paper's own words or its key number) that score well for you (kept on this device only; the bars button
     shows what it has learned);
   - and unlike a social feed it has resting points: after each round a short summary of what you saw and which
     papers held you longest.
   Every card names its paper and opens it at the sentence it came from; closing the reader or figure viewer comes
   back to the feed. */

const FEED_COL = "pwfeed", FEED_VER = 2, FEED_ROUND = 16, FEED_MAX = 260;
const FEED = { el: null, list: null, docs: new Map(), groups: new Map(), cur: [], pool: [], session: [], i: -1, t0: 0, imgs: new Map(), pdfs: new Map(),
  chain: Promise.resolve(), from: "", queue: [], busy: false, status: "", stop: false, open: false, topic: "", round: 0, more: false };
// problems that stop preparing more cards for now (the paper stays in the queue)
const FEED_STOP = { bad_key: "Claude key not accepted: check it in Settings", offline: "Offline: new cards when you're back online", rate_limited: "Claude is busy: more cards later", overloaded: "Claude is busy: more cards later" };
const FEED_KINDS = { gist: "In one sentence", background: "Before this paper", figure: "Figure", finding: "Finding", concept: "Concept", theory: "The authors' view", method: "How they did it", question: "Open question",
  guess: "Guess first", quiz: "Do you remember?", highlight: "Your highlight", people: "A name that keeps coming up", trend: "Where the field is moving" };
const FEED_STANCE = { proposes: "They propose", challenges: "They challenge", extends: "They build on" };
const FEED_TREND = { consensus: "Where papers agree", debate: "Where papers disagree", shift: "What is changing", gap: "What nobody has shown yet", approach: "How it is studied" };
const feedNorm = s => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const feedDay = (t = Date.now()) => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };

/* ---- preferences learned on this phone (types you linger on, papers you wave away, cards already seen) ---- */
function feedPrefs() {
  { const p = store.get("pwfeed:prefs"); if (p) return p; }
  return { w: { figure: 1, finding: 1, question: 1, quiz: 1, highlight: 1 }, paper: {}, seen: {} };
}
function feedSavePrefs(p) {
  const cut = Date.now() - 60 * 864e5;                       // forget cards seen more than two months ago
  for (const [k, t] of Object.entries(p.seen)) if (t < cut) delete p.seen[k];
  lsSet("pwfeed:prefs", JSON.stringify(p));
}

// one more card seen today; days in a row
function feedCount(P) {
  const today = feedDay(), d = P.day || { d: "", n: 0, streak: 0 };
  if (d.d !== today) { d.streak = d.d === feedDay(Date.now() - 864e5) ? (d.streak || 0) + 1 : 1; d.d = today; d.n = 0; }
  d.n++; P.day = d;
}

/* ---- what holds your attention: measured per card, kept on this device ("pwfeed:stats") ----
   Every card you pass gets a score from 0 to 1: how much of it you read (time on the card against the time its
   words take), and whether you opened the paper, saved it, asked for more, answered or waved it away. The scores
   are added up per kind of card, per style and per kind-and-style pair. The feed then leans towards what scores
   well for you, while still trying the alternatives now and then (Thompson sampling), so it keeps learning and a
   few early swipes don't fix it for good. */
const FEED_STYLES = { qa: "Question, then answer", claim: "The takeaway as headline", reveal: "Tap to see the answer", quote: "The paper's own words", number: "The key number, big" };
function feedStats() { const s = store.get("pwfeed:stats"); return s && s.v === 1 ? s : { v: 1, since: Date.now(), arms: {}, n: 0, opens: 0, saves: 0, days: {} }; }
function feedSaveStats(s) {
  const keep = Object.keys(s.days).sort().slice(-45); s.days = Object.fromEntries(keep.map(k => [k, s.days[k]]));
  lsSet("pwfeed:stats", JSON.stringify(s));
}
const feedWords = c => [c.hook, c.claim, c.term, c.text, c.q, c.a, c.kind === "guess" ? (c.options || []).join(" ") : ""].filter(Boolean).join(" ").split(/\s+/).filter(Boolean).length;
// the score of one pass over a card
function feedReward(c, dt) {
  const ev = c.ev || {};
  if (ev.less || dt < 1) return 0;
  const need = 1.2 + feedWords(c) / 3.8 + (c.kind === "figure" ? 3 : 0), ratio = dt / need;
  // a card that hides its answer and wasn't opened was passed over, however long it sat there
  if ((c.style === "reveal" || c.kind === "quiz" || c.kind === "guess") && !ev.tap) return Math.min(.15, ratio * .15);
  let r = Math.min(1, ratio) * .5 + (ratio > 1.5 && dt < 90 ? .1 : 0);
  if (ev.open) r += .3; if (ev.save) r += .35; if (ev.more) r += .25;
  if (ev.tap && c.style !== "reveal") r += .15;
  return Math.max(0, Math.min(1, r));
}
function feedRecord(c, dt) {
  const s = feedStats(), r = feedReward(c, dt), ev = c.ev || {};
  const add = k => { const a = s.arms[k] || (s.arms[k] = [0, 0]); a[0] += r; a[1] += 1; };
  add("k:" + c.kind);
  if (c.style) { add("s:" + c.style); add("ks:" + c.kind + "|" + c.style); }
  s.n++; if (ev.open) s.opens++; if (ev.save) s.saves++;
  const d = s.days[feedDay()] || (s.days[feedDay()] = [0, 0]); d[0] += r; d[1] += 1;
  feedSaveStats(s);
  return r;
}
// a draw from what is known about an arm: its average so far, blurred the less it has been tried
function feedDraw(s, key, back) {
  const a = s.arms[key] || [0, 0], b = back ? s.arms[back] || [0, 0] : [0, 0];
  const sum = 1 + a[0] + .25 * b[0], n = 2 + a[1] + .25 * b[1], mean = sum / n;
  const g = Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
  return mean + g * Math.sqrt(mean * (1 - mean) / (n + 1));
}
const feedMean = (s, key) => { const a = s.arms[key] || [0, 0]; return (1 + a[0]) / (2 + a[1]); };
// the styles a card can be shown in, from what it has
function feedStylesFor(c) {
  if (!["finding", "background", "theory", "method", "question", "concept"].includes(c.kind) || !c.hook) return [];
  const out = ["qa", "reveal"];
  if (c.claim) out.push("claim");
  if (c.quote && c.kind !== "concept") out.push("quote");
  if (c.num && c.kind === "finding") out.push("number");
  return out;
}
function feedStyle(c, s) {
  const opts = feedStylesFor(c); if (!opts.length) return "";
  if (Math.random() < .1) return opts[Math.floor(Math.random() * opts.length)];   // one card in ten: any style, so tastes that change are noticed
  return opts.map(o => [o, feedDraw(s, "ks:" + c.kind + "|" + o, "s:" + o)]).sort((a, b) => b[1] - a[1])[0][0];
}

/* ---- papers that can go into the feed ---- */
function feedPapers() {
  const out = [], sur = n => String(n).trim().split(/\s+/).pop();
  for (const g of buildGroups()) {
    if (!g.file) continue;
    const r = recOf(g.id) || {};
    const au = ((g.authors && g.authors.length ? g.authors : r.authors) || []).map(a => typeof libCleanName === "function" ? libCleanName(a) : String(a).trim()).filter(Boolean);
    const first = au.length ? sur(au[0]) : "";
    const yr = g.year || r.year || "";
    const label = first ? `${first}${au.length > 2 ? " et al." : au.length === 2 ? " & " + sur(au[1]) : ""}${yr ? " " + yr : ""}` : (g.title || guessFromName(g.name).label).slice(0, 60);
    out.push({ g, id: g.id, title: g.title || guessFromName(g.name).label, label, rec: r, mtime: g.mtime, authors: au, year: +yr || 0, tags: r.tags || [],
      journal: typeof journalOf === "function" ? journalOf(g) : "" });
  }
  return out;
}
// the feed can be narrowed to one topic or to your favourites
function feedScope(papers) {
  const t = FEED.topic;
  if (!t) return papers;
  if (t === "~fav") return papers.filter(p => typeof isFav === "function" && isFav(p.id));
  return papers.filter(p => p.tags.some(x => x.toLowerCase() === t.toLowerCase()));
}

/* ---- making a paper's cards ---- */
// a caption that is too long ends at a sentence where it can: "… preference. (A) ChR2 was" -> "… preference."
function feedCut(x) {
  if (x.length <= 220) return x;
  const s = x.slice(0, 220), at = Math.max(s.lastIndexOf(". "), s.lastIndexOf("; "));
  return at > 40 ? s.slice(0, at + 1).replace(/;$/, ".") : s.slice(0, 215).replace(/\s+\S*$/, "") + "…";
}
async function feedPrepare(pp) {
  const file = fileForGroup(pp.g); if (!file) return null;
  const raw = await pwPaperText(file);
  if (typeof pwIndexPaper === "function") { await ixLoad(); if (!IX.map.has(pp.id)) await pwIndexPaper(pp.id, raw); }
  const figs = (raw.figures || []).map(f => {
    const t = (typeof splitLegend === "function" ? splitLegend(f.legend || "").title : "") || (f.legend || "").replace(/^\s*(?:Figure|Fig\.?)\s*\d+\s*[.:|—–]?\s*/i, "").split(/(?<=\.)\s/)[0];
    return { n: f.n, title: feedCut(t.replace(/[\s,;:]+$/, "")), page: f.page, autoBox: f.autoBox || null, letters: f.letters || [] };
  });
  const doc = { v: FEED_VER, textVer: PW_TEXT_VER, updated: Date.now(), title: raw.title || pp.title, figs, cards: [], claude: false };
  // the paper's text was re-read with a newer reader (e.g. tighter figure boxes): keep Claude's cards, refresh the figures
  const old = FEED.docs.get(pp.id);
  if (old && old.v === FEED_VER && old.claude && old.textVer !== PW_TEXT_VER) { doc.cards = old.cards; doc.claude = true; }
  else if (S.sample && PW.online()) {
    try { doc.cards = await feedAsk(raw, figs); doc.claude = true; }
    catch (e) {
      if (e && FEED_STOP[e.code]) throw e;
      console.warn("feed cards failed", e && (e.code || e.message));
      if (old && old.claude) { doc.cards = old.cards; doc.v = old.v; doc.claude = true; }   // keep the cards it had; try again another time
    }
  } else if (old && old.claude) { doc.cards = old.cards; doc.v = old.v; doc.claude = true; }
  await PW.be.put(FEED_COL, pp.id, doc);
  FEED.docs.set(pp.id, doc);
  return doc;
}
function feedPrompt(raw, figs) {
  const sec = raw.sections || {};
  const take = (arr, n) => (arr || []).join("\n").slice(0, n);
  // a paper with the usual sections: mostly Results and Discussion. A review, or a paper whose sections weren't
  // recognised (all of its text is then under one heading): its start, middle and end instead
  const all = Object.values(sec).map(a => (a || []).join("\n")).join("\n");
  const body = (sec.results || []).join(" ").length > 1500
    ? `Introduction (start): ${take(sec.intro, 2500)}\nResults: ${take(sec.results, 6500)}\nDiscussion: ${take(sec.discussion, 4500)}\nMethods (start): ${take(sec.methods, 1200)}`
    : `Text (start): ${all.slice(0, 7000)}\nText (middle): ${all.length > 16000 ? all.slice(Math.floor(all.length / 2) - 2000, Math.floor(all.length / 2) + 2000) : ""}\nText (end): ${all.length > 11000 ? all.slice(-4000) : all.slice(7000)}`;
  const legends = figs.map(f => `Figure ${f.n}${f.letters.length ? ` (panels ${f.letters.join(", ")})` : ""}: ${f.title}`).join("\n").slice(0, 2500);
  return `You turn a scientific paper into short cards for a feed that a researcher scrolls through on their phone, one card per screen, to learn their field: what was found, what was believed before, the concepts, how people work, and what the authors think. Each card teaches one thing and must make sense on its own, to someone who has not read the paper.

Rules for every card:
- True to the paper: never state a number, name or claim that is not in the text below. No hype, no emojis, no "this study" or "the authors show that" padding.
- Plain first: the first sentence carries the point in words a scientist from a neighbouring field would follow. Spell out every abbreviation the first time it appears on a card, e.g. "long-term depression (LTD)". Leave out names of mouse lines, reagents or brain-area codes unless the point needs them.
- "hook": a question, at most 12 words, that the card's text answers. It must raise something a reader would actually wonder about: a surprise, a contradiction, a stake ("Is the textbook mechanism even needed?"), not the topic turned into a question ("What methods were used?"). It must be honest: the text delivers exactly what the hook raises.
- "claim": the same point as a plain statement, at most 12 words, the way you would say it out loud to a colleague ("Mice without LTD still learn normally"; not "LTD-deficient mutants exhibit unimpaired adaptation"). No question mark.
- Hooks and claims use no abbreviations except ones every biologist knows (DNA, EEG, fMRI), and no lab shorthand for protocols or mouse lines.
- "quote": 8 to 14 consecutive words copied exactly from the paper, from the place where this is stated (not for figure and quiz cards).

Reply with only JSON: {"gist":"the whole paper in one sentence of at most 22 words, as you would tell it to a colleague over coffee","cards":[ ... ]} with 10 to 13 cards of these kinds:
- {"kind":"background","hook":"","claim":"","text":"at most 40 words: what was known or assumed before this paper, and what was missing or disputed","who":"whose idea or earlier work that was, as named in the text; empty if not named","quote":""}  (1 card)
- {"kind":"finding","hook":"","claim":"","text":"1 or 2 sentences, at most 40 words: one key result","num":"only if one number is itself the result and worth remembering (an effect size, a share, a time): that number with its unit, exactly as in the paper, e.g. 43% or 10 min; empty for control values, sample sizes and results that are not about a number","numOf":"what that number is, at most 8 words, e.g. increase in synaptic current","why":"at most 18 words: what this changes or means for the field, as the paper puts it; empty if the paper does not say","quote":""}  (2 or 3 cards)
- {"kind":"concept","term":"a concept, technique or structure that someone new to this field needs, at most 5 words","hook":"","text":"at most 45 words: what it is, then why it matters in this paper","quote":""}  (1 or 2 cards)
- {"kind":"theory","stance":"proposes" or "challenges" or "extends","hook":"","claim":"","text":"at most 45 words: the authors' own interpretation, hypothesis, model or opinion, worded as their view and not as fact","who":"the earlier authors or idea they argue with or build on, as named in the text, e.g. Marr (1969); empty if none is named","quote":""}  (1 or 2 cards)
- {"kind":"method","hook":"","claim":"","text":"at most 40 words: the one move that made the question answerable (the preparation, comparison or trick), in whom or what, and what it let them measure. Not a list of everything they did","quote":""}  (1 card)
- {"kind":"question","hook":"","claim":"","text":"1 or 2 sentences: an open question, surprise or limitation the paper raises","quote":""}  (1 card)
- {"kind":"figure","fig":<figure number>,"panel":"<one panel letter, or empty for the whole figure>","hook":"","text":"one sentence: what to look at in this panel and what it shows"}  (1 to 3 cards, only figures listed below, choose the most telling panels)
- {"kind":"guess","q":"a question whose answer is a result of this paper and that a reader could plausibly predict wrongly","options":["2 or 3 possible answers, at most 8 words each, all plausible"],"answer":<position of the right option, counting from 0>,"text":"at most 35 words: what they found","quote":""}  (1 card)
- {"kind":"quiz","q":"a question about the main finding, method or preparation, answerable from the other cards","a":"the answer in at most 20 words"}  (2 cards)

Title: ${raw.title || ""}
Abstract: ${(raw.abstract || "").slice(0, 2500)}
${body}
Figures:
${legends}`;
}
async function feedAsk(raw, figs) {
  const j = await S.sample.json(feedPrompt(raw, figs), { maxTokens: 8000, cache: { gcTime: 864e5 * 60 }, check: x => !!x && Array.isArray(x.cards) });
  return feedCards(j, raw, figs);
}
// Claude's answer, checked and tidied into the cards that are saved
function feedCards(j, raw, figs) {
  const sec = raw.sections || {};
  const nums = new Set(figs.map(f => f.n));
  // a quote is kept only if those words really are in the paper: it is what "open in paper" jumps to
  const hay = " " + feedNorm([raw.title, raw.abstract, ...Object.values(sec).map(a => (a || []).join(" "))].join(" ")) + " ";
  const real = q => { const n = feedNorm(q); return n.split(" ").length >= 5 && (hay.includes(n) || hay.includes(n.split(" ").slice(0, 6).join(" "))); };
  const str = (v, n) => String(v || "").trim().slice(0, n);
  const gist = str(j.gist, 220);
  return [...(gist ? [{ kind: "gist", text: gist }] : []), ...(j.cards || [])].filter(c => c && FEED_KINDS[c.kind] && !["highlight", "people", "trend"].includes(c.kind)).map(c => {
    if (c.kind === "gist") return { kind: "gist", text: c.text };
    const o = { kind: c.kind, hook: str(c.hook, 120), text: str(c.text, 420), quote: real(c.quote) ? str(c.quote, 170) : "" };
    { const cl = str(c.claim, 120).replace(/\?+$/, ""); if (cl) o.claim = cl; }
    if (c.kind === "finding") {
      // the big number only if it really stands in the paper as written
      const num = str(c.num, 24); if (num && /\d/.test(num) && hay.includes(" " + feedNorm(num) + " ")) { o.num = num; o.numOf = str(c.numOf, 70); }
      if (c.why) o.why = str(c.why, 160);
    }
    if (c.kind === "background") o.who = str(c.who, 120);
    if (c.kind === "figure") { o.fig = +c.fig || null; o.panel = str(c.panel, 2).toUpperCase(); o.quote = ""; }
    if (c.kind === "concept") o.term = str(c.term, 60);
    if (c.kind === "theory") { o.stance = FEED_STANCE[c.stance] ? c.stance : "proposes"; o.who = str(c.who, 120); }
    if (c.kind === "quiz") { o.q = str(c.q, 240); o.a = str(c.a, 240); o.quote = ""; }
    if (c.kind === "guess") { o.q = str(c.q, 240); o.options = (Array.isArray(c.options) ? c.options : []).map(x => str(x, 80)).filter(Boolean).slice(0, 3); o.answer = +c.answer; }
    return o;
  }).filter(c => c.kind !== "figure" || nums.has(c.fig))
    .filter(c => c.kind === "quiz" ? c.q && c.a : c.kind === "guess" ? c.q && c.text && c.options.length >= 2 && c.answer >= 0 && c.answer < c.options.length : c.kind === "concept" ? c.term && c.text : c.text);
}

/* ---- across papers: per topic, where its papers agree, disagree and are heading ---- */
function feedGroupsOf(papers) {
  const m = new Map();
  for (const pp of papers) {
    const d = FEED.docs.get(pp.id); if (!d || !d.claude || d.v !== FEED_VER) continue;
    for (const t of pp.tags) { const k = "g~" + topicKey(t).slice(2); if (!m.has(k)) m.set(k, { key: k, name: t, pps: [] }); m.get(k).pps.push(pp); }
  }
  return [...m.values()].filter(g => g.pps.length >= 3);
}
// the request for one topic: notes on its papers, newest first
function feedTrendPrompt(g, use) {
  const lines = use.map((pp, k) => {
    const cs = FEED.docs.get(pp.id).cards, f = cs.filter(c => c.kind === "finding").slice(0, 2), bg = cs.filter(c => c.kind === "background").slice(0, 1), t = cs.filter(c => c.kind === "theory").slice(0, 1), q = cs.filter(c => c.kind === "question").slice(0, 1), me = cs.filter(c => c.kind === "method").slice(0, 1);
    return `[${k + 1}] ${pp.label}: ${pp.title}${bg.map(c => "\n- before: " + c.text).join("")}\n${f.map(c => "- found: " + c.text).join("\n")}${t.map(c => `\n- their view (${c.stance}${c.who ? ", re " + c.who : ""}): ` + c.text).join("")}${me.map(c => "\n- method: " + c.text).join("")}${q.map(c => "\n- open: " + c.text).join("")}`;
  }).join("\n\n");
  return `Below are notes on ${use.length} papers that a researcher filed under the topic "${g.name}", newest first: for each, what it found, the authors' view, the method and an open question. Write 4 to 6 short cards for a feed that helps them see the field as a whole: where these papers agree, where they disagree, what has changed from the older to the newer papers, how the question is studied, and what nobody here has shown yet.
Use only what is in the notes: no outside knowledge, no claims the notes don't support. Refer to papers by their number only in "papers", and by their label (e.g. ${use[0].label}) in the text. Be plain and precise; no hype.
Reply with only JSON: {"cards":[{"sub":"consensus" or "debate" or "shift" or "gap" or "approach","hook":"a short question or tension, at most 12 words, that the text answers","text":"at most 55 words","papers":[numbers of the 2 to 5 papers this rests on]}]}

${lines}`;
}
async function feedTrends(papers, limit) {
  if (!S.sample || !PW.online()) return 0;
  let made = 0;
  for (const g of feedGroupsOf(papers)) {
    if (made >= limit || FEED.stop) break;
    const ids = g.pps.map(p => p.id).sort(), old = FEED.groups.get(g.key);
    // again only when the topic has grown noticeably since
    if (old && old.v === FEED_VER) { const had = new Set(old.ids || []), add = ids.filter(x => !had.has(x)).length; if (add < Math.max(2, Math.ceil(had.size * .25))) continue; }
    feedStatus(`Looking across “${g.name}”`);
    const use = g.pps.slice().sort((a, b) => b.year - a.year).slice(0, 36);
    const prompt = feedTrendPrompt(g, use);
    try {
      const j = await S.sample.json(prompt, { maxTokens: 3000, cache: false, check: x => !!x && Array.isArray(x.cards) });
      const cards = j.cards.map(c => ({ kind: "trend", sub: FEED_TREND[c.sub] ? c.sub : "consensus", hook: String(c.hook || "").slice(0, 120), text: String(c.text || "").slice(0, 480),
        papers: [...new Set((Array.isArray(c.papers) ? c.papers : []).map(n => use[+n - 1]).filter(Boolean).map(p => p.id))].slice(0, 5) })).filter(c => c.text && c.papers.length);
      const doc = { v: FEED_VER, kind: "group", name: g.name, ids, cards, updated: Date.now() };
      await PW.be.put(FEED_COL, g.key, doc); FEED.groups.set(g.key, doc); made++;
    } catch (e) { if (e && FEED_STOP[e.code]) throw e; console.warn("feed trends failed", e && (e.code || e.message)); }
  }
  return made;
}

/* ---- cards made outside the app ----
   A file in the Papers folder (_panelwise/feed-import.json: { v, docs: { <paper id>: <its cards, as saved here> } })
   can bring cards for many papers at once. A paper's cards are taken only if it has no cards of the current kind
   yet, so nothing made on a device is replaced; what is taken syncs like any other card. Looked at once per start
   of the app; which papers were taken is remembered on this device. */
async function feedImport() {
  if (FEED.imported || !PW.native || !PW.files.folderName) return 0;
  FEED.imported = true;
  let j; try { const t = await PW.files.readText(PW.backup.DIR + "/feed-import.json"); if (!t) return 0; j = JSON.parse(t); } catch { return 0; }
  if (!j || j.v !== FEED_VER || !j.docs || typeof j.docs !== "object") return 0;
  const done = store.get("pwfeed:imported") || {}, str = (v, n) => String(v == null ? "" : v).slice(0, n);
  let n = 0;
  for (const [id, d] of Object.entries(j.docs)) {
    if (!d || d.v !== FEED_VER || !Array.isArray(d.cards) || !d.cards.length || done[id] === d.updated) continue;
    const cur = FEED.docs.get(id);
    if (!(cur && cur.v === FEED_VER && cur.claude)) {
      const cards = d.cards.filter(c => c && typeof c === "object" && FEED_KINDS[c.kind] && !["highlight", "people", "trend"].includes(c.kind)).map(c => {
        const o = {};
        for (const [k, v] of Object.entries(c)) o[k] = k === "options" ? (Array.isArray(v) ? v.map(x => str(x, 80)).slice(0, 3) : []) : typeof v === "number" ? v : str(v, 500);
        return o;
      });
      const doc = { v: FEED_VER, textVer: +d.textVer || 0, updated: +d.updated || Date.now(), title: str(d.title, 400), figs: Array.isArray(d.figs) ? d.figs : (cur && cur.figs) || [], cards, claude: true };
      await PW.be.put(FEED_COL, id, doc); FEED.docs.set(id, doc); n++;
    }
    done[id] = d.updated;
  }
  lsSet("pwfeed:imported", JSON.stringify(done));
  if (n) toast(`New feed cards for ${n} paper${n === 1 ? "" : "s"}`);
  return n;
}

/* papers still without cards (or with cards of the older kind): unread and recently added first */
function feedQueue(papers) {
  const need = papers.filter(p => { const d = FEED.docs.get(p.id); return !d || (d.v !== FEED_VER && !!S.sample) || (!d.claude && S.sample) || d.textVer !== PW_TEXT_VER; });
  const read = id => { const s = typeof rmLoad === "function" ? rmLoad(id) : null; return s && s.at ? s.at : 0; };
  const has = p => FEED.docs.has(p.id) ? 1 : 0;       // papers with no cards at all before papers whose cards are only older
  return need.sort((a, b) => has(a) - has(b) || (read(a.id) > 0) - (read(b.id) > 0) || b.mtime - a.mtime);
}
async function feedWork(limit) {
  if (FEED.busy) return; FEED.busy = true; FEED.stop = false;
  let done = 0;
  try {
    while (FEED.queue.length && done < limit && !FEED.stop) {
      const pp = FEED.queue.shift();
      feedStatus(innerWidth < 600 ? "Preparing…" : `Preparing cards · ${pp.label}`);
      try { await feedPrepare(pp); done++; }
      catch (e) { if (e && FEED_STOP[e.code]) { FEED.queue.unshift(pp); feedStatus(FEED_STOP[e.code]); FEED.stopped = FEED_STOP[e.code]; break; } console.warn(e); }
    }
    if (!FEED.stopped && !FEED.stop) { try { done += await feedTrends(FEED.cur, 1); } catch (e) { if (e && FEED_STOP[e.code]) { feedStatus(FEED_STOP[e.code]); FEED.stopped = FEED_STOP[e.code]; } } }
    if (done) FEED.pool = await feedPool(FEED.cur);
  } finally { FEED.busy = false; if (!FEED.stopped) feedStatus(FEED.queue.length ? innerWidth < 600 ? `${FEED.queue.length} to go` : `${FEED.queue.length} papers still to prepare` : ""); FEED.stopped = ""; }
}
function feedStatus(t) { FEED.status = t; const s = FEED.el && FEED.el.querySelector(".fd-status"); if (s) { s.textContent = t; s.hidden = !t; } }

/* ---- the card pool and a round ---- */
// the people who keep turning up: authors on several of these papers (no Claude: counted from the library)
function feedPeople(papers) {
  const m = new Map();
  for (const pp of papers) pp.authors.forEach((a, k) => {
    const w = a.split(/\s+/); if (w.length < 2 || w[w.length - 1].length < 2) return;
    const key = feedNorm(w[w.length - 1]) + " " + feedNorm(w[0]).slice(0, 1);
    let e = m.get(key); if (!e) m.set(key, e = { key, name: a, pps: [], first: 0, last: 0, co: new Map() });
    if (e.pps.includes(pp)) return;
    if (a.length > e.name.length) e.name = a;
    e.pps.push(pp); if (k === 0) e.first++; else if (k === pp.authors.length - 1) e.last++;
    for (const b of pp.authors) if (b !== a) e.co.set(b, (e.co.get(b) || 0) + 1);
  });
  const min = papers.length >= 30 ? 3 : 2;
  return [...m.values()].filter(e => e.pps.length >= min).map(e => {
    const ys = e.pps.map(p => p.year).filter(Boolean), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const role = [e.last ? `last author on ${e.last}` : "", e.first ? `first author on ${e.first}` : ""].filter(Boolean).join(", ");
    const co = [...e.co.entries()].filter(([, n]) => n >= 2).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([n]) => n);
    return { kind: "people", id: "people#" + e.key, name: e.name, n: e.pps.length,
      text: `On ${e.pps.length} of ${FEED.topic && FEED.topic !== "~fav" ? `the papers in “${FEED.topic}”` : "your papers"}${role ? ` (${role})` : ""}${ys.length ? `, ${y0 === y1 ? y0 : y0 + "–" + y1}` : ""}.${e.last >= 2 ? " Probably leads a lab you keep reading." : ""}`,
      co, papers: e.pps.slice().sort((a, b) => b.year - a.year).slice(0, 4).map(p => p.id) };
  });
}
async function feedPool(papers) {
  const pool = [], ids = new Set(papers.map(p => p.id));
  for (const pp of papers) {
    const d = FEED.docs.get(pp.id); if (!d) continue;
    const det = (pp.rec && pp.rec.figs) || {};
    const claudeFigs = new Set(d.cards.filter(c => c.kind === "figure").map(c => c.fig));
    d.cards.forEach((c, k) => pool.push({ ...c, id: `${pp.id}#${d.v > 1 ? "v" + d.v + "-" : ""}${k}`, pp }));
    // figure cards from the legends (no Claude needed) for figures Claude didn't pick
    for (const f of d.figs) if (!claudeFigs.has(f.n) && f.title) pool.push({ kind: "figure", fig: f.n, panel: "", title: `Figure ${f.n}`, text: f.title, id: `${pp.id}#f${f.n}`, pp, legendOnly: true, det: det[f.n] || null });
  }
  // your highlights, from every paper
  for (const pp of papers) {
    let marks = [];
    try { marks = await listChildren(pp.id, "marks"); } catch {}
    for (const m of marks) if (m.text) pool.push({ kind: "highlight", text: m.text.replace(/\s*refs(?=[\s.,;:)]|$)/g, ""), quote: m.text, color: m.color, id: `${pp.id}#m${m._id}`, pp });
  }
  for (const c of feedPeople(papers)) pool.push(c);
  for (const [key, g] of FEED.groups) {
    if (FEED.topic && (FEED.topic === "~fav" || key !== "g~" + topicKey(FEED.topic).slice(2))) continue;
    (g.cards || []).forEach((c, k) => { const ps = c.papers.filter(id => ids.has(id)); if (ps.length) pool.push({ ...c, papers: ps, topic: g.name, id: `${key}#${g.updated}-${k}` }); });
  }
  return pool;
}
// how long before a card may come back, in days
const feedRest = c => c.kind === "quiz" || c.kind === "guess" || c.kind === "highlight" ? 5 : c.kind === "people" ? 30 : 21;
function feedPick(pool, n, have) {
  const P = feedPrefs(), now = Date.now(), out = [], per = new Map();
  const read = id => { const s = typeof rmLoad === "function" ? rmLoad(id) : null; return s && s.at ? s.at : 0; };
  const pid = c => c.pp ? c.pp.id : c.id;
  const fresh = pool.filter(c => !(have && have.has(c.id)) && (!P.seen[c.id] || now - P.seen[c.id] > feedRest(c) * 864e5));
  const st = feedStats();
  const score = c => (P.w[c.kind] || 1) * (.5 + feedMean(st, "k:" + c.kind)) * (.55 + Math.random()) * (c.pp
    ? (P.paper[c.pp.id] || 1) * (read(c.pp.id) ? 1 : 1.4) * (now - c.pp.mtime < 30 * 864e5 ? 1.25 : 1) * (c.legendOnly ? .5 : 1) * (c.hook ? 1.15 : 1) * (c.kind === "gist" ? (read(c.pp.id) ? .5 : 1.3) : 1)
    : c.kind === "trend" ? 1.5 : .8);
  const cand = fresh.filter(c => c.kind !== "quiz").map(c => ({ c, s: score(c) })).sort((a, b) => b.s - a.s);
  const quizzes = fresh.filter(c => c.kind === "quiz"), nq = Math.min(3, quizzes.length ? Math.round(n / 6) : 0);
  const few = new Set(fresh.map(pid)).size <= 4;
  const kinds = new Map();
  let rare = 0;                                        // people and field cards stay the exception
  while (out.length < n - nq && cand.length) {
    const last = out[out.length - 1], prev = out[out.length - 2];
    const ok = ({ c }) => (!last || pid(c) !== pid(last)) && (per.get(pid(c)) || 0) < 3 && (c.pp || (rare < Math.ceil(n / 5) && !(last && !last.pp)));
    // variety first: not the same kind twice running, and no kind taking over a round
    const room = x => (kinds.get(x.c.kind) || 0) < (x.c.kind === "gist" ? 2 : x.c.kind === "figure" ? 3 : 4);
    let k = cand.findIndex(x => ok(x) && room(x) && !(last && last.kind === x.c.kind));
    if (k < 0) k = cand.findIndex(x => ok(x) && !(last && prev && last.kind === x.c.kind && prev.kind === x.c.kind));
    if (k < 0) k = cand.findIndex(ok);
    if (k < 0 && few && cand.length) k = 0;            // one or two papers (a small topic): their cards simply follow each other
    if (k < 0) break;
    const { c } = cand.splice(k, 1)[0];
    out.push(c); per.set(pid(c), (per.get(pid(c)) || 0) + 1); kinds.set(c.kind, (kinds.get(c.kind) || 0) + 1); if (!c.pp) rare++;
  }
  // recall: a question about a paper met a few cards ago in this round, or on an earlier day
  const seenPapers = new Set(Object.keys(P.seen).map(k => k.split("#")[0]));
  const used = new Set();
  for (const q of quizzes.sort(() => Math.random() - .5)) {
    if (used.size >= nq) break;
    if (used.has(q.pp.id)) continue;
    const j = out.findIndex(c => c.pp && c.pp.id === q.pp.id && c.kind !== "quiz");
    if (j >= 0 && j <= out.length - 2) { out.splice(Math.min(out.length, j + 3 + Math.floor(Math.random() * 3)), 0, { ...q, recall: "From a few cards ago" }); used.add(q.pp.id); }
    else if (j < 0 && seenPapers.has(q.pp.id) && out.length >= 2) { out.splice(2 + Math.floor(Math.random() * (out.length - 1)), 0, { ...q, recall: "From an earlier day" }); used.add(q.pp.id); }
  }
  // a guess comes before the other cards of its paper, or they give the answer away
  out.forEach((c, k) => { if (c.kind !== "guess") return; const j = out.findIndex(x => x.pp && x.pp.id === c.pp.id); if (j >= 0 && j < k) { out.splice(k, 1); out.splice(j, 0, c); } });
  // the one-sentence card leads its paper too
  out.forEach((c, k) => { if (c.kind !== "gist") return; const j = out.findIndex(x => x.pp && x.pp.id === c.pp.id); if (j >= 0 && j < k) { out.splice(k, 1); out.splice(j, 0, c); } });
  return out.map(c => ({ ...c, style: feedStyle(c, st), ev: {} }));
}

/* ---- the screen ---- */
function feedBuild() {
  const el = document.createElement("div");
  el.className = "fd"; el.hidden = true;
  el.setAttribute("role", "dialog"); el.setAttribute("aria-modal", "true"); el.setAttribute("aria-label", "Feed");
  el.innerHTML = `<div class="fd-top"><button type="button" class="fd-x" data-f="close" aria-label="Close the feed">✕</button><select class="fd-topic" id="fdTopic" aria-label="Show cards from"></select><span class="fd-count" id="fdCount"></span><span class="fd-status" hidden></span><button type="button" class="fd-x fd-insb" data-f="ins" aria-label="What holds your attention" title="What holds your attention"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M5 20V11M12 20V4M19 20v-6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></button></div>
    <div class="fd-list" id="fdList"></div>`;
  document.body.appendChild(el);
  FEED.el = el; FEED.list = el.querySelector("#fdList");
  el.querySelector("#fdTopic").addEventListener("change", e => { FEED.topic = e.target.value; lsSet("pwfeed:topic", FEED.topic); feedStart(); });
  el.addEventListener("click", e => {
    e.stopPropagation();
    const b = e.target.closest("[data-f]");
    if (!b) {                                          // double-tap a card to save it
      const card = e.target.closest(".fd-card"); if (!card) return;
      const now = Date.now();
      if (FEED.lastTap && now - FEED.lastTap.t < 320 && FEED.lastTap.i === +card.dataset.i) { feedSave(+card.dataset.i); FEED.lastTap = null; }
      else FEED.lastTap = { t: now, i: +card.dataset.i };
      return;
    }
    const f = b.dataset.f, i = +(b.closest(".fd-card")?.dataset.i ?? -1), c = FEED.session[i];
    const mark = k => { if (c) (c.ev || (c.ev = {}))[k] = 1; };       // what you did with a card counts towards its score
    if (f === "close") feedClose();
    else if (f === "ins") feedInsights();
    else if (f === "ins-x") { const x = FEED.el.querySelector(".fd-ins"); if (x) x.remove(); }
    else if (f === "ins-copy") feedInsightsCopy();
    else if (f === "ins-reset") { if (b.dataset.sure) { localStorage.removeItem("pwfeed:stats"); toast("Starting afresh"); feedInsights(); } else { b.dataset.sure = "1"; b.textContent = "Tap again to forget everything learned"; } }
    else if (f === "open") { mark("open"); feedOpenAt(i); }
    else if (f === "save") { mark("save"); feedSave(i); }
    else if (f === "less") { mark("less"); feedLess(i); }
    else if (f === "morep") { mark("more"); feedMorePaper(i); }
    else if (f === "reveal" && c) { mark("tap"); c.shown = true; feedRedraw(i); }
    else if (f === "rc" && c) { c.right = b.dataset.v === "1"; feedRedraw(i); }
    else if (f === "guess" && c && c.picked == null) { mark("tap"); c.picked = +b.dataset.k; feedRedraw(i); }
    else if (f === "again") feedStart();
    else if (f === "prep") { FEED.queue = feedQueue(FEED.cur); feedStatus("Preparing cards…"); feedWork(1e9).then(() => { if (FEED.open && FEED.session.length && FEED.session[FEED.session.length - 1].kind === "end") feedStart(); }); b.disabled = true; b.textContent = "Preparing…"; }
    else if (f === "read") { mark("open"); const pp = FEED.cur.find(p => p.id === b.dataset.id); if (pp) feedReadAt(pp, feedQuoteOf(pp.id)); }
    else if (f === "author") feedAuthor(b.dataset.q);
  });
  let raf = 0;
  FEED.list.addEventListener("scroll", () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => feedOnScroll()); }, { passive: true });
}
// keyboard: Escape closes, ↓/J and ↑/K move a card (Mac)
document.addEventListener("keydown", e => {
  if (!FEED.open || !FEED.el || FEED.el.hidden || document.documentElement.classList.contains("rdm-open")) return;
  if (e.target.closest && e.target.closest("input, textarea, select")) return;
  const k = e.key;
  if (k === "Escape") { feedClose(); e.preventDefault(); return; }
  const d = k === "ArrowDown" || k === "j" || k === "J" || k === "PageDown" || k === " " ? 1 : k === "ArrowUp" || k === "k" || k === "K" || k === "PageUp" ? -1 : 0;
  if (!d) return;
  e.preventDefault();
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  FEED.list.scrollBy({ top: d * FEED.list.clientHeight, behavior: calm ? "auto" : "smooth" });
});
async function feedOpen() {
  if (!FEED.el) { feedBuild(); try { FEED.topic = localStorage.getItem("pwfeed:topic") || ""; } catch {} }
  if (!FEED.open) FEED.from = S.view;
  FEED.open = true; FEED.el.hidden = false; document.documentElement.classList.add("fd-on");
  FEED.list.setAttribute("tabindex", "-1"); FEED.list.focus({ preventScroll: true });
  if (typeof PWZoomLock !== "undefined") PWZoomLock.set(true);
  // pick up where you were, unless that was a while ago
  if (FEED.session.length && FEED.i >= 0 && Date.now() - (FEED.left || 0) < 3 * 3600e3 && FEED.session[FEED.session.length - 1].kind !== "end") { feedOnScroll(true); return; }
  await feedStart();
}
function feedTopicMenu(all) {
  const sel = FEED.el.querySelector("#fdTopic"); if (!sel) return;
  const n = new Map(); for (const p of all) for (const t of p.tags) n.set(t, (n.get(t) || 0) + 1);
  const favs = typeof isFav === "function" ? all.filter(p => isFav(p.id)).length : 0;
  if (FEED.topic && FEED.topic !== "~fav" && !n.has(FEED.topic)) FEED.topic = "";
  if (FEED.topic === "~fav" && !favs) FEED.topic = "";
  sel.innerHTML = `<option value="">All papers</option>${favs ? `<option value="~fav">★ Favourites (${favs})</option>` : ""}${[...n.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([t, k]) => `<option value="${esc(t)}">${esc(t)} (${k})</option>`).join("")}`;
  sel.value = FEED.topic; sel.hidden = !n.size && !favs;
}
async function feedStart() {
  FEED.session = []; FEED.i = -1; FEED.round = 0; FEED.imgs.clear();
  FEED.list.innerHTML = `<section class="fd-card fd-loading"><div class="fd-body"><div class="fd-kind">Feed</div><h3>Getting your cards ready…</h3><p class="fd-sub">The first time, each paper is read and turned into a few cards. That takes a little while; after that the feed opens instantly and works offline.</p></div></section>`;
  for (const { id, data } of await PW.be.all(FEED_COL).catch(() => [])) (id.startsWith("g~") ? FEED.groups : FEED.docs).set(id, data);
  try { await feedImport(); } catch (e) { console.warn("feed import", e); }
  const all = feedPapers();
  if (!all.length) { FEED.list.innerHTML = `<section class="fd-card"><div class="fd-body"><h3>No papers yet</h3><p class="fd-sub">Choose your Papers folder in the library first.</p></div></section>`; return; }
  feedTopicMenu(all);
  const papers = FEED.cur = feedScope(all);
  FEED.queue = feedQueue(papers);
  // enough cards to start with? if not, prepare a few papers first
  FEED.pool = await feedPool(papers);
  if (feedPick(FEED.pool, FEED_ROUND).length < 8 && FEED.queue.length) await feedWork(3);
  FEED.list.innerHTML = "";
  await feedMore();
  FEED.list.scrollTop = 0; feedOnScroll(true);
  feedWork(5);                                        // keep preparing a few more in the background
}
// the next round, added below the last card before you get there
async function feedMore() {
  if (FEED.more) return; FEED.more = true;
  try {
    const have = new Set(FEED.session.map(c => c.id)), start = FEED.session.length;
    let next = start < FEED_MAX ? feedPick(FEED.pool, FEED_ROUND, have) : [];
    if (next.length < 5 && FEED.queue.length && S.sample && PW.online() && !FEED.busy) { await feedWork(3); next = feedPick(FEED.pool, FEED_ROUND, have); }
    // a round ends on a resting point; a few leftover cards just follow on
    if (next.length >= 5 || (next.length && !start)) { FEED.round++; next.push({ kind: "checkpoint", id: "cp#" + FEED.round, from: start }); if (start) feedWork(3); }
    else if (next.length) next.push({ kind: "end", id: "end#" + start });
    else next = [{ kind: "end", id: "end#" + start }];
    FEED.session.push(...next);
    FEED.list.insertAdjacentHTML("beforeend", next.map((c, k) => feedCardHTML(c, start + k)).join(""));
  } finally { FEED.more = false; }
}

function feedSrc(pp, quoteAttr) {
  return `<button type="button" class="fd-src" ${quoteAttr}><span class="fd-src1"><strong>${esc(pp.label)}</strong>${pp.journal ? ` · ${esc(pp.journal)}` : ""}</span><span class="fd-src2">${esc(libTitle(pp.title) || pp.title)}</span></button>`;
}
function feedCardHTML(c, i) {
  if (c.kind === "checkpoint") return `<section class="fd-card fd-end" data-i="${i}"><div class="fd-body" data-cp="${i}"></div></section>`;
  if (c.kind === "end") return `<section class="fd-card fd-end" data-i="${i}"><div class="fd-body"><div class="fd-kind">Feed</div><h3>${i ? "That's everything for now" : "Nothing new right now"}</h3>
    <p class="fd-sub">${S.sample ? "You've seen the cards prepared so far. They come back after a few weeks; recall questions sooner." : "Add your Claude API key in Settings for findings, concepts, theories and recall questions; without it the feed only has figures, people and your highlights."}</p>
    ${FEED.queue.length && S.sample ? `<button type="button" class="fd-b primary" data-f="prep">Prepare cards for ${FEED.queue.length} more papers</button>` : ""}
    <div class="fd-acts end">${FEED.topic ? "" : `<button type="button" class="fd-b" data-f="again">Start over</button>`}<button type="button" class="fd-b" data-f="ins">What holds your attention</button><button type="button" class="fd-b" data-f="close">Back to the library</button></div></div></section>`;
  const label = c.kind === "figure" ? `Figure ${c.fig}${c.panel || ""}` : c.kind === "theory" ? FEED_STANCE[c.stance] || FEED_KINDS.theory : c.kind === "trend" ? FEED_TREND[c.sub] : FEED_KINDS[c.kind] || "";
  const meta = `<div class="fd-meta"><span class="fd-kind k-${c.kind}">${esc(label)}</span>${c.recall ? `<span class="fd-paper">${esc(c.recall)}</span>` : c.kind === "trend" ? `<span class="fd-paper">${esc(c.topic)}</span>` : ""}</div>`;
  const qt = String(c.quote || "").replace(/^[\s.,;:…]+|[\s.,;:…]+$/g, "");   // the quote starts and ends mid-sentence: no stray full stop next to the dots
  const ev = c.quote && c.kind !== "highlight" ? `<button type="button" class="fd-ev" data-f="open" aria-label="Open the paper at this sentence">“…${esc(qt)}…”</button>` : "";
  const rows = ids => ids.map(id => FEED.cur.find(p => p.id === id)).filter(Boolean).map(pp => feedSrc(pp, `data-f="read" data-id="${esc(pp.id)}"`)).join("");
  let body = "", acts = "";
  if (c.kind === "people") {
    body = `<h3>${esc(c.name)}</h3><p class="fd-text">${esc(c.text)}${c.co.length ? ` Often with ${esc(c.co.join(", "))}.` : ""}</p><div class="fd-rows">${rows(c.papers)}</div>`;
    acts = `<button type="button" class="fd-b primary" data-f="author" data-q="${esc(c.name)}">All ${c.n} papers</button><button type="button" class="fd-b ghost" data-f="less">Less like this</button>`;
  } else if (c.kind === "trend") {
    body = `<h3>${esc(c.hook || FEED_TREND[c.sub])}</h3><p class="fd-text">${esc(c.text)}</p><div class="fd-rows">${rows(c.papers)}</div>`;
    acts = `<button type="button" class="fd-b ghost" data-f="less">Less like this</button>`;
  } else {
    const src = feedSrc(c.pp, `data-f="open"`);
    // what follows the main text on the cards Claude wrote: why it matters, whom they answer, the sentence it rests on
    const who = c.who ? `<p class="fd-who">${c.kind === "background" ? "The view of" : "In dialogue with"} ${esc(c.who)}</p>` : "";
    const why = c.why ? `<p class="fd-why"><span>Why it matters</span> ${esc(c.why)}</p>` : "";
    if (c.kind === "figure") body = `<div class="fd-img" data-img="${i}"><span class="fd-wait">Drawing figure…</span></div>${c.legendOnly ? "" : `<h3 class="sm">${esc(c.hook || c.title || "")}</h3>`}<p class="fd-text${c.legendOnly ? " legend" : ""}">${esc(c.text)}</p>`;
    else if (c.kind === "quiz") body = `<h3 class="fd-q">${esc(c.q)}</h3>${c.shown
      ? `<p class="fd-a">${esc(c.a)}</p>${c.right == null ? `<div class="fd-acts"><button type="button" class="fd-b" data-f="rc" data-v="1">I had it</button><button type="button" class="fd-b" data-f="rc" data-v="0">Not yet</button></div>` : `<p class="fd-sub">${c.right ? "Good. It comes back in a while." : "It comes back tomorrow."}</p>`}`
      : `<button type="button" class="fd-b fd-reveal" data-f="reveal">Show the answer</button>`}`;
    else if (c.kind === "guess") body = `<h3 class="fd-q">${esc(c.q)}</h3><div class="fd-opts">${c.options.map((o, k) => `<button type="button" class="fd-opt${c.picked == null ? "" : k === c.answer ? " right" : k === c.picked ? " wrong" : " dim"}" data-f="guess" data-k="${k}" ${c.picked == null ? "" : "disabled"}>${esc(o)}</button>`).join("")}</div>${c.picked == null ? `<p class="fd-sub">Pick one, then see what they found.</p>` : `<p class="fd-text">${esc(c.text)}</p>${ev}`}`;
    else if (c.kind === "highlight") body = `<blockquote class="fd-quote c-${esc(c.color || "y")}">${esc(c.text)}</blockquote>`;
    else if (c.kind === "gist") body = `<p class="fd-gist">${esc(c.text)}</p>`;
    else {
      // one of the styles (FEED_STYLES): the same content, shown differently
      const st = c.style || "qa", head = c.kind === "concept" ? c.term : st === "claim" || st === "number" ? c.claim || c.hook : c.hook || c.title || "";
      const sub = c.kind === "concept" && c.hook ? `<p class="fd-hook">${esc(c.hook)}</p>` : "";
      const rest = `<p class="fd-text${st === "qa" || st === "claim" || st === "reveal" ? " big" : ""}">${esc(c.text)}</p>${why}${who}`;
      if (st === "reveal" && !c.shown) body = `<h3>${esc(head)}</h3>${sub}<button type="button" class="fd-b fd-reveal primary" data-f="reveal">${c.kind === "concept" ? "Show what it is" : c.kind === "question" ? "Show what is open" : c.kind === "background" ? "Show what was believed" : c.kind === "theory" ? "Show what they think" : c.kind === "method" ? "Show how they did it" : "Show what they found"}</button><p class="fd-sub">Have a guess first.</p>`;
      else if (st === "quote") body = `<blockquote class="fd-pull" data-f="open">“…${esc(qt)}…”</blockquote><h3 class="sm">${esc(c.claim || c.hook)}</h3>${rest}`;
      else if (st === "number") body = `<div class="fd-num"><strong>${esc(c.num)}</strong><span>${esc(c.numOf || "")}</span></div><h3 class="sm">${esc(head)}</h3>${rest}${ev}`;
      else body = `<h3>${esc(head)}</h3>${sub}${rest}${ev}`;
    }
    body += src;
    acts = `<button type="button" class="fd-b primary" data-f="open">${c.kind === "figure" ? "Open figure" : "Open in paper"}</button><button type="button" class="fd-b${c.saved ? " on" : ""}" data-f="save" aria-label="Save to notes">${c.saved ? "♥ Saved" : "♡ Save"}</button><button type="button" class="fd-b" data-f="morep">More from this paper</button><button type="button" class="fd-b ghost" data-f="less">Less</button>`;
  }
  return `<section class="fd-card k-${c.kind}${c.style ? " s-" + c.style : ""}" data-i="${i}"><div class="fd-body">${meta}${body}</div><div class="fd-acts">${acts}</div></section>`;
}
function feedRedraw(i) {
  const el = FEED.list.querySelector(`.fd-card[data-i="${i}"]`); if (!el) return;
  const t = document.createElement("template"); t.innerHTML = feedCardHTML(FEED.session[i], i); el.replaceWith(t.content.firstElementChild);
}
// after cards were put in after card k: draw everything from there again
function feedRenderFrom(k) {
  for (const el of [...FEED.list.querySelectorAll(".fd-card")]) if (+el.dataset.i >= k) el.remove();
  for (const key of [...FEED.imgs.keys()]) if (key >= k) FEED.imgs.delete(key);
  FEED.list.insertAdjacentHTML("beforeend", FEED.session.slice(k).map((c, j) => feedCardHTML(c, k + j)).join(""));
}

function feedOnScroll(force) {
  const h = FEED.list.clientHeight || 1, i = Math.round(FEED.list.scrollTop / h);
  if (i === FEED.i && !force) return;
  // time spent on the card we leave tells what you find interesting
  const prev = FEED.session[FEED.i];
  if (prev && FEED.t0 && prev.kind !== "checkpoint" && prev.kind !== "end" && i !== FEED.i) {
    const dt = Math.min(120, (Date.now() - FEED.t0) / 1000), P = feedPrefs();
    if (!prev.dwell) { feedCount(P); feedRecord(prev, dt); }   // scored once, on the first pass
    prev.dwell = (prev.dwell || 0) + dt;
    // a recall question you missed comes back tomorrow, one you skipped in a few days
    P.seen[prev.id] = prev.kind === "quiz" && prev.right === false ? Date.now() - 4 * 864e5 : Date.now();
    feedSavePrefs(P);
  }
  if (i !== FEED.i || !FEED.t0) FEED.t0 = Date.now();
  FEED.i = i;
  const cur = FEED.session[i], day = feedPrefs().day;
  const cnt = FEED.el.querySelector("#fdCount"); if (cnt) cnt.textContent = day && day.d === feedDay() && day.n ? `${day.n} today` : "";
  if (cur && cur.kind === "checkpoint") feedCheckpoint(i);
  const lastCard = FEED.session[FEED.session.length - 1];
  if (FEED.session.length && i >= FEED.session.length - 3 && lastCard.kind !== "end") feedMore();
  // figure images: the card in view and its neighbours only (a phone can't hold twenty large images)
  for (const [k] of FEED.imgs) if (Math.abs(k - i) > 1) { const box = FEED.list.querySelector(`[data-img="${k}"]`); if (box) box.innerHTML = `<span class="fd-wait">Drawing figure…</span>`; FEED.imgs.delete(k); }
  FEED.chain = FEED.chain.then(async () => { for (const k of [FEED.i, FEED.i + 1, FEED.i - 1]) await feedImage(k); }).catch(() => {});   // one render at a time
}

/* ---- figure images, drawn from the PDF (one open PDF at a time) ---- */
async function feedDocFor(pp) {
  if (FEED.pdfs.has(pp.id)) { const d = FEED.pdfs.get(pp.id); FEED.pdfs.delete(pp.id); FEED.pdfs.set(pp.id, d); return d; }
  const file = fileForGroup(pp.g); if (!file) return null;
  const d = await pwLoadDoc(file);
  FEED.pdfs.set(pp.id, d);
  while (FEED.pdfs.size > 3) { const [k, old] = FEED.pdfs.entries().next().value; FEED.pdfs.delete(k); try { old.destroy(); } catch {} }
  return d;
}
function feedDropPdfs() { for (const d of FEED.pdfs.values()) { try { d.destroy(); } catch {} } FEED.pdfs.clear(); }
async function feedImage(i) {
  const c = FEED.session[i]; if (!c || c.kind !== "figure" || FEED.imgs.has(i) || Math.abs(i - FEED.i) > 1) return;
  FEED.imgs.set(i, "…");
  try {
    const d = FEED.docs.get(c.pp.id), f = d && d.figs.find(x => x.n === c.fig); if (!f) throw new Error("no figure");
    const det = c.det || (c.pp.rec && c.pp.rec.figs && c.pp.rec.figs[c.fig]) || null;
    let page = (det && det.page) || f.page, box = (det && det.box) || f.autoBox || { x: 0, y: 0, w: 1, h: 1 };
    const pan = c.panel && det && (det.panels || []).find(p => p.label === c.panel);
    if (pan) box = { x: box.x + pan.x * box.w, y: box.y + pan.y * box.h, w: pan.w * box.w, h: pan.h * box.h };
    const doc = await feedDocFor(c.pp); if (!doc) throw new Error("no file");
    const pg = await doc.getPage(page), v1 = pg.getViewport({ scale: 1 });
    const rw = box.w * v1.width, rh = box.h * v1.height, longSide = Math.min(1400, Math.round(Math.max(innerWidth, innerHeight) * (devicePixelRatio || 2)));
    const scale = Math.min(longSide / Math.max(rw, rh), 6);
    const cv = document.createElement("canvas"); cv.width = Math.max(20, Math.round(rw * scale)); cv.height = Math.max(20, Math.round(rh * scale));
    const ctx = cv.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height);
    await pg.render({ canvasContext: ctx, viewport: pg.getViewport({ scale, offsetX: -box.x * v1.width * scale, offsetY: -box.y * v1.height * scale }) }).promise;
    try { pg.cleanup(); } catch {}
    const url = cv.toDataURL("image/jpeg", .86); cv.width = cv.height = 0;
    if (!FEED.imgs.has(i)) return;                    // scrolled away meanwhile
    FEED.imgs.set(i, url);
    const holder = FEED.list.querySelector(`[data-img="${i}"]`);
    if (holder) holder.innerHTML = `<img src="${url}" alt="Figure ${c.fig}${c.panel || ""}">${c.panel && !pan ? `<span class="fd-hint">Panel ${esc(c.panel)}</span>` : ""}`;
  } catch (e) {
    FEED.imgs.delete(i);
    const holder = FEED.list.querySelector(`[data-img="${i}"]`); if (holder) holder.innerHTML = `<span class="fd-wait">Figure not available offline</span>`;
  }
}

/* ---- actions ---- */
// the Notebook and topic overviews find notes through the paper's record: count this one there
function feedNoteCounted(pp) {
  const cur = recOf(pp.id);
  if (cur) { patchRec(pp.id, { nNotes: (cur.nNotes || 0) + 1 }); return; }
  const g = pp.g || {}, rec = { kind: "paper", id: pp.id, name: g.name || pp.title, title: pp.title, year: g.year || null, folder: g.folders ? g.folders[0] || "" : "",
    authors: g.authors || [], nNotes: 1, nChat: 0, tags: [], lastOpened: 0, updated: Date.now() };
  const key = keyOf(pp.id);
  // a bare first record, made here only to count the note: it must never override the paper's record on another device
  if (D.col) { D.recs.set(key, rec); enqueue(key, () => D.col.doc(key).setInitial(rec)); }
  const { kind, ...loc } = rec; store.set("pw:" + pp.id, loc);
}
async function feedSave(i) {
  const c = FEED.session[i]; if (!c || !c.pp || c.saved) return;
  const text = c.kind === "quiz" ? `Q: ${c.q}\nA: ${c.a}` : c.kind === "guess" ? `Q: ${c.q}\nA: ${c.options[c.answer]}. ${c.text}` : c.kind === "highlight" ? `“${c.text}”`
    : `${c.term || c.hook || c.title ? (c.term || c.hook || c.title) + (/[?.!]$/.test(c.term || c.hook || c.title) ? " " : ": ") : ""}${c.text}`;
  try {
    await addChild({ id: c.pp.id, demo: false }, "notes", { kind: "saved", text: text + "\n\n(from the feed)", fig: c.fig || null, panel: c.panel || null });
    feedNoteCounted(c.pp);
    c.saved = true;
    const P = feedPrefs(); P.w[c.kind] = Math.min(2, (P.w[c.kind] || 1) * 1.08); P.paper[c.pp.id] = Math.min(2, (P.paper[c.pp.id] || 1) * 1.1); feedSavePrefs(P);
    const b = FEED.list.querySelector(`.fd-card[data-i="${i}"] [data-f="save"]`); if (b) { b.textContent = "♥ Saved"; b.classList.add("on"); }
    toast("Saved to the paper's notes");
  } catch { toast("Couldn't save."); }
}
function feedLess(i) {
  const c = FEED.session[i]; if (!c) return;
  const P = feedPrefs(); P.w[c.kind] = Math.max(.4, (P.w[c.kind] || 1) * .85); if (c.pp) P.paper[c.pp.id] = Math.max(.2, (P.paper[c.pp.id] || 1) * .5); P.seen[c.id] = Date.now(); feedSavePrefs(P);
  toast("Fewer cards like this");
  FEED.list.scrollTo({ top: (i + 1) * FEED.list.clientHeight, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}
// stay with one paper: its other cards come next
function feedMorePaper(i) {
  const c = FEED.session[i]; if (!c || !c.pp) return;
  const have = new Set(FEED.session.map(x => x.id));
  const st = feedStats();
  const extra = FEED.pool.filter(x => x.pp && x.pp.id === c.pp.id && !have.has(x.id) && x.kind !== "quiz" && !x.legendOnly).slice(0, 6).map(x => ({ ...x, style: feedStyle(x, st), ev: {} }));
  if (!extra.length) { toast("That's everything from this paper for now. Open it to read on."); return; }
  FEED.session.splice(i + 1, 0, ...extra);
  for (const x of FEED.session) if (x.kind === "checkpoint" && x.from > i) x.from += extra.length;
  feedRenderFrom(i + 1);
  const P = feedPrefs(); P.paper[c.pp.id] = Math.min(2, (P.paper[c.pp.id] || 1) * 1.15); feedSavePrefs(P);
  toast(`${extra.length} more from ${c.pp.label}, next`);
  FEED.list.scrollTo({ top: (i + 1) * FEED.list.clientHeight, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}
// a resting point after each round: what you just saw, and which papers held you longest
function feedCheckpoint(i) {
  const box = FEED.list.querySelector(`[data-cp="${i}"]`), cp = FEED.session[i]; if (!box || !cp) return;
  const cards = FEED.session.slice(cp.from, i).filter(c => c.dwell), papers = new Set(cards.filter(c => c.pp).map(c => c.pp.id));
  const saved = cards.filter(c => c.saved).length, gs = cards.filter(c => c.kind === "guess" && c.picked != null), qs = cards.filter(c => c.kind === "quiz" && c.right != null);
  const dwell = new Map(); for (const c of cards) if (c.pp) dwell.set(c.pp.id, (dwell.get(c.pp.id) || 0) + c.dwell);
  const top = [...dwell.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).filter(([, t]) => t > 8);
  const day = feedPrefs().day || {};
  const bits = [`${cards.length} card${cards.length === 1 ? "" : "s"} from ${papers.size} paper${papers.size === 1 ? "" : "s"}`, saved ? `${saved} saved` : "",
    gs.length ? `${gs.filter(c => c.picked === c.answer).length} of ${gs.length} guessed right` : "", qs.length ? `${qs.filter(c => c.right).length} of ${qs.length} remembered` : ""].filter(Boolean);
  box.innerHTML = `<div class="fd-kind">Round ${cp.id.slice(3)} done</div><h3>${esc(bits.join(" · "))}</h3>
    ${day.n ? `<p class="fd-sub">${day.n} cards today${day.streak > 1 ? ` · day ${day.streak} in a row` : ""}.</p>` : ""}
    ${top.length ? `<p class="fd-sub">Worth reading in full, by the time you spent on them:</p><div class="fd-rows">${top.map(([id]) => { const pp = FEED.cur.find(p => p.id === id); return pp ? feedSrc(pp, `data-f="read" data-id="${esc(id)}"`) : ""; }).join("")}</div>` : ""}
    <p class="fd-sub">A good place to stop. Or keep scrolling: the next round is below.</p>
    <div class="fd-acts end"><button type="button" class="fd-b" data-f="ins">What holds your attention</button><button type="button" class="fd-b" data-f="close">Back to the library</button></div>
    ${FEED.queue.length ? `<p class="fd-sub small">${FEED.queue.length} papers still get new cards${FEED.busy ? "; preparing some now…" : "."}</p>${FEED.busy || !S.sample ? "" : `<button type="button" class="fd-b ghost" data-f="prep">Prepare all of them now</button>`}` : ""}`;
}
/* ---- what the feed has learned about you, shown plainly ---- */
function feedInsights() {
  const s = feedStats(), old = FEED.el.querySelector(".fd-ins"); if (old) old.remove();
  const rowsOf = (pre, names) => Object.entries(s.arms).filter(([k, a]) => k.startsWith(pre) && a[1] >= 3).map(([k, a]) => ({ name: names(k.slice(pre.length)), mean: a[0] / a[1], n: a[1] })).sort((a, b) => b.mean - a.mean);
  const bars = rs => rs.map(r => `<div class="fd-bar"><span class="fd-bar-n">${esc(r.name)}</span><span class="fd-bar-t"><i style="width:${Math.round(r.mean * 100)}%"></i></span><span class="fd-bar-v">${Math.round(r.mean * 100)}<small> · ${r.n}</small></span></div>`).join("");
  const kinds = rowsOf("k:", k => FEED_KINDS[k] || k), styles = rowsOf("s:", k => FEED_STYLES[k] || k);
  const combos = Object.entries(s.arms).filter(([k, a]) => k.startsWith("ks:") && a[1] >= 5).map(([k, a]) => { const [kind, st] = k.slice(3).split("|"); return { name: `${FEED_KINDS[kind] || kind}: ${(FEED_STYLES[st] || st).toLowerCase()}`, mean: a[0] / a[1], n: a[1] }; }).sort((a, b) => b.mean - a.mean);
  const week = Object.entries(s.days).sort().slice(-7), wn = week.reduce((a, [, d]) => a + d[1], 0);
  const el = document.createElement("div"); el.className = "fd-ins";
  el.innerHTML = `<div class="fd-ins-in"><div class="fd-ins-top"><h3>What holds your attention</h3><button type="button" class="fd-x" data-f="ins-x" aria-label="Close">✕</button></div>
    <p class="fd-sub">${s.n ? `From ${s.n} cards since ${fmtDate(s.since)}${wn ? `, ${wn} in the last 7 days` : ""}.` : "Nothing measured yet."} Each card gets a score from 0 to 100: how much of it you read, and whether you opened the paper, saved it, asked for more or answered. The feed shows more of what scores high, and keeps trying the rest now and then. Kept on this device only.</p>
    ${s.n < 40 ? `<p class="fd-sub"><strong>Still learning.</strong> After about 40 cards these numbers start to mean something.</p>` : ""}
    ${s.n ? `<p class="fd-sub">You opened the paper from ${Math.round(s.opens / s.n * 100)}% of cards and saved ${Math.round(s.saves / s.n * 100)}%.</p>` : ""}
    ${kinds.length ? `<h4>Kinds of card</h4><p class="fd-sub small">Score · number of cards</p>${bars(kinds)}` : ""}
    ${styles.length ? `<h4>Ways of showing a card</h4>${bars(styles)}` : ""}
    ${combos.length ? `<h4>Best combinations</h4>${bars(combos.slice(0, 5))}` : ""}
    <div class="fd-acts end"><button type="button" class="fd-b" data-f="ins-copy">Copy the numbers</button><button type="button" class="fd-b ghost" data-f="ins-reset">Start learning afresh</button></div>
    <p class="fd-sub small">"Copy the numbers" puts them on the clipboard, to paste into a chat when you want the feed's card writing tuned.</p></div>`;
  FEED.el.appendChild(el);
}
async function feedInsightsCopy() {
  const s = feedStats(), P = feedPrefs();
  const out = { panelwiseFeedStats: 1, since: new Date(s.since).toISOString(), cards: s.n, opens: s.opens, saves: s.saves,
    arms: Object.fromEntries(Object.entries(s.arms).map(([k, a]) => [k, { score: +(a[0] / Math.max(1, a[1])).toFixed(3), n: a[1] }])),
    days: Object.fromEntries(Object.entries(s.days).map(([k, d]) => [k, { score: +(d[0] / Math.max(1, d[1])).toFixed(3), n: d[1] }])), kindWeights: P.w, streak: (P.day || {}).streak || 0 };
  try { await navigator.clipboard.writeText(JSON.stringify(out, null, 1)); toast("Numbers copied"); } catch { toast("Couldn't copy."); }
}
// a person's papers, in the library
function feedAuthor(name) {
  feedClose();
  L.tab = "papers"; L.field = "authors"; L.q = String(name || "").trim().split(/\s+/).pop(); L.status = "";
  S.view = "library"; render(); window.scrollTo(0, 0);
}

/* ---- into the paper and back ---- */
function feedHide() { if (!FEED.away) FEED.away = Date.now(); FEED.el.hidden = true; document.documentElement.classList.remove("fd-on"); }
function feedClose() {
  FEED.open = false; feedHide(); FEED.away = 0; FEED.left = Date.now();
  if (typeof PWZoomLock !== "undefined") PWZoomLock.set(false);
  feedDropPdfs(); FEED.imgs.clear();
  const cur = FEED.session[FEED.i];
  if (cur && cur.kind === "end") FEED.session = [];    // finished: a fresh start next time
  if (FEED.from === "library" && S.view !== "library") { S.view = "library"; render(); navScroll(NAV.tabY[L.tab]); }
}
function feedBack() { if (!FEED.open) return; if (FEED.away) { FEED.t0 += Date.now() - FEED.away; FEED.away = 0; } FEED.el.hidden = false; document.documentElement.classList.add("fd-on"); if (typeof PWZoomLock !== "undefined") PWZoomLock.set(true); feedOnScroll(true); }
async function feedOpenPaper(pp, then) {
  const file = fileForGroup(pp.g); if (!file) { toast("This paper isn't in your Papers folder."); return; }
  feedDropPdfs(); FEED.imgs.clear();
  feedHide();
  if (!S.paper || S.paper.id !== pp.id) await handleFile(file, pp.id);
  if (!S.paper || S.paper.id !== pp.id) { feedBack(); return; }
  if (then) await then(S.paper);
  else { await rmOpen(); RM.onClose = feedBack; }
}
// in reading mode: find the quoted words (or their first part), go to that page and mark them
function feedJump(quote) {
  const q = (quote || "").trim(); if (!q || typeof rmFind !== "function") return;
  for (const probe of [q, q.split(/\s+/).slice(0, 6).join(" ")]) {
    const el = [...RM.flow.querySelectorAll("p")].find(p => p.textContent.toLowerCase().includes(probe.toLowerCase()));
    if (!el) continue;
    const at = el.textContent.toLowerCase().indexOf(probe.toLowerCase());
    const r = rmTextRange(el, at, at + probe.length); if (!r) continue;
    const rect = r.getClientRects()[0] || r.getBoundingClientRect();
    rmGo(Math.max(0, Math.floor((rect.left - RM.flow.getBoundingClientRect().left) / RM.step)), true); rmSave();
    rmFlash(rmWrap(el, at, at + probe.length, () => { const m = document.createElement("mark"); m.className = "rdm-found"; return m; }));
    break;
  }
}
// where a paper's main finding is stated (for the rows on people, field and summary cards)
function feedQuoteOf(id) { const d = FEED.docs.get(id), c = d && d.cards.find(x => x.kind === "finding" && x.quote); return c ? c.quote : ""; }
async function feedReadAt(pp, quote) { await feedOpenPaper(pp, async () => { await rmOpen(); RM.onClose = feedBack; feedJump(quote); }); }
async function feedOpenAt(i) {
  const c = FEED.session[i]; if (!c || !c.pp) return;
  await feedOpenPaper(c.pp, async P => {
    if (c.kind === "figure") {
      const f = P.figures.find(x => x.n === c.fig);
      if (f) { fvOpenFig(f, c.panel || null, feedBack); return; }
    }
    await rmOpen(); RM.onClose = feedBack;
    feedJump(c.quote);
  });
}
