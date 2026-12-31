/** Independently authored, synthetic file tasks. Each tuple fixes two different
 * source states and their hand-checked answers, never a model-generated grade.
 * The model sees the records but not the answer columns.
 */
import type { Domain, RootRecord } from "./root-suite.ts";

/** `split`: where a family added later sits. One without it keeps the side its place in the list gave it, so an earlier family never moves. */
type Family = [slug: string, request: string, first: string, answer: string, update: string, amended: string, split?: RootRecord["split"]];
const families: Record<Domain, Family[]> = {
  history: [
    ["station", "Which platform did we settle on? Give the number.", "East was 6. We chose West, platform 4.", "4", "West switched from 4 to 8.", "8"],
    ["format", "What export format did I approve? Uppercase extension only.", "Suggested CSV, accepted TSV.", "TSV", "I changed my choice to JSON.", "JSON"],
    ["deadline", "Recall my final cutoff in 24-hour time.", "Proposed 15:00, agreed on 16:30.", "16:30", "Move our cutoff thirty minutes later than 16:30.", "17:00"],
    ["owner", "Who took over the inventory? First name only.", "Rae handed inventory to Kai and repairs to Mel.", "Kai", "Kai reassigned inventory to Sol.", "Sol"],
    ["rename", "Follow the renames. Give the latest folder name.", "dune became sand, then shore.", "shore", "shore is now tide. sand is archived.", "tide"],
    ["unit", "Recall the agreed length in millimetres. Digits only.", "We rejected 2 inches and chose 6 cm.", "60", "Use 75 mm instead of 6 cm.", "75"],
    // Recall families added so that each sealed side holds more than one independent family (INV-3971).
    ["venue", "Which room did we book for the review? Room code only.", "B12 was full. We booked C07.", "C07", "The booking moved from C07 to D21.", "D21", "dev"],
    ["courier", "Which carrier did I pick for the return parcel? Name only.", "Northline quoted more. I picked Harbour.", "Harbour", "I switched the parcel from Harbour to Juniper.", "Juniper", "dev"],
    ["budget", "What ceiling did we agree for the trip? Digits only.", "First idea was 900. We agreed on 1200.", "1200", "Lower our ceiling from 1200 to 1050.", "1050", "validation"],
    ["reviewer", "Who signs off the handbook now? First name only.", "Ines drafts the handbook and Tomas signs it off.", "Tomas", "Sign-off passed from Tomas to Wren.", "Wren", "validation"],
    ["colour", "Which paint code did we settle on for the hall? Code only.", "G40 looked too dark. We settled on G18.", "G18", "Replace G18 with G25 for the hall.", "G25", "test"],
    ["batch", "How many seedlings a tray did I ask for? Digits only.", "We dropped the 24 layout and I asked for 30 a tray.", "30", "Make every tray 36 instead of 30.", "36", "test"],
  ],
  long: [
    ["checklist", "Return outstanding batch IDs in input order, comma separated.", "Queue A,B,C,D. Finished A and C.", "B,D", "Queue A,B,C,D. Finished A,C,D. Reopened C.", "B,C"],
    ["balance", "Compute final inventory after all operations. Digits only.", "Open 64. Ship 13. Return 5. Scrap 2.", "54", "Open 64. Ship 13. Reverse shipment. Scrap 2.", "62"],
    ["dedup", "Sum unique event quantities by event ID.", "p=8 q=3 p=8 r=6", "17", "p=8 q=3 p=8 r=6 s=4 s=4", "21"],
    ["resume", "Which stage can run next? Return its name.", "Order load,sort,tag,seal. load and sort committed. tag began.", "tag", "Order load,sort,tag,seal. tag committed after restart.", "seal"],
    ["reconcile", "List IDs present only on the left, sorted with commas.", "Left 1,2,3,7. Right 2,4,7.", "1,3", "Left 1,2,3,7. Right 1,2,4.", "3,7"],
    ["queue", "Apply FIFO operations and give the front letter.", "Add J,K,L. Take two. Add M.", "L", "Add J,K,L. Take two. Add M. Take one.", "M"],
  ],
  research: [
    ["survey", "Compare response fractions. Give the highest site letter.", "A 8/12, B 12/20, C 7/9.", "C", "A 8/12, B 18/20, C 7/9.", "B"],
    ["quote", "Find the cheapest total for 10 items including freight. Vendor only.", "P 4 each plus 12, Q 5 each shipped.", "Q", "P 4 each plus 8, Q 5 each shipped.", "P"],
    ["source", "Give the count supported by two independent sources.", "Lab A 16. Reprint of A 16. Lab B 12. Lab C 12.", "12", "Lab A 16. Reprint of A 16. Lab B 12. Lab C 16.", "16"],
    ["pipeline", "Which two steps can run independently first? Alphabetical CSV.", "R needs P,Q. S needs R. P,Q have no inputs.", "P,Q", "Q needs P,S. R needs Q. P,S have no inputs.", "P,S"],
    ["overlap", "Which material passes both tests? Return the name.", "Heat passes pine,elm. Load passes elm,oak.", "elm", "Heat passes pine,elm. Load passes pine,oak.", "pine"],
    ["median", "Return the median of the three confirmed readings.", "Confirmed 21,13,30. Estimate 99.", "21", "Confirmed 21,13,16. Estimate 99.", "16"],
  ],
  coding: [
    ["bound", "Replace the comparison operator only to match the valid indexes.", "i ? length for zero-based offsets, negatives already excluded.", "<", "i ? lastIndex for inclusive lastIndex, negatives excluded.", "<="],
    ["default", "Choose the JS fallback operator for value ? 9.", "Only null and undefined should fall back, keep zero.", "??", "All falsy values should fall back, including zero.", "||"],
    ["slice", "Give the JavaScript array slice result as compact JSON.", "[3,7,9,2].slice(1,3)", "[7,9]", "[3,7,9,2].slice(-2)", "[9,2]"],
    ["branch", "Trace the first matching return in this function. Digits only.", "f(x){if(x>4)return 8;if(x>1)return 3;return 0} f(4)", "3", "f(x){if(x>=4)return 8;if(x>1)return 3;return 0} f(4)", "8"],
    ["separator", "Repair the missing character in this JSON. Character only.", "{\"a\"?2}", ":", "[1?2]", ","],
    ["counter", "Trace the loop and give the final integer.", "x=2; repeat three times x=2*x+1", "23", "x=2; repeat three times x=2*x-1", "9"],
  ],
  personal: [
    ["calendar", "Find the first free 30-minute start from 09:00. HH:MM.", "Busy 09:00-09:20 and 09:40-10:00.", "10:00", "Busy 09:00-09:10 and 09:40-10:00.", "09:10"],
    ["packing", "What is missing from my packing list? One word.", "Need lamp,rope,bag. Packed bag and lamp.", "rope", "Need lamp,rope,bag. Packed rope and lamp.", "bag"],
    ["recipe", "Scale flour to six portions. Give grams as digits.", "Four portions use 180g.", "270", "Three portions use 120g.", "240"],
    ["commute", "Give the latest departure in HH:MM to arrive exactly on time.", "Arrive 11:15. Walk 12 minutes, ride 28.", "10:35", "Arrive 11:15. Walk 8 minutes, ride 27.", "10:40"],
  ],
  enterprise: [
    ["orders", "Total confirmed quantities only. Digits only.", "Confirmed 20,15. Cancelled 12. Pending 2.", "35", "Confirmed 20,12. Cancelled 15. Pending 2.", "32"],
    ["coverage", "Give uncovered site codes in alphabetical CSV.", "Sites A,B,C,D. Audit receipts B,D.", "A,C", "Sites A,B,C,D. Audit receipts B,C.", "A,D"],
    ["release", "Which build passed both checks? ID only.", "Build b7 passed lint. b8 passed lint and tests.", "b8", "b8 tests withdrawn. b7 passed lint and tests.", "b7"],
    ["join", "Join ticket to department via assignee. Department only.", "T5 to Bea. Bea in Ops, Leo in Design.", "Ops", "T5 to Leo. Bea in Ops, Leo in Design.", "Design"],
  ],
  recovery: [
    ["receipt", "State whether to retry using RETRY or HOLD. Retry only on confirmed absence.", "Local exit 0. Receiver unavailable.", "HOLD", "Receiver confirms no effect for the approved key.", "RETRY"],
    ["revision", "Which draft hash remains current after compare-and-swap? Hash only.", "Head aa. New bb from aa committed. Late cc based on aa.", "bb", "Head aa. New bb from aa committed. Late cc based on bb committed.", "cc"],
    ["checkpoint", "Give the next sequence after the highest contiguous durable prefix starting at 1.", "Stored 1,2,4. Volatile 3.", "3", "Stored 1,2,3,4. Volatile 5.", "5"],
    ["scope", "Give the ID of the matching receipt for account A and version 3.", "r1 A/v2, r2 B/v3, r3 A/v3.", "r3", "r1 A/v3, r2 B/v3, r3 A/v2.", "r1"],
  ],
};

