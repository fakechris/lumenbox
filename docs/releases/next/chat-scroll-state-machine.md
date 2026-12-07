section: Fixed

- Consolidated chat scroll tracking into a single `chatScroll` state machine (`follow` vs `reading`), removing the separate `dockStart` closure `atEnd` that could desynchronize with `ResizeObserver`, restoring scrolled-up positions via DOM element anchors (`captureJumpPlace`/`restoreJumpPlace`), preventing premature `chat.jump` consumption before transcript load, and assigning unique `data-fold-key` identifiers to step and peer `<details>` folds.
