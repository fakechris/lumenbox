/**
 * A routine's own check on the Automation tab (routine-check.ts, INV-2653): the script its file names, whether the
 * host relies on it yet, and the one thing a person does about it — try it.
 *
 * A check is relied on once it has been seen to say `run` and to say `skip`; until then it is not run and the routine's
 * windows start their turns as before (INV-2874), and this block is where a person finds out and tries it. Try the check (`POST /api/schedules/check`) runs
 * the script twice in the routine's box against an empty directory of its own — with nothing seen, and again straight
 * after — and shows both answers as the script gave them. Anyone who may drive agents may try; the server refuses a viewer.
 */
export const NEXT_AUTO_CHECK_JS = `
// What the last trial on this page answered, for the routine it was for: gone when another routine is opened.
var autoCheck = { slug: "", tried: null, trying: false };

function autoCheckAnswer(answer) {
  return t("ui.next.auto.check.said." + answer.verdict, { said: answer.said || "" }) + (answer.said && answer.verdict !== "failed" && answer.verdict !== "waiting" ? " · " + answer.said : "");
}

/** The script, where it stands, and Try the check with what it answered. */
function autoCheckBlock(routine) {
  var check = routine.check;
  if (!check) return null;
  var line = el("div"), body = el("div", "body");
  line.className = "fact auto-mode auto-check";
  body.appendChild(el("span", "why", t("ui.next.auto.check.what", { path: check.path })));
  var missing = !check.triedChanged && !check.triedUnchanged ? "untried" : !check.triedChanged ? "noRun" : "noSkip";
  body.appendChild(el("span", "why", check.ready ? t("ui.next.auto.check.ready") : t("ui.next.auto.check." + missing)));
  if (check.failures) body.appendChild(el("span", "why", t("ui.next.auto.check.failures", { n: check.failures })));
  // Its last window could not answer for want of an outbound review (INV-3117): the reason, and where the owner gives it.
  if (check.waiting) body.appendChild(el("span", "why", t("ui.next.auto.check.waiting", { said: check.waiting })));
  if (autoCheck.slug === autoKey(routine) && autoCheck.tried) {
    autoCheck.tried.forEach(function (answer, index) {
      var said = el("span", "why", t(index === 0 ? "ui.next.auto.check.first" : "ui.next.auto.check.again", { answer: autoCheckAnswer(answer) }));
      said.setAttribute("data-check-answer", answer.verdict);
      body.appendChild(said);
    });
    if (!check.ready && autoCheck.tried[0] && autoCheck.tried[0].verdict === "unchanged") body.appendChild(el("span", "why", t("ui.next.auto.check.freshSkip")));
  }
  line.appendChild(body);
  if (canDriveAgents()) {
    var go = el("button", "act", t(autoCheck.trying ? "ui.next.auto.check.trying" : "ui.next.auto.check.try"));
    go.disabled = autoCheck.trying;
    go.title = t("ui.next.auto.check.tryHint");
    go.addEventListener("click", function () {
      autoCheck = { slug: autoKey(routine), tried: null, trying: true }; render();
      postJson("/api/schedules/check", { slug: routine.slug, ...(routine.boxId ? { boxId: routine.boxId } : {}) }, undefined, { keepEdits: true }).then(function (got) {
        autoCheck = { slug: autoKey(routine), tried: got.tried || [], trying: false }; reloadAuto();
      }, function (error) { autoCheck.trying = false; render(); failed(error); });
    });
    line.appendChild(go);
  }
  return line;
}
`;
