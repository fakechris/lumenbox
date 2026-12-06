section: Client API
inv: INV-2758

- `/api/v1` 1.25: when you can see two sandboxes that each have a routine of the same name, each now has its own id (`slug@box`), so a phone can pause, turn on and read the runs of either one; before, both were listed with one id and neither could be reached. A routine whose name only one sandbox has keeps the id it always had. `Routine.boxId` says which sandbox a routine is in, and `slug@box` reaches any routine.
- A paused routine waiting on you in another sandbox now has an inbox item of its own, and every paused-routine item says which routine to turn on again (`routineId`).
