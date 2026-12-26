section: The work panel
inv: INV-3593

- **Export a piece of work as a trajectory file.** `agentbox usage export <work> [--out <file>]` writes one piece of work as an ATIF 2.0 trajectories file: the main run and every colleague, fork and coding engine under whoever asked for it, each model call and tool call with its times and token counts. It holds no text, arguments or results, and only work you may read is written. The command then lists what was not on record, such as a run with no starting point or a call with no end. The file is readable only by you, and one already there is never written over. LumenBox has to be running. The usage page shows the command, with the work's id, under a piece of work you have opened.
