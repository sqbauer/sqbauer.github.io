"use strict";
/* ---------- theories and working hypotheses in a topic ----------
   Part of the topic overview (library.js, synthTopic). Claude gets, per paper, the sentences in which its authors
   state or weigh an idea (picked here, on this device, from the abstract, introduction and discussion), and writes
   a "Theories and working hypotheses" section. That section is ordinary Markdown inside the saved overview, so
   nothing new is stored; here it is shown as one card per theory, with the papers behind it as links. */
const TH_HEAD = "Theories and working hypotheses";
const TH_CUE = /\b(hypothes[ie]\w*|theor(?:y|ies|etical\w*)|framework|models? (?:of|in which|that|predicts?|proposes?|posits?)|internal models?|we (?:propose|suggest|argue|posit|speculate|conclude)|(?:has|have) been (?:proposed|suggested|argued|hypothesi[sz]ed)|(?:proposed|thought|believed|postulated) (?:to|that)|according to|consistent with|inconsistent with|in contrast (?:to|with)|contradicts?|challenges?|argues? (?:for|against|that)|support(?:s|ing)? (?:the|a|an) (?:idea|view|notion|hypothesis|model|theory)|alternative(?:ly)?|debated?|controvers\w+|long[- ]standing|prevailing|classical(?:ly)? view)\b/gi;

// the sentences that state a position, in reading order, within a budget of characters
function thPassages(raw, budget) {
  if (!raw) return "";
  const secs = raw.sections || {}, cand = [];
  const add = (sec, w, paras) => (paras || []).forEach((p, pi) => askSentences(askClean(p)).forEach((s, si) => {
    if (s.length < 40 || s.length > 900) return;
    const hits = new Set((s.match(TH_CUE) || []).map(x => x.toLowerCase())).size;
    if (hits) cand.push({ sec, k: cand.length, score: hits * w + (/\bwe\b|\bour\b/i.test(s) ? 0.6 : 0) + (/hypothes|theor/i.test(s) ? 0.8 : 0), s, pi, si });
  }));
  add("Introduction", 1, (secs.intro || []).length ? secs.intro : secs.other);
  add("Discussion", 1.2, secs.discussion);
  const abs = askClean(raw.abstract).slice(0, Math.min(1600, Math.floor(budget / 2)));
  let left = budget - abs.length; const keep = [];
  for (const c of [...cand].sort((a, b) => b.score - a.score || a.k - b.k)) { if (c.s.length + 2 > left) continue; keep.push(c); left -= c.s.length + 2; }
  keep.sort((a, b) => a.k - b.k);
  const of = sec => keep.filter(c => c.sec === sec).map(c => c.s).join(" … ");
  return [abs && "Abstract: " + abs, of("Introduction") && "Introduction: " + of("Introduction"), of("Discussion") && "Discussion: " + of("Discussion")].filter(Boolean).join("\n");
}

