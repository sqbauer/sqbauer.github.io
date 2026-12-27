"use strict";
/* ---------- highlights in the step view (Background, a figure's text, Discussion) ----------
   The same highlights as reading mode: "marks" on the paper (the sentence's text, the start of its paragraph, a
   colour), so one made in either place shows in both and syncs to the other device. Select text (drag, or
   long-press on a phone): a small bar with the four colours appears, and every sentence the selection touches is
   highlighted whole. Paragraphs that take highlights carry class "hlp". */
const HL_COLORS = [["y", "Yellow"], ["g", "Green"], ["p", "Pink"], ["b", "Blue"]];
const HL = { bar: null, sel: null, t: 0 };

// a paragraph's own text (the figure text puts a section label in front of it) and its sentences, with offsets
function hlParaText(p) { const ss = p.querySelectorAll(".sent"); return ss.length ? [...ss].map(s => s.textContent).join(" ") : p.textContent; }
function hlSentences(p) {
  const full = p.textContent, ss = p.querySelectorAll(".sent"), out = [];
  const parts = ss.length ? [...ss].map(s => s.textContent) : splitSentences(full);
  let from = 0;
  for (const s of parts) {
    const t = s.trim(); if (!t) continue;
    const i = full.indexOf(t, from); if (i < 0) continue;
    out.push({ text: t, a: i, b: i + t.length }); from = i + t.length;
  }
  return out;
}
const hlOffset = (p, node, off) => { const r = document.createRange(); r.selectNodeContents(p); r.setEnd(node, off); return r.toString().length; };

// after each render: colour the highlighted sentences
function hlApply() {
  const P = S.paper; if (!P || !(P.marks || []).length) return;
  const paras = [...document.querySelectorAll("#main p.hlp")];
  for (const mk of P.marks) {
    if (!mk.text) continue;
    const alt = markText(P, mk.text);
    for (const p of paras) {
      let q = mk.text, i = p.textContent.indexOf(q); if (i < 0 && alt) i = p.textContent.indexOf(q = alt); if (i < 0) continue;
      rmWrap(p, i, i + q.length, () => { const m = document.createElement("mark"); m.className = "hl c-" + (mk.color || "y"); m.dataset.m = mk._id; return m; });
    }
  }
}

// the sentences the current selection touches, in highlightable paragraphs
function hlRead() {
  const s = getSelection(); if (!s || s.isCollapsed || !s.rangeCount) return null;
  const r = s.getRangeAt(0);
  const paras = [...document.querySelectorAll("#main p.hlp")].filter(p => r.intersectsNode(p)); if (!paras.length) return null;
  const hits = [];
  for (const p of paras) {
    const a = p.contains(r.startContainer) ? hlOffset(p, r.startContainer, r.startOffset) : 0;
    const b = p.contains(r.endContainer) ? hlOffset(p, r.endContainer, r.endOffset) : p.textContent.length;
    for (const st of hlSentences(p)) if (st.b > a && st.a < b && !hits.some(h => h.text === st.text)) hits.push({ text: st.text, para: hlParaText(p).slice(0, 80) });
  }
  return hits.length ? { hits, rect: r.getBoundingClientRect() } : null;
}
function hlHide() { if (HL.bar) HL.bar.hidden = true; HL.sel = null; }
function hlShow() {
  const P = S.paper, sel = P && hlRead(); if (!sel) { hlHide(); return; }
  HL.sel = sel;
  if (!HL.bar) {
    HL.bar = document.createElement("div"); HL.bar.className = "hlbar"; HL.bar.setAttribute("role", "toolbar"); HL.bar.setAttribute("aria-label", "Highlight");
    document.body.appendChild(HL.bar);
    HL.bar.addEventListener("mousedown", e => e.preventDefault());   // keep the selection while a colour is picked
    HL.bar.addEventListener("click", e => {
      const b = e.target.closest("button"); if (!b) return;
      if (b.dataset.hlc) hlSet(b.dataset.hlc); else if (b.dataset.hlx !== undefined) hlRemove(); else if (b.dataset.hlq !== undefined) hqFromStep();
    });
  }
  const marked = sel.hits.some(h => (P.marks || []).some(m => m.text === h.text));
  HL.bar.innerHTML = HL_COLORS.map(([c, n]) => `<button type="button" class="sw c-${c}" data-hlc="${c}" aria-label="Highlight ${n.toLowerCase()}" title="${n}"></button>`).join("")
    + (marked ? `<button type="button" class="hlx" data-hlx aria-label="Remove highlight" title="Remove highlight">Remove</button>` : "")
    + (hqCan(P) ? `<button type="button" class="hlx" data-hlq>${hqLabel(sel.hits.every(h => hqOn(P.id, h.text)))}</button>` : "");
  HL.bar.hidden = false;
  // above the selection; on a touch screen below it (the system's copy menu sits above)
  const w = HL.bar.offsetWidth, h = HL.bar.offsetHeight, r = sel.rect, touch = matchMedia("(hover: none)").matches;
  let top = touch ? r.bottom + 12 : r.top - h - 10;
  if (top < 8) top = r.bottom + 10;
  if (top + h > innerHeight - 8) top = Math.max(8, r.top - h - 10);
  HL.bar.style.top = top + "px";
  HL.bar.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + "px";
}
document.addEventListener("selectionchange", () => { clearTimeout(HL.t); HL.t = setTimeout(hlShow, 200); });
addEventListener("scroll", () => { if (HL.sel) hlShow(); }, { passive: true });

async function hlSet(color) {
  const P = S.paper, sel = HL.sel; if (!P || !sel) return;
  P.marks = P.marks || [];
  try {
    for (const h of sel.hits) {
      const ex = P.marks.find(m => m.text === h.text);
      if (ex && ex.color === color) continue;
      if (ex) { await delChild(P, "marks", ex._id); P.marks = P.marks.filter(m => m !== ex); }
      P.marks.push(await addChild(P, "marks", { text: h.text, para: h.para, color, ...(ex && ex.comment ? { comment: ex.comment } : {}) }));
    }
  } catch { toast("Couldn't save the highlight."); }
  getSelection().removeAllRanges(); hlHide(); render();
  if (P.demo) toast("Highlighted (example paper: not saved)");
}
async function hlRemove() {
  const P = S.paper, sel = HL.sel; if (!P || !sel) return;
  for (const h of sel.hits) {
    const ex = (P.marks || []).find(m => m.text === h.text); if (!ex) continue;
    await delChild(P, "marks", ex._id); P.marks = P.marks.filter(m => m !== ex);
  }
  getSelection().removeAllRanges(); hlHide(); render();
}
