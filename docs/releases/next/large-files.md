section: Conversations
inv: INV-2492

- Give an agent any file from the conversation, up to 200 MB: a program (a Linux binary with no type), an archive, a video. A picture is still at most 10 MB and must be the picture it says it is. The file streams to the server's disk and into the sandbox in parts, never held whole in memory; its chip shows the upload, then "Putting it in the sandbox…". It lands not executable. The server bounds uploads in flight to 1 GB of disk and removes its copy as soon as the file is in the sandbox, or on a failure or a cancel.
- Files go with a reply: after *Reply* on a request, the chosen files are sent with it. A message of files alone answers the newest request waiting on you, as words do.
- Files over 10 MB from a chat or a phone now reach the sandbox too: before, the sandbox refused anything over 10 MB in one piece. A sandbox from before this release takes files up to 10 MB and says it needs an update for bigger ones.
- Phone and API clients: `SendMessage.text` may be empty when `attachmentIds` names a file (contract package 1.8.3).
