/** Translate transport failures at the fetch boundary. Keep aborts and structured API refusals intact. */
export const REQUEST_FAILURE_JS = `
function requestFailed(error) {
  if (error && error.name === "AbortError") throw error;
  throw new Error("{{ui.request.offline}}", { cause: error });
}
function unreadableResponse(error) {
  if (error && error.name === "AbortError") throw error;
  throw new Error("{{ui.request.unreadable}}", { cause: error });
}
`;
