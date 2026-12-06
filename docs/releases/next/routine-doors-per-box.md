section: Fixed
inv: INV-2784

- Two boxes with a routine of the same name no longer reach each other's through the other doors either. A webhook URL runs the routine of the box it was made for (it could run the other box's), and a call that names no box for a shared name is refused rather than guessed. A failed or stalled routine on the Issues list is filed under its own box, so Retry runs that box's routine and one box's paused routine no longer hides the other's stall from "Needs you". `agentbox routines runs <name>` shows the installation's own box's runs and says which other boxes have one; `--box <id or name>`, or the `name@box` id the API uses, shows that box's. A routine an agent makes starts its run count in that agent's box. An installation with one box sees no change.
