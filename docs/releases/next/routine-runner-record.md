section: Automations
inv: INV-3421

Which agent a routine runs as is now a record the host keeps for each routine, set when an agent saves its own routine, when you make one on the page, or when you assign a runner. It no longer depends on which agent last wrote into the routine's folder: another agent editing a file there neither stops the routine nor changes who runs it. A routine made on the page keeps its agent when the sandbox's default agent changes, an agent's routines survive its being renamed, and the Routines page and the scheduler always name the same runner. Existing routines keep the agent that was running them. A routine whose file names an agent nobody set for it still does not run, and now says how to set one.
