/**
 * How the page takes an answer in (INV-3827), for what it reads and writes by request and no event tells it of.
 *
 * Two rules, and these functions are the one place they are kept:
 *
 *   1. An answer is taken in only while it still answers what is being asked. A place on the page that holds what
 *      was read (a list under its filters, one thing's detail, a form's saved values) has a slot. Each read through
 *      the slot is the question now asked there; the answer to an earlier one, a result or a failure, arriving late
 *      or for another filter or another thing, is dropped. So is the answer to a read asked before a write finished:
 *      what the write left is newer than it.
 *   2. What a write answers is not what a read would. A list read under filters is read again after a write, under
 *      the filters now chosen. Only something read whole, with no filter, may take the write's answer in, and only
 *      when no other write to it was on its way at the same time; otherwise it too is read again.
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
  /** The address of the read asked last, while its answer has not arrived; "" otherwise. */
  asking: string;
}
/** What became of an answer: taken in, a failure told, or dropped as `old` (a later read is asked) or `written` (a write finished since). */
export type ReadOutcome = "got" | "failed" | "old" | "written";
/** What became of a write: its answer taken in, read again instead, or a failure told. */
export type WriteOutcome = "got" | "again" | "failed";

declare function getJson(path: string): Promise<unknown>;

function readSlot(): ReadSlot { return { asked: 0, wrote: 0, sent: 0, writing: 0, asking: "" }; }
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

export const pageRead = { readSlot, slotIn, readLatest, askLatest, readDrop, readAsking, writeLatest };

/** The functions as the page runs them. */
export const PAGE_READ_JS = Object.values(pageRead).map(fn => fn.toString()).join("\n");
