"use strict";
/* ---------- events ---------- */
document.addEventListener("click", e => {
  // the end of a drag that selected text to highlight is not a tap on that sentence (which would pin its panel)
  if (e.target.closest && e.target.closest(".hlp") && !getSelection().isCollapsed) return;
  const t = e.target.closest("button, .seg, .sent.has, [data-record]"); if (!t) return;
  if (t.dataset.open) { openFromLibrary(t.dataset.open); return; }
  if (t.dataset.untag) {
    const P = S.paper, tag = t.dataset.untag;
    setTags(P, (P.tags || []).filter(x => x !== tag));
    toastUndo(`Removed from “${tag}”.`, () => setTags(P, [...(P.tags || []), tag]), null);
    return;
  }
  if (t.dataset.ltab) { S.view = "library"; L.tab = t.dataset.ltab; render(); return; }
  if (t.dataset.topic) { S.topic = t.dataset.topic; S.view = "topic"; render(); window.scrollTo(0, 0); return; }
  if (t.dataset.record) { openRecord(t.dataset.record); return; }
  if (t.dataset.delnote) {
    const P = S.paper; if (!P) return;
    const id = t.dataset.delnote, note = P.notes.find(n => n._id === id); if (!note) return;
    // deleted at once (so closing the app can't lose it); Undo writes it back
    P.notes = P.notes.filter(n => n !== note); delChild(P, "notes", id); persistPaper(P); render();
    toastUndo("Note deleted.", () => {
      P.notes = [...P.notes, note].sort((a, b) => (a.at || 0) - (b.at || 0)); restoreChild(P.id, "notes", note); persistPaper(P);
      if (S.paper === P) render();
    }, null);
    return;
  }
  if (t.dataset.savemsg !== undefined) { saveMsg(+t.dataset.savemsg); return; }
  if (t.dataset.grade) { gradeCard(+t.dataset.grade); return; }
  if (t.dataset.folder !== undefined) { L.folderSel = t.dataset.folder; renderLibrary(); return; }
  if (t.matches(".step")) { S.view = t.dataset.view; render(); window.scrollTo(0, 0); viewFocus(); return; }
  if (t.dataset.go) { S.view = t.dataset.go; render(); window.scrollTo(0, 0); viewFocus(); return; }
  if (t.dataset.figIdx !== undefined) { S.figIdx = +t.dataset.figIdx; S.view = "figures"; S.hover = null; S.textHover = null; render(); window.scrollTo(0, 0); viewFocus(); return; }
  if (t.matches(".ref")) { e.stopPropagation(); goFigure(+t.dataset.fig, t.dataset.panel || null); if (t.closest("#chat") && innerWidth <= 1100) setChat(false); return; }
  if (t.dataset.cardsel !== undefined) { cardSelect(t.dataset.cardsel === "new" ? "new" : +t.dataset.cardsel); return; }
  if (t.dataset.carddel !== undefined) { deleteCard(+t.dataset.carddel); return; }
  if (t.matches(".hot, .pchip")) { pin(t.dataset.panel); return; }
  if (t.matches(".seg")) { const l = (t.dataset.letters || "")[0]; if (l) pin(l, false); return; }
  if (t.matches(".sent.has")) { const f = S.paper.figures[S.figIdx]; const ks = t.dataset.k.split(" ").filter(k => parseInt(k) === f.n && !k.endsWith("*")); if (ks.length) pin(ks[0].replace(/^\d+/, ""), false); return; }
  const act = t.dataset.act;
  if (act === "feed") feedOpen();
  else if (act === "lsearch") lsOpen();
  else if (act === "primer") genPrimer(false);
  else if (act === "primer-redo") genPrimer(true);
  else if (act === "check") checkRestate();
  else if (act === "reveal") { S.paper.revealed = true; saveCache(); render(); }
  else if (act === "brief") genBrief(S.paper.figures[S.figIdx]);
  else if (act === "stats") genStats(S.paper.figures[S.figIdx]);
  else if (act === "unpin") { S.pinned = null; applyHL(); }
  else if (act === "outlines") { S.outlines = !S.outlines; render(); }
  else if (act === "redetect") prepareFigure(S.paper.figures[S.figIdx], true);
  else if (act === "openchat") setChat(true);
  else if (act === "pickdir") pickFolderAction();
  else if (["key-test", "key-remove", "rescan", "export", "import", "sync-now", "copylog", "upd-check", "upd-install", "upd-tokdel"].includes(act)) settingsAction(act).catch(e => { console.warn(e); toast("That didn't work" + (e && e.message ? `: ${e.message}` : "."), 6000); });
  else if (act === "pickfile") $("#fileIn").click();
  else if (act === "tosettings") { S.view = "settings"; render(); window.scrollTo(0, 0); }
  else if (act === "tostart") { S.view = "upload"; render(); window.scrollTo(0, 0); }
  else if (act === "demo") openPaper(DEMO);
  else if (act === "addtag") { S.tagEdit = true; renderTags(); }
  else if (act === "openpdf") { if (S.paper) openOriginalPdf(S.paper); }
  else if (act === "disccheck") checkDiscussion();
  else if (act === "discreveal") { const v = ($("#discIn")?.value || "").trim(); discSave(S.paper, { ...(v ? { take: v } : {}), revealed: true }); render(); if (!S.paper.disc.guide && S.sample) discGuide(S.paper); }
  else if (act === "discguide") discGuide(S.paper);
  else if (act === "savecard") saveCard();
  else if (act === "figcard") cardFromFigure();
  else if (act === "teachdue") teachOverview();
  else if (act === "checkcard") checkCard();
  else if (act === "review") startReview(false);
  else if (act === "cards") { S.view = "cards"; CB.open = -1; render(); window.scrollTo(0, 0); }
  else if (act === "practice") startReview(true);
  else if (act === "reveal-card") { S.rv.typed = $("#rvIn")?.value || ""; S.rv.shown = true; renderReview(); }
  else if (act === "addnote") addNote(t.dataset.fig ? +t.dataset.fig : null);
  else if (act === "synth") synthTopic(S.topic);
  else if (act === "tolib") { S.view = "library"; render(); window.scrollTo(0, 0); }
  else if (act === "openrec") openPaperFrom(S.recId);
  else if (act === "sug") sendChat(t.dataset.q);
});
const PW_TOUCH = matchMedia("(hover: none)").matches; // phone: taps pin panels; no hover highlight
document.addEventListener("mouseover", e => {
  if (S.view !== "figures" || PW_TOUCH) return;
  const p = e.target.closest(".hot, .pchip, .seg");
  const s = e.target.closest(".sent.has");
  const nh = p ? (p.dataset.panel || (p.dataset.letters || "")[0] || null) : null;
  let nt = null;
  if (s) { const f = S.paper.figures[S.figIdx]; nt = s.dataset.k.split(" ").filter(k => parseInt(k) === f.n && !k.endsWith("*")).map(k => k.replace(/^\d+/, "")); }
  if (nh !== S.hover || JSON.stringify(nt) !== JSON.stringify(S.textHover)) { S.hover = nh; S.textHover = nt; applyHL(); }
});
document.addEventListener("input", e => {
  if (e.target.id === "cFind") updateWC();
  if (e.target.id === "cFig" && S.paper) { const f = S.paper.figures.find(x => x.n === +e.target.value); const sel = $("#cPanel"); if (sel) sel.innerHTML = `<option value="">Whole figure</option>` + (f?.letters || []).map(l => `<option>${esc(l)}</option>`).join(""); } if (e.target.id === "restate" && S.paper) S.paper.restate = e.target.value; if (e.target.id === "libQ") { L.q = e.target.value; clearTimeout(L.qT); L.qT = setTimeout(renderLibList, 120); } if (e.target.id === "nbQ") { L.nbq = e.target.value; clearTimeout(L.nbt); L.nbt = setTimeout(renderNotebook, 200); } });
