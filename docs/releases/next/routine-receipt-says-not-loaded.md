section: Fixed
inv: INV-3469

When an agent wrote a scheduled task whose schedule could not be read, it was told the task had started in observe mode, while the task was never loaded and never came due. The agent is now told, in the same words the Skills page shows, that the file was written and is not loaded, and why. The same applies to any other reason a skill file does not load, such as a missing description.
