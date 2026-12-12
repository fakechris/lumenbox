export const CLASSIC_STOP_JS = `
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
