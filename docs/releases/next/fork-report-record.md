section: Fixed
inv: INV-3603
A background fork's report is now kept on the fork's own record for the request that started it, not only as a queued message. It is read the next time that request is worked on, even if the message announcing it was dropped by a stop, a change of topic or a restart, or could not be written. When a request is left waiting on a report that nothing is coming to read, the conversation says so, names the report, and offers to continue or to open the work and stop it. A report too long to keep whole says how much is missing and where the rest is.
