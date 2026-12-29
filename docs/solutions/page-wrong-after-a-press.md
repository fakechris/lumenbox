---
module: web
tags: [page, save, postJson, stale, double-press, redraw]
problem_type: runtime-error
found: 2026-12-28
---
# The page is wrong after a press: which symptom points where

**Symptom.** Something was saved, made or tested on the page, and what the page shows afterwards is not what happened. A
reload usually shows the truth. Find the row that matches before reading code.

| What the person sees | Suspect | Where it can still happen |
|---|---|---|
| **1. An old value comes back** after two saves close together; a reload shows the new one. Saving again from that screen can really lose it | a write's answer put into what the page holds, without asking whether a later one was sent | `standingFold` (an agent's files), `customRelaySection`, `renderExtensions`, `imageBlock`, `archiveActs`. Each sends one at a time today: suspect it if that guard is gone, or a redraw gave back an enabled button |
| **2. The confirmation is for another row** than the one pressed last | one place on the page holds "what is being asked", and the last answer to arrive fills it | `manageAsk` (stop, pause or remove work: read the title in the confirmation), `renderOrgConnectorsAdminBlock` (one dialog per press) |
| **3. Two of something**, or an error although it worked ("name already taken") | nothing stops a second press while the first is on its way | `connectorsBlock` (two sign-in windows), `renderCustomMcpWizard` save (the second is refused as a taken name), `exportBlock` (two exports). `hostBlock`, `regionBlock` and `supervisionFormCards` also send twice, with the same values |
| **4. What was typed while saving is gone** | the answer clears the form or draws it again; `postJson` without `keepEdits` also forgets which fields were edited | `standingFold`, `connectorsBlock` (the secret), `renderCustomMcpWizard` save, `deskControls` (Copy replaces the text in the field) |
| **5. A setting nobody touched went back**, often with two tabs or two admins | the form sends every field it shows, as they were when it was drawn | `hostBlock`, `regionBlock`, `supervisionFormCards`, `modelForm` |
| **6. A result, link or secret flashes and is gone** | it was put on what is drawn, not into what the page holds, and the next redraw replaced it | `exportBlock` (download links), `routineRoutePanel`, `inboxRow`. The webhook secret did this (INV-3894) |
| **7. A note or test result is about something else** | the words are made when the answer arrives, from what the form says by then, or the last answer wins | `channelsBlock`, `hostBlock` and the directory blocks hold one note for the whole pane. The supervision model test did this (INV-3895) |
| **8. A button stays grey after an error** | it is disabled on the press and only a redraw brings it back | `boxManagement` (new sandbox token), `diagnosticsBlock` (heap snapshot) |
| **9. A button says the opposite** of what is so (record, keep, take control) | the page keeps its own yes or no and flips it, so another tab or person is not seen | `deskControls` |

**Cause.** Three rules decide what a page may take in from a write (docs/132, kept by `src/web/page-read.ts`). About sixty
calls of `postJson()` still take their answer by hand. All were read on 2026-12-28: those not named above only show a
message, close a form or read the list again, and have no known way to go wrong like this. The rows come from reading the
code; except where a bug is named, they have not been seen to happen.

**Fix.** First look at the browser's network list for that press; it tells the rows apart:

1. *How many POSTs?* Two for one intention: row 3. None: a disabled button (row 8), or a form that thought nothing had changed.
2. *Does the body hold the right values?* A field nobody touched: row 5. The right values, and the server has them: it is only what is shown.
3. *In what order did the answers arrive?* A later request answered first: rows 1, 2 and 7.
4. *One POST, right body, right answer, and still wrong?* A redraw: rows 4 and 6.

Then use what is there: `writeLatest` when the answer is something the page holds (rows 1, 2, 7), `writeNext` when what is
sent is worked out from what is held (rows 1, 5), `sendOnce` when a press makes something new (row 3). For rows 4 and 6 hold
it in the page's state, not on the element. Migrate the site that failed, not all of them.

**Verify.** `node scripts/page-state-guard.mjs --list` prints where every such call is now; its count only falls. A test
holds the requests and answers them in the other order (`heldRequests` in `src/web/next-settings-panes-ui.test.ts`), and
must fail before the fix.
