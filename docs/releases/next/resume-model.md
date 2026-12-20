section: Fixed
inv: INV-3329
Conversations and routines keep their selected model when work resumes after approval or a restart. If sharing has been withdrawn, the request fails instead of silently using the default model. Agent owners who are not administrators can no longer change the default provider, model or backups. The error now explains who can change them.
