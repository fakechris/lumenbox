section: Client API
inv: INV-2758

- `/api/v1` 1.25: a routine in a sandbox other than the installation's own now has an id of its own, `slug@box`. Two sandboxes that each have a routine of the same name can each be paused, turned on and have their runs read from a phone; before, both were listed with one id and neither could be reached. `Routine.boxId` says which sandbox a routine is in.
- Upgrading: routines in a sandbox other than the installation's own get their new ids once, at this upgrade (an organisation, or an installation with an attached second sandbox). A phone holding the old id is told it is not found and reads the new one from the routine list. An installation with one sandbox keeps every id it had.
- A paused routine waiting on you in another sandbox now has an inbox item of its own, and every paused-routine item names the routine to turn on again (`routineId`).
