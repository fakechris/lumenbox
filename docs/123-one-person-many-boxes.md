<!-- doc: 123-one-person-many-boxes
     title: One person, many boxes: the phone gathers them, a hand-over moves one whole
     family: decision
     status: current
     updated: 2026-12-05
-->
# One person, many boxes: the phone gathers them, a hand-over moves one whole

2026-12-05. A decision record. It answers two questions the owner asked: how a person who runs
LumenBox on several machines sees them as one, with no server of ours in the middle; and how, in an
organisation, one person holds several boxes, including a box handed over from somebody who left.
It builds on the mobile clients ([docs/110](110-mobile-clients.md) §3.2 and §3.2.1), the
organisation administration record ([docs/111](111-organisation-administration.md), the hand-over
rows) and the box authority rulings in the domain model ([docs/22](22-domain-model.md)).

## 1. The decision in one paragraph

**Boxes are never merged. A person's client gathers the boxes they hold and switches between them.**
In a personal installation each machine stays its own server and the phone keeps one pairing per
machine. In an organisation the server already knows every box a person holds, and the phone reads
them from one place. A box that changes hands moves whole, and what belonged to the person who held
it before — their sign-ins to outside services — ends at the hand-over instead of being left for
the next person to find.

## 2. What exists at `origin/main` 00021379

- **Organisation.** One server, many boxes. Every `/api/v1` `Agent` carries `boxId` and `boxName`,
  so a person who holds three boxes already reads all their agents with one credential. There is no
  list of the boxes themselves, so a client cannot show a box with no agents, a box's state or a
  per-box "needs you" count without deriving it.
- **Hand-over.** An Admin can hand a box to another person (`src/web/personal-box-routes.ts`,
  `PersonalBoxes.transfer`). While the owner can still sign in it moves only on their yes
  (INV-2298); every act is written to the ledger first. The transfer changes the owner and the
  member list and records `handedFrom`. **It touches nothing inside the box**: the work volume, the
  `~/.config` volume and the browser profile keep whatever the previous person was signed in to.
  The page tells the new owner so (`ui.personal.handedFrom`: "Its browser and tools may still be
  signed in as {name}: sign out of those before you use it") — the clean-up is left to the person.
- **Personal.** Each Mac is its own server. A phone pairs by QR through the relay
  (`Noise_NK` once, `Noise_IK` after), and the pairing is a device of that installation's own store.
  Nothing on a Mac knows about another Mac of the same person, and nothing in `/api/v1` names the
  installation beyond `Meta.installation.mode`, so a phone holding two pairings has no stable,
  readable identity to tell them apart by.

## 3. Personal: several machines, no server of ours

Three shapes are in use elsewhere:

| Shape | Who does it | What it takes |
|---|---|---|
| **A. The phone gathers** | remote-desktop and SSH clients, home-automation apps, WorkBuddy | Each machine is paired on its own; the phone keeps a list and switches. Machines do not know each other. |
| **B. Machines know each other** | linked devices in end-to-end messengers, introducer devices in peer-to-peer sync | The first machine makes a personal root key; others join by QR and get a membership signed by it; the member list is a signed, append-only log the machines pass between them through a relay that sees only ciphertext. Pairing a phone with one introduces it to all. |
| **C. Borrow an account** | platform keychains and private cloud databases | The member list lives in the person's own platform account. |

**A is chosen.** It needs no new cryptography: the relay, the `Noise_IK` channel, the device store
and per-device removal are built and stay exactly as they are. It gives the experience asked for —
a list of boxes, each with its state and its own "needs you" count, an *All* view that gathers the
items waiting across them, and a tap to switch. Adding a machine is one more QR; removing a lost
phone is done on each machine it was paired with, which is the cost of having no centre.

**An identity is a key, not a UUID.** A UUID is a name anybody can copy. Where an installation must
be told apart it is by a stable identifier derived from its relay host key (which already exists,
`relay-host-key.json`) and proven by the handshake, with a name the person chose for display.

**B is recorded, not built.** It becomes worth its cost only when boxes must act on each other — an
agent on one machine handing work to another, or one consent holding on every machine. It can be
added on top of A without undoing it: the phone's list would then be filled by an introduction
instead of by one QR per machine. **C is declined**: it ties the product to one platform's account,
and the phones are iOS and Android in equal measure.

## 4. Organisation: one person, several boxes, and a hand-over

- **Holding several boxes is the same picture as personal.** Authority lives on the box and its
  holders are a set of people (docs/22, the 2026-08-29 ruling); one person in several sets holds
  several boxes. The phone shows them as in §3 — the list comes from the server instead of from
  several pairings.
- **A hand-over moves the box whole.** This is how the common directory and repository services
  handle a leaver: ownership changes, contents do not merge. Merging a leaver's box into their
  successor's own would mix two people's memory, files and routines, and the ledger could no longer
  say whose was whose.
- **What was personal to the previous holder ends at the hand-over, by the host.** Their sign-ins to
  outside services — what a skill's `signed_in:` check reports (docs/93 §2a, docs/122), the tools'
  state under `$LUMENBOX_TOOLS/state/<slug>`, the `~/.config` credentials and the browser profile's
  sessions — are cleared when the box changes hands. The next `signed_in:` check then fails, a new
  failure episode opens, and the agent asks the new holder to sign in as themselves. What is the
  work — files, agents, memory, routines — stays. The ledger records what was cleared.
- **Moving one agent, not a box, is a later step.** If a successor wants only some of a leaver's
  agents in their own box, the unit is an agent exported with its brief, skills and routines and
  imported elsewhere, its sign-ins starting empty. Templates and bundles already carry most of it.
  It is not planned now.

## 5. What follows

Proposed as candidates, each an addition under the 1.x rule:

1. **The installation is identifiable** (INV-2751) — `/api/v1` `Meta.installation` gains a stable `id`
   (derived from the relay host key on a personal installation, the server's own on an
   organisation's) and a display `name` the person can set, so a phone can hold several pairings
   and tell them apart. The phones' list, *All* view and switching are client work in their own
   repositories.
2. **The boxes a person holds** (INV-2752) — `GET /api/v1/boxes`: each box the caller holds, with its name,
   state and how many items wait on the caller in it; a box nobody can see answers 404. On a
   personal installation it is the one box.
3. **A hand-over clears the previous holder's sign-ins** (INV-2753) — §4's third rule, with the ledger entry,
   replacing the page's warning with a statement of what was cleared.

Not proposed: machines knowing each other (§3 B), borrowed accounts (§3 C), moving one agent
between boxes (§4).
