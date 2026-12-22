section: Fixed
inv: INV-3416

A routine an agent wrote for itself runs again after an update from before 0.5.5; the agent's own later shell commands had erased the record that it wrote it. A routine that no agent may run now says so in plain words, opens in Automation, and can be dismissed until its next skipped window.
