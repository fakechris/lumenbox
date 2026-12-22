/**
 * The address an Anthropic-protocol request is sent under (INV-2967).
 *
 * The two protocols disagree about where the version lives. An OpenAI-protocol client appends
 * `/chat/completions`, so its address ends in `/v1`; the Anthropic SDK, and the model relay that
 * forwards an engine's `/v1/messages`, append `/v1/messages` themselves, so their address stops
 * before it. A custom endpoint switched from OpenAI to Anthropic kept its `/v1`, every request went
 * to `/v1/v1/messages`, and the connection test said only 400. No server answers that path, so one
 * trailing `/v1` is dropped wherever an Anthropic-protocol address is composed; any other path (a
 * gateway's own prefix) is kept as written.
 */
export function anthropicBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "").replace(/\/v1$/i, "");
}
