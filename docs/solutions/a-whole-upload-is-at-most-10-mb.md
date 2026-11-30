---
module: boxd
tags: [upload, files, fs-service, upload-part]
problem_type: runtime-error
found: 2026-11-30
---
# A whole upload into the sandbox is at most 10 MB

**Symptom.** A file bigger than 10 MB sent to an agent (from the page, a phone or a chat) fails inside the sandbox with
`… bytes is over the 10485760-byte upload limit`, although the host had accepted it: the phone API documents
20 MB, the page 200 MB.

**Cause.** `POST /fs/upload` takes the whole file as base64 in one JSON body: boxd reads at most 32 MB a request
(`MAX_BODY_BYTES`, main.ts) and `uploadFile` refuses more than `MAX_DOWNLOAD_BYTES` (10 MB, fs-service.ts).
Raising either holds the whole file in the daemon's memory and the host's.

**Fix.** Anything over 10 MB, and anything the host spooled on disk, goes in parts: `POST /fs/upload-part`
(boxd upload-part.ts, protocol/upload-part.ts), 8 MB a part, appended at the offset the partial file reaches
and renamed into place on the last. The host side is `writeIntoBox` (src/web/box-write.ts); every door's files
go through it (chat-files.ts `receiveFiles`). A daemon from before parts answers 404: what fits one upload
still goes whole, anything bigger is refused as `box-needs-update`.

**Verify.** `src/boxd/fs-service.test.ts` (parts in order, confined, not executable, abort leaves nothing) and the 150 MB
test in `src/web/client-api/conversations.test.ts` (the route never holds the body; parts of at most 8 MB).
