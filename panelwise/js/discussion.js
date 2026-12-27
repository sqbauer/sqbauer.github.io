"use strict";
/* ---------- step 4: the Discussion ----------
   After the figures, before the card. Like the question step it starts with you: in your own words, what did they
   conclude, and does it answer the core question they set out with? Claude compares (it can't just hand over the
   answer: the guide stays hidden until you have written your version). Then the guide (their conclusion, how the
   figures support it, the limits they admit, open questions, how it fits earlier work) next to the Discussion text,
   which takes highlights like the other steps. Saved on the paper as P.disc: { take, verdict, revealed, guide }. */
function discText(P) { return P.sections.discussion || []; }
function viewDiscussion(P) {
  const d = P.disc || {}, text = discText(P), revealed = !!d.revealed, v = d.verdict, n = nextStep(P);
  const vtxt = v ? { match: "You've got it", partial: "Partly there", miss: "Not quite" }[v.verdict] || "Feedback" : "";
  const core = P.primer && P.primer.coreQuestion;
  const g = d.guide;
  const li = a => (a || []).filter(Boolean).map(x => `<li>${esc(x)}</li>`).join("");
  const guide = g ? `
    <div class="card wide"><div class="eyebrow">What they conclude</div><p style="margin:6px 0 0">${esc(g.conclusion || "")}</p>
      ${g.answers ? `<p class="note" style="margin:8px 0 0"><strong>${esc({ yes: "Answers the core question", partly: "Partly answers the core question", no: "Doesn't answer the core question" }[g.answers.verdict] || "The core question")}:</strong> ${esc(g.answers.why || "")}</p>` : ""}</div>
    ${(g.support || []).length ? `<div class="card"><div class="eyebrow">How the figures support it</div><ul class="dlist">${li(g.support)}</ul></div>` : ""}
    ${(g.limitations || []).length ? `<div class="card"><div class="eyebrow">Limits they acknowledge</div><ul class="dlist">${li(g.limitations)}</ul></div>` : ""}
    ${(g.open || []).length ? `<div class="card"><div class="eyebrow">Open questions</div><ul class="dlist">${li(g.open)}</ul></div>` : ""}
    ${g.context ? `<div class="card"><div class="eyebrow">How it fits earlier work</div><p style="margin:6px 0 0">${esc(g.context)}</p></div>` : ""}`
    : S.sample && text.length ? `<div class="card wide"><div class="eyebrow">Guide to the discussion</div>
        <p class="note" style="margin:6px 0 10px">Their conclusion, how the figures support it, the limits they admit and the open questions.</p>
        <button class="btn" type="button" data-act="discguide" ${P.discBusy ? "disabled" : ""}>${P.discBusy ? "Writing…" : "Write the guide"}</button></div>`
    : "";
  const body = text.length
    ? `<article class="card reading">${readInHTML(P)}<h4>Discussion</h4>${text.map(withHeads(P, "discussion", t => `<p class="hlp">${renderRefs(t)}</p>`)).join("")}</article>`
    : `<p class="note">No Discussion section was detected in this PDF. Reading mode shows all of its text.</p>`;
  return `<section class="view"><div class="qwrap">
   <div>
   <h2>What did they conclude?</h2>
   <p class="lede">Before you read their discussion: in your own words, what do the figures show, and does it answer the question they set out with? ${S.sample && text.length ? "Claude will compare your version with their discussion." : ""}</p>
   ${core ? `<p class="note" style="margin-top:6px">Their core question: <em>${esc(core)}</em></p>` : ""}</div>
   <div class="card" style="display:flex;flex-direction:column;gap:10px">
     <label for="discIn" class="eyebrow">Your version</label>
     <textarea id="discIn" placeholder="e.g. They show X, which answers the question only for Y, because…">${esc(d.take || "")}</textarea>
     <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
       <button class="btn ${revealed && !P.discCheckBusy ? "" : "primary"}" type="button" data-act="disccheck" ${P.discCheckBusy ? "disabled" : ""}>${P.discCheckBusy ? "Checking…" : S.sample && text.length ? "Check my understanding" : "Save and show the discussion"}</button>
       ${!revealed ? `<button class="btn quiet" type="button" data-act="discreveal">Show without checking</button>` : ""}
     </div>
     ${v ? `<div class="verdict"><div class="v v-${esc(v.verdict)}">${esc(vtxt)}</div><div>${esc(v.feedback || "")}</div>${v.missing ? `<div class="note" style="margin-top:6px">Missing: ${esc(v.missing)}</div>` : ""}</div>` : ""}
   </div>
   ${revealed ? `<div class="reveal">${guide}</div>${body}<div style="margin-top:8px">${notesBox(P, null)}</div>`
     : `<div class="reveal locked"><div class="veil"><span class="btn" style="pointer-events:none">The discussion and its guide appear once you've written your version</span></div></div>`}
   <div class="nextbar"><button class="btn" type="button" ${P.figures.length ? `data-fig-idx="${P.figures.length - 1}"` : 'data-go="question"'}>${chev("l")}${P.figures.length ? "Figures" : "Question"}</button><button class="btn ${revealed && !readFirst(P) ? "primary" : ""}" type="button" ${n.a}>${esc(n.ll)}${chev()}</button></div>
  </div></section>`;
}
function discSave(P, patch) { P.disc = { ...(P.disc || {}), ...patch, at: Date.now() }; persistPaper(P); }

async function checkDiscussion() {
  const P = S.paper, txt = ($("#discIn")?.value || "").trim();
  if (!txt) { toast("Write what they concluded in your own words first."); return; }
  draftsClear(["discIn"]);
  const text = discText(P);
  if (!S.sample || !text.length) { discSave(P, { take: txt, revealed: true }); render(); return; }
  P.discCheckBusy = true; discSave(P, { take: txt }); render();
  const prompt = `A researcher has worked through a paper's figures and wrote, before reading the discussion, what they think the authors concluded and whether it answers the paper's core question. Judge it as a rigorous but fair supervisor, against the discussion below. Reply with only JSON: {"verdict": "match" | "partial" | "miss", "feedback": "2-3 sentences: what they got right and what is missing or off", "missing": "the most important point they missed, in one sentence, or null"}

TITLE: ${P.title}
CORE QUESTION: ${(P.primer && P.primer.coreQuestion) || "not known"}
DISCUSSION (excerpt):
${text.join("\n\n").slice(0, 14000)}

READER'S VERSION: ${txt}`;
  try {
    const verdict = await S.sample.json(prompt, { cache: false, check: j => !!j && typeof j.feedback === "string" });
    discSave(P, { verdict, revealed: true });
  } catch (e) { toast(errCopy(e)); claudeOff(e); }
  P.discCheckBusy = false; if (S.paper === P) render();
  if (P.disc && P.disc.revealed && !P.disc.guide && S.sample) discGuide(P);
}

