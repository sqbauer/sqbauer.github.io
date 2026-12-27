"use strict";
/* ---------- Plates: a paper's own figure as its picture ----------
   Drawn from the PDF when it is needed, one at a time, and kept in memory only (nothing is stored or synced).
   plateFill(root) looks for [data-plate="paperId|figure"] boxes, which have their final size from the start,
   so nothing moves when the picture arrives. A box that can't be drawn is taken away (its .has-plate parent too). */
const PLATE = { urls: new Map(), chain: Promise.resolve(), max: 14 };
const plateBox = (id, n, cls = "") => `<span class="plate ${cls}" data-plate="${esc(id)}|${esc(String(n || 1))}" aria-hidden="true">${PLATE.urls.has(id + "|" + (n || 1)) ? `<img src="${PLATE.urls.get(id + "|" + (n || 1))}" alt="">` : ""}</span>`;
function plateFill(root) {
  if (!root) return;
  for (const el of root.querySelectorAll("[data-plate]")) if (!el.firstChild) PLATE.seen.observe(el);
}
// drawn only once a box comes near the screen: a hundred cards must not open a hundred PDFs
PLATE.seen = new IntersectionObserver(list => { for (const x of list) if (x.isIntersecting) { PLATE.seen.unobserve(x.target); plateDraw(x.target); } }, { rootMargin: "300px" });
function plateDraw(el) {
  {
    PLATE.chain = PLATE.chain.then(async () => {
      if (!el.isConnected || el.firstChild) return;
      await new Promise(r => setTimeout(r, 60));                         // the page itself comes first
      const key = el.dataset.plate, at = key.lastIndexOf("|"), url = await plateURL(key.slice(0, at), +key.slice(at + 1)).catch(() => null);
      if (!el.isConnected) return;
      if (!url) { const p = el.closest(".has-plate"); if (p) p.classList.remove("has-plate"); (el.closest("[data-platewrap]") || el).remove(); return; }
      const im = new Image(); im.alt = ""; im.src = url; el.replaceChildren(im);
    });
  }
}
async function plateURL(id, n) {
  const key = id + "|" + n; if (PLATE.urls.has(key)) return PLATE.urls.get(key);
  const g = buildGroups().find(x => x.id === id || x.members.some(m => m.id === id)), file = g && fileForGroup(g);
  if (!file || file.size > 40e6) return null;                            // a phone has no memory to spare for a picture
  const raw = await pwPaperText(file), f = raw && (raw.figures || []).find(x => x.n === n) || (raw && raw.figures || [])[0]; if (!f) return null;
  const det = ((recOf(id) || {}).figs || {})[f.n] || null;
  const own = S.paper && S.paper.id === id && S.paper.doc, doc = own || await pwLoadDoc(file);
  try {
    const box = (det && det.box) || f.autoBox || { x: 0, y: 0, w: 1, h: 1 };
    const pg = await doc.getPage((det && det.page) || f.page), v = pg.getViewport({ scale: 1 }), rw = box.w * v.width, rh = box.h * v.height;
    const scale = Math.min(900 / Math.max(rw, rh), 4), cv = document.createElement("canvas");
    cv.width = Math.max(20, Math.round(rw * scale)); cv.height = Math.max(20, Math.round(rh * scale));
    const ctx = cv.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height);
    await pg.render({ canvasContext: ctx, viewport: pg.getViewport({ scale, offsetX: -box.x * v.width * scale, offsetY: -box.y * v.height * scale }) }).promise;
    const url = cv.toDataURL("image/jpeg", .82); cv.width = cv.height = 0;
    PLATE.urls.set(key, url); while (PLATE.urls.size > PLATE.max) PLATE.urls.delete(PLATE.urls.keys().next().value);
    return url;
  } finally { if (!own) { try { doc.destroy(); } catch {} } }
}

// the figure step's list of panels (panelCard in render.js): choosing one selects it on the figure, in the legend and the text
document.addEventListener("click", e => { const b = e.target.closest && e.target.closest("[data-pi]"); if (b) { pin(b.dataset.pi); $("#pcard [data-pstep=\"1\"]")?.focus({ preventScroll: true }); } });
document.addEventListener("mouseover", e => {
  const b = e.target.closest && e.target.closest("[data-pi]"), on = b ? b.dataset.pi : null; if (S.view !== "figures" || (!b && !PLATE.hov)) return;
  if (PLATE.hov === on) return; PLATE.hov = on; S.hover = on; applyHL();
});
