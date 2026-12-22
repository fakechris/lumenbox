/**
 * How a reminder ends (INV-3415, INV-3416): what waits on the person has, where it stands, a press that settles it or sets
 * it aside. A row that only opened something else could never be cleared by the one it was shown to.
 */
export const NEXT_REMINDER_ENDS_JS = `
/** Counts work as done, wherever a reminder about it stands: its row and beside the message it came from. */
function markDoneButton(taskId, after) {
  var done = el("button", "act", t("ui.next.act.markDone"));
  done.addEventListener("click", function () {
    done.disabled = true;
    postJson("/api/tasks/update", { id: taskId, status: "done" }).then(function () { after(); readAgain(["attention", "state"], taskId); }, function (error) { done.disabled = false; failed(error); });
  });
  return done;
}

/** The ways to end that are the reminder's own, for the kinds whose row had none. */
function reminderEnds(item, node, acts) {
  // Every reminder that waits on the person ends from its row (INV-3416). An entry of the exception list is set aside; what
  // happens again (the next skipped window) is a new entry. A routine the host paused is left off, which is the person's word.
  if (item.kind === "routine-paused" && item.routine) {
    var off = el("button", "act", t("ui.next.act.leaveOff"));
    off.addEventListener("click", function () {
      off.disabled = true;
      postJson("/api/schedules/pause", { slug: item.routine.slug, boxId: item.routine.boxId }).then(function () { node.remove(); readAgain(["attention"]); }, function (error) { off.disabled = false; failed(error); });
    });
    acts.appendChild(off);
  }
  if (item.kind === "exception" && !item.resolution && (item.stall || item.place && item.place.view === "system")) {
    var aside = el("button", "act", t("ui.next.card.dismiss"));
    aside.addEventListener("click", function () {
      aside.disabled = true;
      postJson("/api/exceptions/dismiss", { id: item.ref }).then(function () { node.remove(); readAgain(["attention"]); }, function (error) { aside.disabled = false; failed(error); });
    });
    acts.appendChild(aside);
  }
}
`;
