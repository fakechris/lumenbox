section: Fixed
inv: INV-3251
If your Custom Chat Completions gateway fills in every optional tool argument, you can now send `strict: false` in model settings. This can prevent a completed routine from also requesting human help. Other models keep their existing settings.
