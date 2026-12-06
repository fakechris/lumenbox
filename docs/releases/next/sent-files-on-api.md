section: Client API
inv: INV-2735

- `/api/v1` 1.21: a file the agent sent with its words now opens from a phone, deliverable or not. `Message.attachments` lists the same files as `Message.files`, in the same order, each with an id; `GET /attachments/{id}` answers the file's name, type, size and SHA-256 with a five-minute link to its bytes, by the rules a deliverable's link keeps. The bytes are a copy the host keeps when the agent sends the file, so a file the agent rewrites or deletes afterwards still opens as it was sent. A file sent before this version is listed as `unavailable`; a lost copy is `attachment-missing`.
