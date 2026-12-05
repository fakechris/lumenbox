section: The work panel
inv: INV-2740

- A file an agent delivers more than once is one entry: the newest delivery, with the earlier ones listed under it as versions (when, and the agent's note), each still kept and openable. Before, every revision was another entry with the same name.
- Pressing a delivered file opens it in place — in the work panel, the Review tab and the card alike, in the desktop app as in a browser — with Download beside it. A kind the page cannot show says so and offers the download. Before, the panel and the Review tab only downloaded, which in the desktop app never opened anything.
- Files are shown by where they are in the work folder (`reports/q3.md`), never as `/home/box/work/...`. A line of the agent's evidence about a delivered file is under that file; other evidence is plain text, no longer drawn as a file that opens nothing.
- A path in the conversation that names a delivered file opens its newest kept copy; a path nobody delivered opens the sandbox's file, as before.
- `/api/v1` 1.14: `Work.deliverables[]` gains `path`, the file's place relative to the work folder; deliveries with the same `path` are versions of one file.
