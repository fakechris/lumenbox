section: Fixed

- Fixed conversation scroll jumping and flickering while an agent is running with an expanded step fold (`<details>`) above the viewport: `render()` now re-applies chat scroll positioning and clears stale bottom padding after `restoreEdits()` re-opens preserved `<details>` folds, and restores fold focus with `preventScroll: true`.