document.addEventListener("keydown", e => {
  if (S.view === "review" && S.rv && S.rv.i < S.rv.q.length) {
    const typing = e.target.id === "rvIn";
    if (!S.rv.shown && e.key === " " && !typing) { e.preventDefault(); S.rv.typed = ""; S.rv.shown = true; renderReview(); return; }
    if (!S.rv.shown && e.key === "Enter" && typing && !e.shiftKey) { e.preventDefault(); S.rv.typed = e.target.value; S.rv.shown = true; renderReview(); return; }
    if (S.rv.shown && /^[1-4]$/.test(e.key)) { e.preventDefault(); gradeCard(+e.key); return; }
  }
  if (e.target.id === "tagIn") {
    if (e.key === "Enter") { e.preventDefault(); const v = e.target.value.trim(); S.tagEdit = false; if (v) setTags(S.paper, [...(S.paper.tags || []), v]); else renderTags(); }
    if (e.key === "Escape") { S.tagEdit = false; renderTags(); }
  }
  if (e.key === "Enter" && e.target.matches("[data-record]")) e.target.click();
});
document.addEventListener("focusout", e => { if (e.target.id === "tagIn" && !e.target.value.trim()) setTimeout(() => { if (S.tagEdit && document.activeElement?.id !== "tagIn") { S.tagEdit = false; renderTags(); } }, 150); });
document.addEventListener("change", e => { if (e.target.id === "libStatus") { L.status = e.target.value; renderLibList(); } if (e.target.id === "libSort") { L.sort = e.target.value; renderLibList(); } if (e.target.id === "libField") { L.field = e.target.value; const i = $("#libQ"); if (i) i.placeholder = L.field === "authors" ? "Author name, e.g. Romano" : `Search ${L.meta.items.length ? L.meta.items.length + " papers" : "papers"} by title, author or topic`; renderLibList(); } });
$("#dirIn").onchange = e => { const fs = e.target.files; if (fs && fs.length) onFolderPicked(fs); e.target.value = ""; };
const toLibrary = () => { S.backTo = null; if (PW.single) { S.view = "upload"; render(); window.scrollTo(0, 0); return; } S.view = "library"; render(); window.scrollTo(0, 0); runMetaQueue(); };
$("#brandBtn").onclick = toLibrary; $("#libBtn").onclick = toLibrary;
$("#openBtn").onclick = () => $("#fileIn").click();
$("#fileIn").onchange = e => { const f = e.target.files[0]; e.target.value = ""; if (f) handleFile(f); };
let dragN = 0;
addEventListener("dragenter", e => { if ([...(e.dataTransfer?.types || [])].includes("Files")) { dragN++; $("#drop").hidden = false; } });
addEventListener("dragleave", () => { dragN = Math.max(0, dragN - 1); if (!dragN) $("#drop").hidden = true; });
addEventListener("dragover", e => e.preventDefault());
addEventListener("drop", e => { e.preventDefault(); dragN = 0; $("#drop").hidden = true; const f = e.dataTransfer?.files?.[0]; if (f) handleFile(f); });
addEventListener("keydown", e => {
  if (S.view !== "figures" || /TEXTAREA|INPUT|SELECT/.test(document.activeElement?.tagName)) return;
  // a sheet or overlay on top (reading mode, author, enlarged figure, brain sections, card, shortcuts): its own keys
  const top = document.documentElement.classList;
  if (["rdm-open", "au-open", "fv-open", "brain-open", "cb-open", "reg-open", "keys-open"].some(c => top.contains(c))) return;
  if (e.key === "ArrowRight" && S.figIdx < S.paper.figures.length - 1) { S.figIdx++; S.pinned = null; render(); }
  if (e.key === "ArrowLeft" && S.figIdx > 0) { S.figIdx--; S.pinned = null; render(); }
  if (e.key === "Escape" && S.pinned) { S.pinned = null; applyHL(); }
});


