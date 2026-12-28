"use strict";
/* ---------- things to do with a paper from a list, without opening it ----------
   One menu (the ⋯ on a library row, right-click, or press and hold) and one topic picker, for one paper or many.
   The picker writes through libTagItems/patchRec like every other topic change, so sync and Undo work the same. */

/* ---- titles, tidied for showing (what is stored stays as the PDF gave it) ---- */
const LT_NAMES = ["Purkinje", "Golgi", "Lugaro", "Bergmann", "Parkinson", "Alzheimer", "Huntington", "Deiters", "GABA", "NMDA", "AMPA", "REM", "NREM", "EEG", "EMG", "DNA", "RNA", "II", "III", "IV", "VI", "VII", "VIII"];
function libTitle(t) {
  let s = String(t || "").replace(/\s+/g, " ").trim();
  s = s.replace(/(\p{Ll}{2})[-\u00AD] (?!and\b|or\b|to\b|versus\b)(\p{Ll}{3})/gu, "$1$2")                          // "neocor- tical"
    .replace(/^(?:brain sciences|sciences|cells|biology|biomedicines|life) (?=(?:The|An?|In|On|From|How) \S)/, "")   // a journal's logo before the title
    .replace(/\s+(?:ScienceDirect|Physiological Reviews|Scientific Reports|Cell Reports|Current Biology|Nature Neuroscience|Nature Communications|Journal of Neuroscience|Journal of Neurophysiology)$/, "");
  { // the authors ran on into the title: "… during sleep Mark S Blumberg , James C Dooley and Greta Sokoloff"
    const N = "\\p{Lu}[\\p{L}'’-]+(?: \\p{Lu}\\.?)* \\p{Lu}[\\p{L}'’-]+", m = s.match(new RegExp(`^(.{20,}?)\\s+${N}(?:\\s*,\\s*${N})+,?\\s+(?:and|&)\\s+${N}.*$`, "u")); if (m) s = m[1];
    // its two lines came in the wrong order: "cognitive connections … During evolution, … generates broader"
    const o = s.match(/^([a-z][^A-Z]{15,}?) ((?:During|The|An?|In|How|Why|What|When|From|Is|Are|Does|Do|Distinct|Differential) .{15,}[a-z])$/); if (o) s = o[2] + " " + o[1];
  }
  s = s.replace(/^\d \d (?=[A-Z])/, "").replace(/\s(?:[A-Za-z] ){3,}[A-Za-z]$/, "").replace(/^(?:research briefing|delft university of technology|hhs public access|author manuscript|open access|review article|research article|original article)[\s:.|-]+(?=\S{3})/i, "")
    .replace(/\s+(?:REVIEWS?|ARTICLES?|PERSPECTIVES?|LETTERS?)$/, "")
    .replace(/\s+(?:BY|By) (?:[A-Z]\. ?){1,3}[A-Z][A-Za-z'-]+.*$/, "").trim();
  if (/^(?:hhs public access|author manuscript|open access)$/i.test(s) || s.replace(/[^\p{L}]/gu, "").length < 8 && /^[^\p{L}\d]/u.test(s)) return "";
  // an old paper's title in capitals reads slowly: sentence case, keeping names and abbreviations
  const letters = s.replace(/[^\p{L}]/gu, "");
  if (letters.length > 20 && letters === letters.toUpperCase()) {
    s = s.toLowerCase().replace(/^(\P{L}*)(\p{L})/u, (m, a, b) => a + b.toUpperCase()).replace(/([.:?]\s+)(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
    for (const n of LT_NAMES) s = s.replace(new RegExp(`\\b${n}\\b`, "gi"), n);
  }
  return s;
}
// "authors" that are really a journal's or an institute's words
const LT_NOTNAME = /\b(informatics|methods in|current opinion|author manuscript|editorial office|laboratoire|more authors|bulletin|public access|proceedings|volume|open access|society for|press|reports|reviews|journal|university|institute|department|sciencedirect)\b/i;
const libAuthors = a => (a || []).filter(n => !LT_NOTNAME.test(n) && !/(?:^|\s)(?:\p{Lu} \p{Ll}{2,}|\p{Ll}{2} \p{Ll}{2})/u.test(n));   // "N eur obiology": a journal in spaced letters

/* ---- the paper menu ---- */
const itemById = id => libItemsAll().find(x => x.id === id || (x.members || []).some(m => m.id === id)) || null;
function libItemsAll() { const { q, status, folderSel } = L; L.q = ""; L.status = ""; L.folderSel = "*"; try { return libItems(); } finally { L.q = q; L.status = status; L.folderSel = folderSel; } }
function paperItems(id) {
  const n = ((recOf(id) || {}).tags || []).length;
  return [...statusItems(id), "-", { label: n ? `Topics (${n})…` : "Add to a topic…", run: () => { const it = itemById(id); if (it) topicPick([it]); } },
    { label: "Copy citation", run: () => copyCitation(id) },
    ...(S.view === "library" && L.tab === "papers" && !L.sel ? [{ label: "Select more papers…", run: () => selStart(id) }] : []),
    ...(S.view === "topic" ? [{ label: "Take out of this topic", run: () => topicTake(id) }] : [])];
}
const rowMenuBtn = id => `<span role="button" tabindex="0" class="favbtn rowmenu" data-rowmenu="${esc(id)}" aria-haspopup="menu" aria-expanded="false" aria-label="More for this paper" title="Status, topics, citation">${LIB_SVG.more}</span>`;
// capture phase: the button sits inside a row, which is a button itself
document.addEventListener("click", e => {
  const b = e.target.closest && e.target.closest("[data-rowmenu]"); if (!b) return;
  e.preventDefault(); e.stopPropagation(); openMenu(b, paperItems(b.dataset.rowmenu));
}, true);
document.addEventListener("keydown", e => {
  if ((e.key === "Enter" || e.key === " ") && e.target.dataset && e.target.dataset.rowmenu) { e.preventDefault(); e.stopPropagation(); openMenu(e.target, paperItems(e.target.dataset.rowmenu)); }
}, true);

/* ---- the topic picker ---- */
const TP = { items: [], el: null };
const tpTags = it => (recOf(it.id) || {}).tags || [];
const tpHas = (it, t) => tpTags(it).some(x => x.toLowerCase() === t.toLowerCase());
function topicPick(items) {
  if (!items.length) return;
  TP.items = items;
  let el = TP.el;
  if (!el) {
    el = TP.el = document.createElement("div"); el.className = "au-wrap tp-wrap"; el.hidden = true;
    el.innerHTML = `<div class="au-scrim" data-tp-close="1"></div><section class="au-sheet" role="dialog" aria-modal="true" aria-labelledby="tpT">
      <header class="au-h"><div style="min-width:0"><h2 id="tpT">Topics</h2><div class="note" id="tpFor"></div></div><button type="button" class="btn quiet" data-tp-close="1">Done</button></header>
      <div class="au-body"><input id="tpIn" class="tp-in" placeholder="Find a topic, or name a new one" aria-label="Find a topic, or name a new one" autocomplete="off" autocorrect="off" autocapitalize="sentences" spellcheck="false" enterkeyhint="done">
      <div id="tpList" class="tp-list"></div></div></section>`;
    document.body.appendChild(el);
    el.addEventListener("click", e => {
      if (e.target.closest("[data-tp-close]")) { topicPickEnd(); return; }
      const b = e.target.closest("[data-tp]"); if (b) tpToggle(b.dataset.tp);
    });
    el.addEventListener("input", e => { if (e.target.id === "tpIn") tpList(); });
    el.addEventListener("keydown", e => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); topicPickEnd(); }
      else if (e.key === "Enter" && e.target.id === "tpIn" && !e.isComposing) { e.preventDefault(); const b = el.querySelector("[data-tp]"); if (b && e.target.value.trim()) tpToggle(b.dataset.tp, true); }
    });
  }
  $("#tpFor").textContent = items.length === 1 ? items[0].label : `${items.length} papers`;
  $("#tpIn").value = ""; tpList();
  el.hidden = false; pwModal(el); document.documentElement.classList.add("tp-open");
  if (!PW_TOUCH_LIB || !allTopics().length) $("#tpIn").focus(); else sheetFocus(el);   // on a phone the keyboard would cover the topics
}
function tpList() {
  const v = $("#tpIn").value.trim(), q = v.toLowerCase(), all = allTopics();
  const hit = all.filter(t => !q || t.toLowerCase().includes(q)).sort((a, b) => (b.toLowerCase() === q) - (a.toLowerCase() === q) || a.localeCompare(b));
  const row = t => { const n = TP.items.filter(it => tpHas(it, t)).length, st = n === TP.items.length ? "true" : n ? "mixed" : "false";
    return `<button type="button" role="checkbox" aria-checked="${st}" data-tp="${esc(t)}"><i aria-hidden="true">${st === "true" ? "✓" : st === "mixed" ? "–" : ""}</i><span>${esc(t)}</span><span class="note">${papersInTopic(t).length}</span></button>`; };
  const isNew = v && !all.some(t => t.toLowerCase() === q);
  $("#tpList").innerHTML = (isNew && !hit.length ? "" : hit.map(row).join("")) + (isNew ? `<button type="button" data-tp="${esc(v)}"><i aria-hidden="true">+</i><span>New topic “${esc(v)}”</span></button>` : "")
    || `<p class="note">No topics yet. A topic is any theme you read about, for example “cerebellar nuclei”. Type a name to make one.</p>`;
}
function tpToggle(t, addOnly) {
  const all = TP.items.every(it => tpHas(it, t));
  if (all && !addOnly) for (const it of TP.items) patchRec(it.id, { tags: tpTags(it).filter(x => x.toLowerCase() !== t.toLowerCase()) });
  else if (!all) libTagItems(t, TP.items, { quiet: true });
  BG_MEMO = null; $("#tpIn").value = ""; tpList();
}
function topicPickEnd() {
  const el = TP.el; if (!el || el.hidden) return;
  el.hidden = true; document.documentElement.classList.remove("tp-open"); pwModalEnd(el);
  if (S.view === "library") { if (L.tab === "papers") renderLibList(); else renderLibrary(); } else if (S.view === "topic") renderTopic(); else if (S.view === "record") renderRecord(); else renderTags();
  // the list was redrawn: back to the same paper's menu button
  if (TP.items.length === 1) $(`[data-rowmenu="${CSS.escape(TP.items[0].id)}"]`)?.focus({ preventScroll: true });
}

/* ---- "To read next": the papers you marked To read, beside Continue reading ---- */
function upNext() {
  const st = [...(D.status || new Map())].filter(([, v]) => v.s === "toread").sort((a, b) => (b[1].at || 0) - (a[1].at || 0));
  if (!st.length) return "";
  const all = libItemsAll(), rows = [];
  for (const [id] of st) { const it = all.find(x => x.id === id || (x.members || []).some(m => m.id === id)); if (it) rows.push(it); }
  if (!rows.length) return "";
  return `<div class="lcont-more lnext"><h3>To read next</h3>${rows.slice(0, 3).map(it => `<button type="button" class="lcont-row" ${it.file ? `data-open="${esc(it.key)}"` : `data-record="${esc(it.id)}"`}><span class="t">${esc(it.label)}</span><span class="m">${esc([shortAuthors(it.authors || []), it.year].filter(Boolean).join(" "))}</span></button>`).join("")}${rows.length > 3 ? `<button type="button" class="linkbtn" data-act="showtoread">All ${rows.length} to read</button>` : ""}</div>`;
}
document.addEventListener("click", e => {
  if (!(e.target.closest && e.target.closest('[data-act="showtoread"]'))) return;
  L.tab = "papers"; L.status = "toread"; L.q = ""; L.folderSel = "*"; renderLibrary(); $("#libList")?.scrollIntoView({ block: "center" });
});

/* ---- several papers at once: tick rows, then file them or set their status ---- */
function selStart(id) { L.sel = new Set(id ? [id] : []); renderLibrary(); }
function selEnd() { L.sel = null; L.selLast = null; const b = $("#selBar"); if (b) b.remove(); if (S.view === "library") renderLibrary(); }
function selBar(items) {
  let b = $("#selBar");
  if (!L.sel) { if (b) b.remove(); return; }
  if (!b) { b = document.createElement("div"); b.id = "selBar"; b.className = "selbar"; b.setAttribute("role", "toolbar"); b.setAttribute("aria-label", "Selected papers"); document.body.appendChild(b); }
  const n = L.sel.size, all = items.length && items.every(it => L.sel.has(it.id));
  b.innerHTML = `<span role="status">${n ? `${n} selected` : "Tick the papers you want"}</span><button type="button" class="btn quiet" data-selact="all">${all ? "Select none" : `Select all ${items.length}`}</button><button type="button" class="btn primary" data-selact="topic" ${n ? "" : "disabled"}>Topics…</button><button type="button" class="btn" data-selact="status" aria-haspopup="menu" ${n ? "" : "disabled"}>Status…</button><button type="button" class="btn quiet" data-selact="done">Done</button>`;
}
function setStatusMany(ids, s) {
  D.status = D.status || new Map();
  const before = ids.map(id => [id, D.status.get(id)]);
  const put = (id, v) => { const k = stKey(id); if (v) { D.status.set(id, v); if (D.col) enqueue(k, () => D.col.doc(k).set(v)); } else if (D.status.delete(id) && D.col) enqueue(k, () => D.col.doc(k).delete()); };
  for (const id of ids) put(id, s ? { kind: "status", id, s, at: Date.now() } : null);
  BG_MEMO = null; renderLibList();
  toastUndo(`${ids.length} paper${ids.length === 1 ? "" : "s"} ${s ? `marked “${STATUS_NAMES[s]}”` : "without a status"}`, () => { for (const [id, v] of before) put(id, v ? { ...v, at: Date.now() } : null); BG_MEMO = null; if (S.view === "library") renderLibrary(); });
}
document.addEventListener("click", e => {
  if (!e.target.closest) return;
  const row = L.sel && e.target.closest("#libList [data-selid]");
  if (row) {
    e.preventDefault(); e.stopPropagation();
    const id = row.dataset.selid, rows = [...document.querySelectorAll("#libList [data-selid]")].map(x => x.dataset.selid), on = !L.sel.has(id);
    const a = e.shiftKey && L.selLast ? rows.indexOf(L.selLast) : -1, z = rows.indexOf(id);
    for (const x of a >= 0 ? rows.slice(Math.min(a, z), Math.max(a, z) + 1) : [id]) on ? L.sel.add(x) : L.sel.delete(x);
    L.selLast = id;
    for (const r of document.querySelectorAll("#libList [data-selid]")) {   // only the ticks change, so the list isn't drawn again
      const t = L.sel.has(r.dataset.selid); if (r.getAttribute("aria-pressed") === String(t)) continue;
      r.setAttribute("aria-pressed", t); const b = r.querySelector(".selbox"); if (b) b.textContent = t ? "✓" : "";
    }
    selBar(libItems());
    return;
  }
  if (e.target.closest('[data-act="selmode"]')) { L.sel ? selEnd() : selStart(); return; }
  const act = e.target.closest("[data-selact]"); if (!act || !L.sel) return;
  const k = act.dataset.selact, ids = [...L.sel];
  if (k === "done") selEnd();
  else if (k === "all") { const it = libItems(); if (it.every(x => L.sel.has(x.id))) L.sel.clear(); else it.forEach(x => L.sel.add(x.id)); renderLibList(); }
  else if (k === "topic") topicPick(libItemsAll().filter(x => L.sel.has(x.id)));
  else if (k === "status") openMenu(act, [...Object.entries(STATUS_NAMES).map(([s, l]) => ({ label: l, run: () => setStatusMany(ids, s) })), "-", { label: "Clear status", run: () => setStatusMany(ids, "") }]);
}, true);
document.addEventListener("keydown", e => { if (e.key === "Escape" && L.sel && S.view === "library" && !openMenu.cur && !document.documentElement.classList.contains("tp-open")) selEnd(); });

/* ---- a topic's page: add papers from the library, take one out, rename ---- */
const TA = { el: null, name: "" };
function topicAdd(name) {
  TA.name = name;
  let el = TA.el;
  if (!el) {
    el = TA.el = document.createElement("div"); el.className = "au-wrap tp-wrap"; el.hidden = true;
    el.innerHTML = `<div class="au-scrim" data-ta-close="1"></div><section class="au-sheet" role="dialog" aria-modal="true" aria-labelledby="taT">
      <header class="au-h"><div style="min-width:0"><h2 id="taT">Add papers</h2><div class="note" id="taFor"></div></div><button type="button" class="btn quiet" data-ta-close="1">Done</button></header>
      <div class="au-body"><input id="taIn" class="tp-in" placeholder="Title or author" aria-label="Find a paper" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="search"><div id="taList" class="tp-list"></div></div></section>`;
    document.body.appendChild(el);
    el.addEventListener("click", e => {
      if (e.target.closest("[data-ta-close]")) { topicAddEnd(); return; }
      const b = e.target.closest("[data-ta]"); if (!b) return;
      const it = TA.all.find(x => x.id === b.dataset.ta); if (!it) return;
      if (tpHas(it, TA.name)) patchRec(it.id, { tags: tpTags(it).filter(x => x.toLowerCase() !== TA.name.toLowerCase()) }); else libTagItems(TA.name, [it], { quiet: true });
      const on = tpHas(it, TA.name); b.setAttribute("aria-checked", on); b.querySelector("i").textContent = on ? "✓" : "";   // in place: the list keeps its order and the scroll its spot
      $("#taFor").textContent = `${papersInTopic(TA.name).length} in “${TA.name}”`;
    });
    el.addEventListener("input", e => { if (e.target.id === "taIn") taList(); });
    el.addEventListener("keydown", e => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); topicAddEnd(); } });
  }
  TA.all = libItemsAll(); $("#taFor").textContent = `${papersInTopic(name).length} in “${name}”`; $("#taIn").value = ""; taList();
  el.hidden = false; pwModal(el); document.documentElement.classList.add("tp-open");
  if (!PW_TOUCH_LIB) $("#taIn").focus(); else sheetFocus(el);
}
function taList() {
  const ws = libQueryWords($("#taIn").value), norm = x => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const hit = TA.all.filter(it => { if (!ws.length) return true; const h = norm([it.label, ...(it.authors || []), it.year || ""].join(" ")); return ws.every(w => h.includes(w)); });
  $("#taList").innerHTML = hit.slice(0, 80).map(it => { const on = tpHas(it, TA.name); return `<button type="button" role="checkbox" aria-checked="${on}" data-ta="${esc(it.id)}"><i aria-hidden="true">${on ? "✓" : ""}</i><span>${esc(it.label)}<small>${esc([shortAuthors(it.authors || []), it.year].filter(Boolean).join(" · "))}</small></span></button>`; }).join("")
    + (hit.length > 80 ? `<p class="note">80 of ${hit.length} shown. Type to narrow down.</p>` : hit.length ? "" : `<p class="note">No paper matches.</p>`);
}
function topicAddEnd() {
  const el = TA.el; if (!el || el.hidden) return; el.hidden = true; document.documentElement.classList.remove("tp-open"); pwModalEnd(el);
  if (S.view === "topic") renderTopic();
  else if (S.view === "library") {                    // a topic started on the Topics page: show it in the list, or say why it isn't there
    const n = papersInTopic(TA.name).length; BG_MEMO = null; renderLibrary();
    toast(n ? `“${TA.name}” has ${n} paper${n === 1 ? "" : "s"}.` : `No paper ticked, so “${TA.name}” wasn't made.`, 4000);
  }
  $('[data-topicadd]')?.focus({ preventScroll: true });
}
/* ---- a new topic from the Topics page: its name, then its papers ---- */
function topicNewGo() {
  const name = ($("#tnewIn")?.value || "").replace(/\s+/g, " ").trim();
  if (!name) { toast("Type a name for the topic first."); $("#tnewIn")?.focus(); return; }
  const same = allTopics().find(t => t.toLowerCase() === name.toLowerCase());
  topicAdd(same || name);
}
document.addEventListener("click", e => {
  const b = e.target.closest && e.target.closest("[data-tnew]"), box = $("#tnewBox"); if (!b || !box) return;
  if (b.dataset.tnew === "go") { topicNewGo(); return; }
  if (b.dataset.tnew === "x") { renderLibrary(); return; }
  box.innerHTML = `<input id="tnewIn" class="tp-in" placeholder="Name the topic, for example cerebellar nuclei" aria-label="Topic name" maxlength="80" autocomplete="off" enterkeyhint="next">
    <button type="button" class="btn primary" data-tnew="go">Choose its papers</button><button type="button" class="btn quiet" data-tnew="x">Cancel</button>`;
  $("#tnewIn").focus();
});
document.addEventListener("keydown", e => {
  if (e.target.id !== "tnewIn" || e.isComposing) return;
  if (e.key === "Enter") { e.preventDefault(); topicNewGo(); } else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); renderLibrary(); }
});
function topicTake(id) {
  const name = S.topic, before = [...((recOf(id) || {}).tags || [])];
  patchRec(id, { tags: before.filter(t => t.toLowerCase() !== name.toLowerCase()) }); BG_MEMO = null; renderTopic();
  toastUndo(`Taken out of “${name}”.`, () => { patchRec(id, { tags: before }); BG_MEMO = null; if (S.view === "topic") renderTopic(); });
}
function topicRename(from, to) {
  to = to.replace(/\s+/g, " ").trim(); if (!to || to === from) { renderTopic(); return; }
  const a = from.toLowerCase(), z = to.toLowerCase(), k0 = topicKey(from), k1 = topicKey(to);
  const other = a !== z && allTopics().find(t => t.toLowerCase() === z);
  if (other || (k1 !== k0 && D.topics.has(k1))) { toast(`There is already a topic “${other || to}”. Choose another name.`, 5000); const i = $("#tpRen"); if (i) i.focus(); return; }
  const before = papersInTopic(from).map(r => ({ id: r.id, tags: [...(r.tags || [])] })), tv = D.topics.get(k0);
  const put = (k, v) => { if (v) { D.topics.set(k, v); if (D.col) enqueue(k, () => D.col.doc(k).set(v)); } else { D.topics.delete(k); if (D.col) enqueue(k, () => D.col.doc(k).delete()); } };
  for (const r of before) patchRec(r.id, { tags: r.tags.map(t => t.toLowerCase() === a ? to : t) });
  if (tv) { put(k1, { ...tv, name: to }); if (k1 !== k0) put(k0, null); }
  BG_MEMO = null; S.topic = to; navTopic(from, to); renderTopic();
  toastUndo(`Renamed to “${to}”.`, () => {
    for (const r of before) patchRec(r.id, { tags: r.tags });
    if (tv) { put(k0, tv); if (k1 !== k0) put(k1, null); }
    BG_MEMO = null; if (S.view === "topic" && S.topic === to) { S.topic = from; navTopic(to, from); renderTopic(); } else { navTopic(to, from); if (S.view === "library") renderLibrary(); }
  });
}
document.addEventListener("click", e => {
  if (!e.target.closest) return;
  if (e.target.closest("[data-topicadd]")) { topicAdd(S.topic); return; }
  if (e.target.closest("[data-topicren]")) {
    const h = $("#tpName"); if (!h || $("#tpRen")) return;
    h.innerHTML = `<input id="tpRen" class="tp-in" aria-label="Topic name" value="${esc(S.topic)}" autocomplete="off" enterkeyhint="done"><span class="tp-renb"><button type="button" class="btn primary" data-tpren="1">Save</button><button type="button" class="btn quiet" data-tpren="0">Cancel</button></span>`;
    h.scrollIntoView({ block: "center" }); $("#tpRen").focus(); $("#tpRen").select(); return;
  }
  const r = e.target.closest("[data-tpren]"); if (r) { if (r.dataset.tpren === "1") topicRename(S.topic, $("#tpRen").value); else renderTopic(); }
});
document.addEventListener("keydown", e => {
  if (e.target.id !== "tpRen" || e.isComposing) return;
  if (e.key === "Enter") { e.preventDefault(); topicRename(S.topic, e.target.value); } else if (e.key === "Escape") { e.preventDefault(); renderTopic(); }
});
// leaving the list (another tab, a paper, a search) ends the selection
document.addEventListener("click", () => setTimeout(() => { if (L.sel && (S.view !== "library" || L.tab !== "papers")) { L.sel = null; $("#selBar")?.remove(); } }, 0));
document.addEventListener("click", e => {
  if (!e.target.closest) return;
  if (e.target.closest('[data-act="asklib"]')) askOpen("");
  else if (e.target.closest("[data-topicask]")) { askOpen("", S.topic); if (!PW_TOUCH_LIB) $("#askIn")?.focus(); }
  else if (e.target.closest("[data-topicprac]")) startReview(true, S.topic);
});
// focus goes into an opened sheet without bringing up the keyboard: Escape and VoiceOver then work in it
function sheetFocus(el) { const b = el.querySelector('[role="dialog"]'); b.tabIndex = -1; b.style.outline = "none"; b.focus({ preventScroll: true }); }