async function discGuide(P = S.paper) {
  const text = discText(P); if (!S.sample || !text.length || P.discBusy) return;
  P.discBusy = true; if (S.paper === P) render();
  const prompt = `You are helping a researcher understand the discussion of a paper they have just worked through figure by figure. Using only the material below, reply with only this JSON:
{"conclusion": "what the authors conclude, under 45 words", "answers": {"verdict": "yes" | "partly" | "no", "why": "whether and how far this answers their core question, under 35 words"}, "support": ["2-4 bullets: which figures carry the conclusion and how, each under 25 words, naming the figure"], "limitations": ["the limits or caveats the authors acknowledge, 1-4 bullets under 25 words"], "open": ["open questions or next steps they raise, 1-3 bullets under 25 words"], "context": "how they place it relative to earlier work, under 40 words, or null"}
Be precise and plain. Do not add claims that are not in the material.

TITLE: ${P.title}
CORE QUESTION: ${(P.primer && P.primer.coreQuestion) || "not known"}
FIGURE TITLES: ${P.figures.map(f => `Fig. ${f.n}: ${(f.L && f.L.title) || f.legend.slice(0, 120)}`).join(" | ").slice(0, 3000)}
DISCUSSION:
${text.join("\n\n").slice(0, 20000)}`;
  try {
    const guide = await S.sample.json(prompt, { maxTokens: 4000, cache: { gcTime: 864e5 * 30 }, check: j => !!j && typeof j.conclusion === "string" });
    discSave(P, { guide });
  } catch (e) { toast(errCopy(e)); claudeOff(e); }
  P.discBusy = false; if (S.paper === P) render();
}
