"use strict";
/* ---------- reading status: what you mean to do with each paper ----------
   To read, Reading, Read, Skimmed or Set aside, set by you (the progress pill still shows how far you got).
   It works for papers you haven't opened yet: each status is its own small saved document ("st~<paper>"),
   so it syncs on its own and never touches the paper's saved work. Set it in the paper's More menu, on its
   saved-work page, with a right-click on the library row (Mac) or by pressing and holding it (iPhone); filter the
   library by it. New papers have no status until you give them one. */
const STATUS_NAMES = { toread: "To read", reading: "Reading", read: "Read", skimmed: "Skimmed", aside: "Set aside" };
const stKey = id => "st~" + keyOf(id).slice(2);
const statusOf = id => (D.status && D.status.get(id) || {}).s || (recOf(id) || {}).status || "";
function setStatus(id, s) {
  D.status = D.status || new Map();
  const k = stKey(id);
  if (!s) { D.status.delete(id); if (D.col) enqueue(k, () => D.col.doc(k).delete()); }
  else { const v = { kind: "status", id, s, at: Date.now() }; D.status.set(id, v); if (D.col) enqueue(k, () => D.col.doc(k).set(v)); }
  if (typeof BG_MEMO !== "undefined") BG_MEMO = null;
  toast(s ? `Marked “${STATUS_NAMES[s]}”` : "Status cleared");
  if (S.view === "library") renderLibList(); else if (S.view === "record") renderRecord(); else render();
}
/* favourites: a star on any paper, opened or not. Like the status, each is its own small saved document
   ("fv~<paper>"), so it syncs on its own and never touches the paper's saved work. */
const favKey = id => "fv~" + keyOf(id).slice(2);
const isFav = id => !!(D.fav && D.fav.has(id));
function toggleFav(id) {
  D.fav = D.fav || new Map();
  const k = favKey(id), on = !isFav(id);
  if (!on) { D.fav.delete(id); if (D.col) enqueue(k, () => D.col.doc(k).delete()); }
  else { const v = { kind: "fav", id, at: Date.now(), updated: Date.now() }; D.fav.set(id, v); if (D.col) enqueue(k, () => D.col.doc(k).set(v)); }
  if (typeof BG_MEMO !== "undefined") BG_MEMO = null;
  toast(on ? "Added to favourites" : "Removed from favourites");
  if (S.view === "library") renderLibList(); else if (S.view === "record") renderRecord(); else render();
}
const STAR = on => `<svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M12 3.2l2.7 5.6 6.1.8-4.5 4.2 1.1 6-5.4-2.9-5.4 2.9 1.1-6-4.5-4.2 6.1-.8z" fill="${on ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
// the star button (a span in library rows, which are buttons themselves)
const favBtn = (id, tag = "button") => { const on = isFav(id); return `<${tag} ${tag === "button" ? 'type="button"' : 'role="button" tabindex="0"'} class="favbtn ${on ? "on" : ""}" data-fav="${esc(id)}" aria-pressed="${on}" aria-label="${on ? "Remove from favourites" : "Add to favourites"}" title="${on ? "Remove from favourites" : "Add to favourites"}">${STAR(on)}</${tag}>`; };
// capture phase: a star inside a library row must not open the paper
document.addEventListener("click", e => {
  const b = e.target.closest && e.target.closest("[data-fav]"); if (!b) return;
  e.preventDefault(); e.stopPropagation(); toggleFav(b.dataset.fav);
}, true);
document.addEventListener("keydown", e => {
  if ((e.key === "Enter" || e.key === " ") && e.target.dataset && e.target.dataset.fav) { e.preventDefault(); e.stopPropagation(); toggleFav(e.target.dataset.fav); }
}, true);
const statusPill = id => { const s = statusOf(id); return s ? `<span class="pill st-${s}">${STATUS_NAMES[s]}</span>` : ""; };
// menu items for openMenu(): one per status, the current one ticked, plus Clear
function statusItems(id) {
  const cur = statusOf(id);
  return [...Object.entries(STATUS_NAMES).map(([k, l]) => ({ label: (cur === k ? "✓ " : "") + l, run: () => setStatus(id, cur === k ? "" : k) })),
    ...(cur ? [{ label: "Clear status", run: () => setStatus(id, "") }] : []),
    { label: isFav(id) ? "★ Remove from favourites" : "☆ Add to favourites", run: () => toggleFav(id) }];
}
function statusSelectHTML(id) {
  const cur = statusOf(id);
  return `<label class="st-sel">Status <select data-status-for="${esc(id)}" aria-label="Reading status"><option value="">None</option>${Object.entries(STATUS_NAMES).map(([k, l]) => `<option value="${k}" ${cur === k ? "selected" : ""}>${l}</option>`).join("")}</select></label>`;
}
document.addEventListener("change", e => { const id = e.target.dataset && e.target.dataset.statusFor; if (id) setStatus(id, e.target.value); });
// the Mac: right-click a paper in the library
document.addEventListener("contextmenu", e => {
  const row = e.target.closest && e.target.closest("#libList .row[data-open], #libList .row[data-record]"); if (!row) return;
  const id = row.dataset.record || (libItems().find(x => x.key === row.dataset.open) || {}).id; if (!id) return;
  e.preventDefault(); openMenu(row.querySelector(".rowmenu") || row, paperItems(id));
});
// the iPhone: press and hold a paper in the library for the same menu
{
  let timer = null, held = false, x0 = 0, y0 = 0;
  const rowOf = t => t.closest && t.closest("#libList .row[data-open], #libList .row[data-record]");
  document.addEventListener("touchstart", e => {
    const row = rowOf(e.target); if (!row || e.touches.length !== 1 || e.target.closest("[data-fav], [data-rowmenu]")) return;
    held = false; x0 = e.touches[0].clientX; y0 = e.touches[0].clientY;
    timer = setTimeout(() => {
      timer = null;
      const id = row.dataset.record || (libItems().find(x => x.key === row.dataset.open) || {}).id; if (!id) return;
      held = true; openMenu(row, paperItems(id));
    }, 550);
  }, { passive: true });
  const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };
  document.addEventListener("touchmove", e => { if (timer && Math.hypot(e.touches[0].clientX - x0, e.touches[0].clientY - y0) > 10) cancel(); }, { passive: true });
  document.addEventListener("touchend", cancel, { passive: true });
  document.addEventListener("touchcancel", cancel, { passive: true });
  // the tap that ends a hold must not also open the paper
  document.addEventListener("click", e => { if (held && rowOf(e.target)) { held = false; e.preventDefault(); e.stopPropagation(); } }, true);
}
