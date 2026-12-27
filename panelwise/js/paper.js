"use strict";
/* ---------- paper model ---------- */
// The title to show: the library list reads it from the file's own details and is right more often than the largest
// text on page 1 (journals set pull quotes and names larger than the title).
function bestTitle(raw) {
  const own = libTitle(raw.title), it = L.meta.items.find(x => x.id === raw.id), li = libTitle(it && it.title), n = s => s.toLowerCase().replace(/[^\p{L}\d]/gu, "");
  if (li.length < 12 || !/^[^\p{Ll}]/u.test(li) || /^PII:/i.test(li)) return own || raw.title;
  return own.length >= 25 && own.length < li.length && n(li).startsWith(n(own)) ? own : li;
}
// text with its subheadings, for the step views (the reading mode sets them itself)
const withHeads = (P, sec, html) => (t, i) => (P.heads || []).filter(h => h.sec === sec && h.i === i).map(h => `<h5 class="subh">${esc(h.text)}</h5>`).join("") + html(t);
// a highlight made before subheadings were split off can start with one: the part that is still in the text
function markText(P, t) { const h = (P.heads || []).find(h => t.startsWith(h.text + " ")); return h ? t.slice(h.text.length + 1) : null; }
function buildPaper(raw) {
  const P = { ...raw };
  if (!raw.demo) P.title = bestTitle(raw);
  P.sections = { intro: [], results: [], discussion: [], methods: [], other: [], ...raw.sections };
  P.figures = raw.figures.map(f => {
    const L = splitLegend(f.legend);
    const letters = new Set(L.segs.flatMap(s => s.letters));
    (f.panels || []).forEach(p => letters.add(p.label));
    return { ...f, L, letters: [...letters].sort() };
  });
  P.paras = [];
  for (const [sec, list] of Object.entries(raw.sections)) {
    if (sec === "refs") continue;
    list.forEach(text => P.paras.push({ sec, text, keys: refKeys(text) }));
  }
  P.fullText = paperText(P);
  return P;
}
function paperText(P) {
  const name = SEC_NAMES;
  let t = `TITLE: ${P.title}\n\nABSTRACT:\n${P.abstract || ""}\n`;
  for (const k of ["intro", "results", "discussion", "methods", "other"]) if (P.sections[k] && P.sections[k].length) t += `\n${name[k].toUpperCase()}:\n` + P.sections[k].join("\n\n") + "\n";
  t += "\nFIGURE LEGENDS:\n" + P.figures.map(f => f.legend).join("\n\n");
  return t.slice(0, 190000);
}

