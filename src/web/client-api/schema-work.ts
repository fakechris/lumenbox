/** Optional aggregate over exactly the rows visible to the caller. */
import { ACTIVITIES } from "../../host/work-display.ts";
import { object } from "./schema-types.ts";

export const WORK_COUNTS = object("All visible matching work before pagination, when includeCounts=true. waitsOnMe overlaps the activity buckets.", {
  running: { type: "integer", description: "Executing or checking." },
  queued: { type: "integer", description: "Queued, including answers awaiting pickup." },
  waiting: { type: "integer", description: "Waiting, paused, proposed, assigned or awaiting review." },
  blocked: { type: "integer", description: "Blocked, including handoffs and questions." },
  ended: { type: "integer", description: "Finished or stopped." },
  unknown: { type: "integer", description: "Stage unavailable." },
  waitsOnMe: { type: "integer", description: "Requires the caller's attention." },
}, [...ACTIVITIES, "unknown", "waitsOnMe"]);
