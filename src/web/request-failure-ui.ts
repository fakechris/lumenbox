/** Translate transport failures at the fetch boundary. Keep aborts and structured API refusals intact. */
export const REQUEST_FAILURE_JS = `
function requestFailed(error) {
  if (error && error.name === "AbortError") throw error;
  // Editors use the fetch error type to warn that a write may already have taken effect.
  throw new TypeError("{{ui.request.offline}}", { cause: error });
}
function unreadableResponse(error) {
  if (error && error.name === "AbortError") throw error;
  if (error && error.name === "TypeError") return requestFailed(error);
  throw new SyntaxError("{{ui.request.unreadable}}", { cause: error });
}
`;
