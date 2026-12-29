/**
 * How the page takes an answer in (INV-3827), for what it reads and writes by request and no event tells it of.
 *
 * Three rules, and these functions are the one place they are kept (with one small companion, sendOnce, for a press that makes something new):
 *
 *   1. An answer is taken in only while it still answers what is being asked. A place on the page that holds what
 *      was read (a list under its filters, one thing's detail, a form's saved values) has a slot. Each read through
 *      the slot is the question now asked there; the answer to an earlier one, a result or a failure, arriving late
 *      or for another filter or another thing, is dropped. So is the answer to a read asked before a write finished:
 *      what the write left is newer than it.
 *   2. What a write answers is not what a read would. A list read under filters is read again after a write, under
 *      the filters now chosen. Only something read whole, with no filter, may take the write's answer in, and only
 *      when no other write to it was on its way at the same time; otherwise it too is read again.
 *   3. A write says what the person changed, and nothing they did not touch. One worked out from what is held (a list
 *      with one more entry, the other of two choices) is worked out when it is sent, and such writes to one thing go
 *      one at a time: the next is built once the one before is answered, from what that left (INV-3847, INV-3848).
 *
 * The store (page-store.ts) does this for what events keep current; this is for the rest, which is most of Settings.
 * Plain functions shipped to the page as their own source, so the tests and the page run the same code. They name
 * `getJson` as the page's global: nothing here may close over an import.
 */

export interface ReadSlot {
  /** Counts the reads asked: only the answer to the last is taken in. */
  asked: number;
  /** Counts the writes that finished: a read asked before one is older than what it left. */
  wrote: number;
  /** Counts the writes sent, and how many are still on their way: two at once cannot tell which the server took last. */
  sent: number; writing: number;
  /** Writes built from what is held, in the order asked: the first is on its way, the rest wait for its answer. */
  waiting: (() => void)[];
  /** The address of the read asked last, while its answer has not arrived; "" otherwise. */
  asking: string;
}
/** What became of an answer: taken in, a failure told, or dropped as `old` (a later read is asked) or `written` (a write finished since). */
export type ReadOutcome = "got" | "failed" | "old" | "written";
/** What became of a write: its answer taken in, read again instead, or a failure told. */
export type WriteOutcome = "got" | "again" | "failed";

declare function getJson(path: string): Promise<unknown>;

function readSlot(): ReadSlot { return { asked: 0, wrote: 0, sent: 0, writing: 0, waiting: [], asking: "" }; }
/** The slot kept under `name` in what holds the thing read (`holder`), made when first asked for. */
function slotIn(holder: Record<string, any>, name: string): ReadSlot {
  if (!holder[name]) holder[name] = readSlot();
  return holder[name];
}

/**
 * Read `path` as what this slot now asks. `onGot` or `onError` is called only if, when the answer arrives, no later
 * read was asked through the slot and no write to it finished. Resolves with what became of the answer, so a caller
 * that shows "reading" can stop on `written` (what is held is newer) and leave `old` to the later read.
 */
function readLatest(slot: ReadSlot, path: string, onGot: (got: any) => void, onError: (error: any) => void): Promise<ReadOutcome> {
  return askLatest(slot, path, getJson(path), onGot, onError);
}

/**
 * The same for a question that is not a plain read of an address: `request` is already sent, and `asking` names
 * what it asks (what a draw would compare with `readAsking`). A preview posted for a file is one.
 */
function askLatest(slot: ReadSlot, asking: string, request: Promise<unknown>, onGot: (got: any) => void, onError: (error: any) => void): Promise<ReadOutcome> {
  var asked = ++slot.asked, wrote = slot.wrote;
  slot.asking = asking;
  var dropped = function (): "old" | "written" | "" {
    if (asked !== slot.asked) return "old";
    slot.asking = "";
    return wrote !== slot.wrote ? "written" : "";
  };
  return request.then(function (got): ReadOutcome { var why = dropped(); if (why) return why; onGot(got); return "got"; },
    function (error): ReadOutcome { var why = dropped(); if (why) return why; onError(error); return "failed"; });
}

