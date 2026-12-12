export const CLASSIC_STOP_JS = String.raw`
var classicStopThrough = null;
function classicStopCursor(id) {
  return /^(.*):(\d+)$/.exec(id || "");
}
function drawClassicStop(turn) {
  var button = $("stop"), available = turn && turn.turnId && turn.executionId;
  button.dataset.turnId = available ? turn.turnId : "";
  button.dataset.executionId = available ? turn.executionId : "";
  button.style.display = available ? "" : "none";
}
function installClassicStop(turn, cursor) {
  classicStopThrough = classicStopCursor(cursor);
  drawClassicStop(turn);
}
function updateClassicStop(event, raw) {
  var id = classicStopCursor(raw.lastEventId || raw.replayedEventId), bound = classicStopThrough;
  if (id && bound && id[1] === bound[1] && Number(id[2]) <= Number(bound[2])) return;
  if (event.type === "turn_started") drawClassicStop(event);
  else if ($("stop").dataset.turnId === event.turnId) drawClassicStop(null);
}
document.getElementById("stop").addEventListener("click", function () {
  var button = this, agent = current, target = button.dataset;
  if (!agent || !target.executionId || !target.turnId) return;
  button.disabled = true;
  fetch("/api/stop", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agent: agent, conversation: currentConversation, turnId: target.turnId, executionId: target.executionId })
  }).then(async function (response) {
    if (!response.ok) throw new Error((await response.json()).error || response.status);
    feed("{{ui.app.stopping-2}} " + esc(nameOf(agent)) + " {{ui.app.at-the-end-of-this}}", "warn");
  }).catch(function (error) { feed(esc(error.message), "warn"); })
    .finally(function () { button.disabled = false; });
});
`;
