/**
 * Where an audit view is in a box's audit record (INV-2952), shared by both pages that show it.
 *
 * A view reads the tail once and then asks for what comes after the last seq it saw. The number
 * means something only in the sequence space it came from, so the view keeps the space's epoch
 * beside it and sends both. A box whose space changed (a rebuilt box, a lost events file) answers
 * with its own tail marked `reset`, and the view shows that instead of waiting on a number the new
 * space has not reached.
 */
export const AUDIT_CURSOR_JS = `
/** The query for the next read: the tail first, then what follows the cursor, in its epoch. */
function auditQuery(cursor, limit) {
  if (cursor.next === 0 && !cursor.epoch) return "tail=1&limit=200";
  return "since=" + cursor.next + "&limit=" + limit + (cursor.epoch ? "&epoch=" + encodeURIComponent(cursor.epoch) : "");
}

/** Moves the cursor on with one answer. True when the answer replaces what the view shows. */
function auditAdvance(cursor, answer) {
  var reset = answer.reset === true;
  if (typeof answer.next_seq === "number" && (reset || answer.next_seq > cursor.next)) cursor.next = answer.next_seq;
  if (typeof answer.epoch === "string" && answer.epoch) cursor.epoch = answer.epoch;
  return reset;
}
`;