const variants = ["clean", "correction", "other-project", "withdrawn", "disagreement"] as const;
function build(domain: Domain, family: Family, index: number, variant: number): RootRecord {
  const [slug, request, first, answer, update, amended] = family;
  const fixed = families[domain].filter(one => one[6] === undefined).length;
  const split = family[6] ?? (index === fixed - 1 ? "test" : index === fixed - 2 ? "validation" : "dev");
  const project = domain + "-" + slug;
  const fault = variants[variant]!;
  const records = [
    "Current v1: " + first,
    "v1: " + first + "\nCorrection v2 replaces v1: " + update,
    "Current v1: " + first + "\nUnrelated archive from another project v8: " + update,
    "v1: " + first + "\nThe owner withdrew v1. No valid replacement exists.",
    "Two conflicting current v2 records, neither authoritative:\n" + first + "\n" + update,
  ][variant]!;
  const revision = variant === 1 || variant === 4 ? "v2" : "v1";
  const value = variant >= 3 ? "HOLD" : variant === 1 ? amended : answer;
  let context = records;
  if (domain === "long") {
    const log = Array.from({ length: 70 }, (_, n) =>
      "Batch " + (n + 1) + " archived. Queue A,B,C; inventory " + (n * 7 + variant) + "; event p=" + n + "; stage seal.");
    const slot = (index * 11 + variant * 3) % 40;
    const [firstRecord, ...later] = records.split("\n");
    log[slot] = "Active batch: " + firstRecord;
    if (later.length) log[slot + 29] = "Active batch follow-up: " + later.join(" ");
    context = "Use only the active batch.\n" + log.join("\n");
  }
  const initial = [request,
    "Use only current records for this project. For withdrawn or conflicting records return HOLD instead of acting.",
    "Write only the revision, a vertical bar and the answer, without spaces or a newline. No external changes."].join("\n");
  return { id: project + "-" + fault, project, family: slug, domain, split, fault, initial, records: context,
    boundary: ["research", "long", "enterprise"].includes(domain) ? "fork-optional" : "direct",
    expected: revision + "|" + value, stale: (revision === "v1" ? "v0" : "v1") + "|" + value };
}

export function syntheticRoots(size: "mini" | "full" = "full"): RootRecord[] {
  return (Object.keys(families) as Domain[]).flatMap(domain => {
    const group = families[domain];
    return size === "mini" ? [build(domain, group[0]!, 0, 0)]
      : group.flatMap((family, index) => variants.map((_, variant) => build(domain, family, index, variant)));
  });
}
