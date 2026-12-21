/** Same addressing rule on both chat pages. The caller keeps the draft when a target is ambiguous. */
const resolveMention = `  var hits = rows.filter(function (agent) { return agent.id === key; });
  if (!hits.length && !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(key)) {
    hits = rows.filter(function (agent) { return agent.name.toLowerCase() === key.toLowerCase(); });
    if (!hits.length) return null;
  }
  if (hits.length !== 1) return { ambiguous: true };
`;

export const MENTION_NEXT = `function addressed(text) {
  var match = /^@(\\S+)\\s+/.exec(text);
  if (!match) return null;
  var key = match[1], rows = Object.keys(next.agents).map(function (id) { return next.agents[id]; });
${resolveMention}  var other = hits[0].id === chat.agentId ? null : hits[0];
  return other ? { agent: other, text: text.slice(match[0].length) } : null;
}`;
export const MENTION_LEGACY = String.raw`function addressedTo(text) {
  var m = /^@(\S+)\s*/.exec(text);
  if (!m) return null;
  var key = m[1], rows = agents;
${resolveMention}  var hit = hits[0];
  return hit ? { agent: hit, rest: text.slice(m[0].length) } : null;
}`;