// "Smith 2019", the way a paper is cited in the section; the last author stands for the group
const thSurname = a => String(a || "").trim().split(/\s+/).pop();
function thWho(r, g) {
  const au = ((r.authors || []).length ? r.authors : (g && g.authors) || []), guess = guessFromName(r.name || "");
  const year = r.year || (g && g.year) || guess.year || "";
  const first = thSurname(au[0]) || (guess.label.match(/^[\p{L}'’-]+/u) || [""])[0];
  return { first, year: String(year), cite: [first, year].filter(Boolean).join(" ") || "untitled", group: au.length > 1 ? thSurname(au[au.length - 1]) : "" };
}

// the text of each paper: from this device's text cache, else read once from the PDF (then cached). Map id -> raw
async function thTexts(ps, onStep) {
  const by = new Map(buildGroups().flatMap(g => [[g.id, g], ...g.members.map(m => [m.id, g])])), out = new Map();
  let k = 0;
  for (const r of ps) {
    onStep(++k, ps.length);
    const g = by.get(r.id), file = g && fileForGroup(g); if (!file) continue;
    let t;
    try {
      const raw = await Promise.race([pwPaperText(file), new Promise((_, rej) => { t = setTimeout(() => rej(new Error("too slow")), 30000); })]);
      if (raw) out.set(r.id, raw);
    } catch (e) { PW.log.error("topic text", e); }
    finally { clearTimeout(t); }
  }
  return out;
}

const TH_PROMPT = `Under "## ${TH_HEAD}", show how this field thinks: which theories, models or working hypotheses these papers advocate, test or argue against. For each (at most 6, the most widely held first) write exactly these lines, and leave out a line that would be empty:
### Name of the theory (the name the papers use; if they give it none, a short descriptive name ending in "(our label)")
Idea: 2 or 3 plain sentences: what people mean by it and what it predicts.
Put forward by: the papers whose authors argue for it themselves
Evidence fits: papers whose results support it although the authors don't argue for it
Argues against: papers that argue against it or whose results conflict with it
Groups: labs behind it, by senior author, only where at least one paper above is theirs
Contrast: one sentence on how it differs from its rival here, or what result would tell them apart
In the three paper lines cite every paper as its number and name, copied exactly, separated by semicolons: [1] Smith 2019; [4] Jones 2021. You may add a few words in brackets after a paper.
Then "### Where the field stands": 2 or 3 sentences on what is broadly shared, what splits the papers, and which papers take no position.
Mentioning a theory in the introduction is not advocating it: use "Put forward by" only when the authors argue for it. "The field" means only these papers. A methods paper or a purely descriptive one belongs to no theory. If the papers don't advocate any identifiable theory, write one sentence saying so, with no ### headings. Name papers whose text wasn't available, since their position can't be judged.`;

/* ---- showing it ---- */
// the overview split in two: the theories section, and everything else
function thSplit(text) {
  const lines = String(text || "").replace(/\r/g, "").split("\n"), rest = [], th = []; let on = false, found = false;
  for (const ln of lines) {
    const h = ln.match(/^(#{1,2})\s+(.*)/);
    if (h) { on = /^\W*theories\b/i.test(h[2]); if (on) { found = true; continue; } }
    (on ? th : rest).push(ln);
  }
  return { rest: rest.join("\n"), theories: found ? th.join("\n").trim() : null };
}
const TH_LINES = [["idea", /^idea$/i, ""], ["pro", /^put forward by$/i, "Put forward by"], ["fits", /^evidence fits$/i, "Evidence fits"], ["con", /^argues? against$/i, "Argues against"], ["groups", /^groups?$/i, "Groups"], ["contrast", /^contrast$/i, "What sets it apart"]];
function thParse(sec) {
  const intro = [], items = []; let cur = null, last = null;
  for (const raw of String(sec || "").split("\n")) {
    const h = raw.match(/^#{3,6}\s+(.*)/);
    if (h) { cur = { name: h[1].replace(/\*\*/g, "").trim(), f: {}, text: [] }; items.push(cur); last = null; continue; }
    if (!raw.trim()) continue;
    if (!cur) { intro.push(raw); continue; }
    const m = raw.match(/^\s*(?:[-*•]\s+)?(?:\*\*)?([A-Za-z ]{4,16}?)(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.*)$/), d = m && TH_LINES.find(x => x[1].test(m[1].trim()));
    if (d) { last = d[0]; cur.f[last] = m[2].trim(); }
    else if (last) cur.f[last] = (cur.f[last] + " " + raw.trim().replace(/^[-*•]\s+/, "")).trim();
    else cur.text.push(raw);
  }
  return { intro: intro.join("\n"), items };
}
const thNorm = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
// "[3] Smith 2019" as a link. Papers may have joined or left the topic since the overview was written, which shifts
// the numbers, so the name and year decide which paper it is; a citation that fits no paper stays plain text.
function thLink(text, who) {
  const re = /\[(\d+)\]\s+([\p{L}][\p{L}'’-]*)(?:\s+(?:et al\.?,?|(?:&|and)\s+[\p{L}'’-]+))?\s+(\d{4})/gu;
  let out = "", at = 0;
  for (const m of String(text).matchAll(re)) {
    const fits = w => w && thNorm(w.first) === thNorm(m[2]) && w.year === m[3];
    const near = who[+m[1] - 1], same = who.filter(fits), w = fits(near) ? near : same.length === 1 ? same[0] : null;
    out += esc(text.slice(at, m.index)) + (w ? `<button type="button" class="linkbtn" data-paperfrom="${esc(w.id)}" title="${esc(w.title)}">${esc(m[2] + " " + m[3])}</button>` : esc(m[2] + " " + m[3]));
    at = m.index + m[0].length;
  }
  return out + esc(String(text).slice(at));
}
function theoriesHTML(sec, ps) {
  const by = new Map(buildGroups().map(g => [g.id, g])), who = ps.map(r => ({ id: r.id, title: r.title || "", ...thWho(r, by.get(r.id)) }));
  const { intro, items } = thParse(sec);
  return (intro ? md(intro) : "") + items.map(t => {
    const own = /\s*\((?:our|panelwise'?s?|claude'?s?) label\)\s*$/i, name = t.name.replace(own, "");
    if (!Object.keys(t.f).length) return `<div class="th-stand"><h4>${esc(name)}</h4>${md(t.text.join("\n"))}</div>`;
    const rows = TH_LINES.slice(1).filter(([k]) => t.f[k] && !/^(none|n\/a|-|—)\.?$/i.test(t.f[k])).map(([k, , label]) => `<div class="th-row th-${k}"><dt>${label}</dt><dd>${thLink(t.f[k], who)}</dd></div>`).join("");
    return `<article class="th-card"><h4>${esc(name)}${own.test(t.name) ? ` <span class="pill" title="The papers don't give this idea a name; Claude did">no set name</span>` : ""}</h4>${t.f.idea ? `<p>${thLink(t.f.idea, who)}</p>` : ""}${t.text.length ? md(t.text.join("\n")) : ""}${rows ? `<dl>${rows}</dl>` : ""}</article>`;
  }).join("");
}
// fills the theories box and the overview box from the overview text (also while it is being written)
function topicPaint(text, ps) {
  const { rest, theories } = thSplit(text), a = $("#synthBox"), b = $("#theoryBox");
  if (a) a.innerHTML = md(rest);
  if (b && theories !== null) b.innerHTML = theoriesHTML(theories, ps);
}
function theoryBoxHTML(tv, ps) {
  const th = tv.synthesis ? thSplit(tv.synthesis).theories : null;
  return `<div class="box" style="margin-top:18px"><h3><span>${TH_HEAD}</span></h3><div id="theoryBox" class="synth theories">${th !== null ? theoriesHTML(th, ps)
    : `<p class="note">${tv.synthesis ? "This overview was written before theories were part of it. Rewrite the overview to see" : "Written together with the overview:"} which theories these papers put forward, what is meant by them, and which papers and groups are for or against.</p>`}</div></div>`;
}
if (typeof module !== "undefined") module.exports = { thPassages, thSplit, thParse, thLink };