/* ---- the Mac app (an iPad app run by macOS): releasing the mouse after selecting text in a box drops the selection
   and sends the cursor to the end of the text. Put the selection back. It is only restored when nothing was pressed
   or typed since it was made, so a click or a key that really moves the cursor to the end still does. ---- */
if (PW.native && !window.pwDesktop) {
  const K = { el: null, s: 0, e: 0, busy: false };
  const box = () => { const a = document.activeElement; return a && (a.tagName === "TEXTAREA" || (a.tagName === "INPUT" && /^(text|search|)$/.test(a.type))) ? a : null; };
  const forget = () => { K.el = null; };
  for (const ev of ["mousedown", "pointerdown", "touchstart", "keydown", "input"]) document.addEventListener(ev, forget, true);
  const look = () => {
    const el = box(); if (!el || K.busy) return;
    let s, e; try { s = el.selectionStart; e = el.selectionEnd; } catch { return; }
    if (s !== e) { K.el = el; K.s = s; K.e = e; return; }
    if (K.el === el && s === el.value.length && K.e <= el.value.length && !(K.s === 0 && K.e === 0)) {
      const k = { ...K }; K.el = null; K.busy = true;
      try { el.setSelectionRange(k.s, k.e); } catch {}
      setTimeout(() => { K.busy = false; }, 0);
    } else K.el = null;
  };
  document.addEventListener("selectionchange", look);
  document.addEventListener("select", look, true);
  document.addEventListener("mouseup", () => setTimeout(look, 0), true);
  document.addEventListener("click", () => setTimeout(look, 0), true);
}
