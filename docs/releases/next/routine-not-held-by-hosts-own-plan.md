section: Fixed
inv: INV-2675

- A routine could stop running in a conversation for good, every window skipped as "waiting on an earlier request in this chat (unfinished plan)". A run the host picked back up after a restart that ended with a todo still open was recorded as work waiting for somebody, and nobody was behind it to answer or stop it. Such a run now ends when its turn ends, its card closes, and a conversation already held this way is released when the host starts.
