/**
 * What every tool that starts work behind the turn says about its result (INV-2656).
 *
 * A call that answers "started" has not done the work. A model that reads the acceptance as
 * the outcome writes up findings nobody produced, asks after the work every round, or tells the
 * person when it will be done. This used to be said once, in the result of a background Fork,
 * which is after the call was planned; Delegate said the opposite ("use Jobs to wait"). It is
 * one sentence, held here, and said both where the tool is described and where the call answers.
 */
export const ASYNC_CONTRACT =
  "Started is not finished: the result reaches you by itself as a message — do not poll for it, " +
  "predict or invent it, or promise when.";