/** What was asked is no longer wanted (the person went back, or chose nothing): its answer, when it comes, is dropped. */
function readDrop(slot: ReadSlot): void { slot.asked++; slot.asking = ""; }

/**
 * Whether the slot is already asking exactly this. A draw that starts the read while nothing is held asks this first:
 * each draw asking again would drop the read before it, and while draws keep coming no answer would ever be taken in.
 * A read after a write, or for another address, does not ask: it is a new question.
 */
function readAsking(slot: ReadSlot, path: string): boolean { return slot.asking === path; }

/** What a write does when it is answered. Success: the slot's earlier reads are dropped, then `whole`, or `again`; then `done`. */
export interface WriteEnd {
  /** Takes the answer in. Only for something read whole that the write answers with, and called only when no other write overlapped. */
  whole?: (got: any) => void;
  /** Reads the thing again: called instead of `whole`, once no write is on its way. A list under filters has only this. */
  again: () => void;
  /** What the success does besides: called every time the write succeeds, after `whole` when that is called. */
  done?: (got: any) => void;
  /** Told the failure. Nothing is sent again; if another write overlapped, `again` follows once none is on its way. */
  failed: (error: any) => void;
}

/** A write to what the slot holds, already sent (`request`), ended as `end` says. */
function writeLatest(slot: ReadSlot, request: Promise<unknown>, end: WriteEnd): Promise<WriteOutcome> {
  var sent = ++slot.sent, overlapped = slot.writing++ > 0;
  var again = function () { if (slot.writing === 0) end.again(); };
  return request.then(function (got): WriteOutcome {
    slot.writing--; slot.wrote++;
    var alone = !overlapped && sent === slot.sent && !!end.whole;
    if (alone) end.whole!(got);
    if (end.done) end.done(got);
    if (!alone) again();
    return alone ? "got" : "again";
  }, function (error): WriteOutcome {
    slot.writing--;
    var others = overlapped || sent !== slot.sent;
    end.failed(error);
    if (others) again();
    return "failed";
  });
}

/** What a write built from what is held does when it is answered: every such write is alone, so its answer is always taken in. */
export interface NextWriteEnd { whole: (got: any) => void; done?: (got: any) => void; failed: (error: any) => void; }

/**
 * A write worked out from what the slot holds, for something read whole that the write answers with. `build` is called
 * when no earlier such write is on its way, so it reads what that one left; it sends the request and returns it, or
 * returns nothing when what is held already says what the person asked for. A refusal is told and the next is built
 * from what is still held. Not to be mixed with `writeLatest` on one slot: that one sends at once.
 */
function writeNext(slot: ReadSlot, build: () => Promise<unknown> | null | undefined, end: NextWriteEnd): void {
  var next = function () { slot.waiting.shift(); if (slot.waiting.length) slot.waiting[0]!(); };
  slot.waiting.push(function () {
    var request: Promise<unknown> | null | undefined;
    try { request = build(); } finally { if (!request) next(); }
    if (!request) return;
    slot.sent++; slot.writing++;
    var ended = request.then(function (got) { slot.writing--; slot.wrote++; end.whole(got); if (end.done) end.done(got); },
      function (error) { slot.writing--; end.failed(error); });
    ended.then(next, next);
  });
  if (slot.waiting.length === 1) slot.waiting[0]!();
}

/**
 * A press that makes something new — a token, an invitation, a collection — makes one: while the request sent for `name` is on
 * its way, another press sends none and gets nothing back. Two things made by one impatient press are two that exist (INV-3887).
 */
function sendOnce(holder: Record<string, any>, name: string, send: () => Promise<unknown>): Promise<unknown> | null {
  if (holder[name]) return null;
  var request = send(), over = function () { holder[name] = false; };
  holder[name] = true;
  request.then(over, over);
  return request;
}

export const pageRead = { readSlot, slotIn, readLatest, askLatest, readDrop, readAsking, writeLatest, writeNext, sendOnce };

/** The functions as the page runs them. */
export const PAGE_READ_JS = Object.values(pageRead).map(fn => fn.toString()).join("\n");
