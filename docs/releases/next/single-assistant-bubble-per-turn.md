section: Fixed
inv: INV-2771

- A turn with multiple tool calls no longer renders each piece of pre-tool narration as its own assistant bubble. Intermediate narration now folds into the expandable steps area (with repeated identical lines deduplicated), leaving one closing assistant reply plus any explicit `Tell` messages, and agents are instructed to acknowledge a mid-turn correction at most once.
