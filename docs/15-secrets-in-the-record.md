<!-- doc: 15-secrets-in-the-record
     title: R7: secrets an agent reads land in the record in clear
     family: decision
     status: current
     updated: 2026-11-01
-->
# R7: secrets an agent reads land in the record in clear

> **Scope notice.** The credential discussion below records its original context.
> [Box authority](130-box-authority.md) governs sandbox grants today. The historical
> host-only examples cannot rule out explicitly granted business credentials.

**Status: design, not built.** Written to be attacked. Per [docs/13](13-design-review.md)
this is the class that goes to hostile review first — it changes a persisted format, it
crosses several components that each already work, and above all **being wrong here looks
exactly like being right**: a redaction that misses reads like one that worked, and a
redaction that eats a real answer reads like the model being stupid.

---

## What was measured, before anything was designed

### 1. On 1.1 MB of this installation's real records, the obvious design is 0% precise

Eleven credential patterns — AWS access-key ids, GitHub PATs, `sk-` keys, Slack tokens,
Google API keys, Feishu app ids, JWTs, PEM private keys, tokens in URL query strings,
`Bearer` headers, and `key = value` assignments — run over every transcript, conversation,
turn log, activity log, inbox and task file.

**Two matches. Both false. No true positives.**

```
url-token       &key=全国中小企业融资综合信用服务平台
assign-secret   apiKey: process.env.XAI_API_KEY
```

The first is a search query in a URL whose parameter happens to be named `key`. The second
is a code snippet demonstrating the *correct* practice — reading the key from the
environment instead of hardcoding it.

This is the finding the whole design turns on. The naive filter does not have a tolerable
false-positive rate on our corpus; it has an **infinite** one, because the denominator is
zero. Shipping it would delete a Chinese search term from a research answer and mangle a
code example about not hardcoding secrets, in exchange for catching nothing that is there.

### 2. No configured secret has leaked into the records

Every string of 16+ characters in `config.json` — the two live credentials this
installation holds — checked verbatim against every record file. **Zero occurrences.**

So the credentials that were pasted into a chat during development went to the operator's
own terminal, not into an agent's transcript. The vault's one strong property is intact,
and the exposure R7 describes is **latent rather than realised**.

### 3. The existing redaction covers one field

`browser-snapshot.ts` blanks `<input type=password>` values. That is the narrowest
possible version of this: it protects the one place a secret is *typed*, and nothing about
the places a secret is *read*.

---

## What that changes about the ranking

R7 has been described as the heaviest item and as growing on its own. Both remain true of
the **exposure**. Neither is now true of the **urgency of a filter**, because the filter is
the part that does not work.

The honest reading of the measurements: this is a *containment* problem, not a
*detection* problem. Detection is the approach that is measurably wrong.

---

## The threat surface, enumerated

Where third-party or secret-bearing text reaches a durable record:

| path | how it arrives | today |
|---|---|---|
| `bash` stdout | `cat .env`, `env`, `git remote -v` with a token in the URL, a build log echoing a key | first 2 KB in the transcript, **the whole thing in the box spool** |
| `read_file` | the agent opens a `.env`, a `~/.aws/credentials`, a private key | in the transcript |
| `WebFetch` | an API response with a token, a page with a key in a URL | in the transcript |
| browser snapshot / `browser_read` | `href` with a token in the query string, a page body | in the transcript; password *inputs* redacted |
| MCP tool results | anything a third-party server returns | in the transcript, same as any tool |
| channel messages | a person pastes a key into the chat | in the transcript |
| `RunOnHost` | the vault resolves a real secret | **never enters the box**; audited by name |

**A git token goes to git, not to the command (INV-1408).** A secret placed in a host command's
environment is read by every process under it — the build script, a postinstall, the tests —
and any of them may print it; the record above is the last line, not the first. A vault secret
marked `git` (write `git` among its sites in Settings, or `kind: "git"` on the API) is never put
in the environment: `RunOnHost` writes a one-run credential helper and the token in a 0600 file
under a private temporary directory, points git at it through `GIT_CONFIG_*` variables (no
gitconfig is touched), and removes the directory when the command ends. The helper answers
`https` to the hosts the secret names — github.com when it names none — and nothing to any other
host or protocol; the person's own helpers (the keychain) are reset for the agent's command, so
an agent's git reaches only what it was granted. An `erase` from git is reported on the result as
the token being refused by that host. The one exception is a command that is `gh` itself, which
gets the token as `GH_TOKEN`: it is the process the token was for. Without the kind, the old path
stands (`src/host/host-secrets.ts`, `src/host/git-credential.ts`).

Two amplifiers make each of these worse than a line in a file:

- **Backups copy everything.** `backup.ts` already says so in a comment: the credentials
  keep their 0600, "the transcripts do not, and a transcript is where a secret an agent
  read ends up."
- **The spool holds what the transcript truncated, and ships out with upgrade backups.** A
  2 KB transcript remnant points at a full-output file in the box. The truncation is not
  containment; it is a pointer — and `./.spool/` is present in the volume archive taken by
  this afternoon's `box up --recreate`.

---

## Three designs, and why two are rejected

### A. Pattern redaction at the boundary — rejected on our own data

Scan every tool result for credential shapes; replace matches with `<redacted>`.

Rejected because of measurement 1. It is not that the precision is imperfect; it is that
on 1.1 MB of real traffic it produced only false positives. And the failure is
asymmetric in the worst direction: a missed secret is silent, while a false positive is
also silent — the agent simply gets a mangled document and reasons from it. Both failures
look like nothing happening.

Widening the patterns raises the false-positive rate. Narrowing them guarantees the
misses. This is the same trap as the regex grader in `golden.ts`, which failed a correct
answer within an hour of being written, and the rule that came out of that applies
unchanged: **the harness asserts what it can observe or planted itself; anything requiring
an understanding of what text means is not a pattern's job.**

Kept from it: a *small* set of structurally unambiguous forms is worth having — `-----BEGIN
… PRIVATE KEY-----`, `AKIA[0-9A-Z]{16}`, `ghp_…`. These have no legitimate reading. They
are worth an alert, not a rewrite; see D below.

### B. Model-judged redaction — rejected on cost and on trust

Ask a cheap model "does this contain a secret?" before storing.

Rejected because it puts a model call on every tool result (cost and latency on the hot
path), because the judge sees the secret in order to judge it (the leak now has one more
place to be), and because a judge that is wrong is wrong silently — the same failure shape
as A, with a bill.

### C. Containment: keep the value out of the record in the first place

The vault already proves this shape works for the one case it covers: `RunOnHost` resolves
a named secret on the operator's machine, the value never enters the box, and the audit log
records the *name* and the decision rather than the value.

The design is to extend that principle outward instead of building a filter:

1. **Known values are replaced by their names, not detected.** The vault knows its own
   secrets exactly. Any tool result containing a vault value verbatim has that span
   replaced with `<vault:NAME>` before it is stored. Zero false positives by construction —
   there is no pattern, only equality against strings we already hold. This is the entire
   detection story, and it is exact.
2. **Files that are credentials by convention are refused a body, not scrubbed.**
   `read_file` and `bash` on `.env`, `~/.aws/credentials`, `~/.ssh/id_*`, `*.pem`,
   `.netrc`, `kubeconfig` answer with the file's *shape* — that it exists, its size, which
   keys it defines — and not its values. An agent that needs the value needs `RunOnHost`,
   which is where the vault already sends it. A refusal is loud; a scrub is silent.
3. **The spool is the containment boundary, and it currently leaks past it.** Full command
   output lives in the box and is pointed at rather than copied — the right shape. But
   `/home/box/work/.spool` sits inside the `work` volume, and `box up --recreate` tars that
   whole volume into `~/.agentbox-backups/`. Verified in the backup taken by this
   afternoon's upgrade: `./.spool/` is in the archive. So the untruncated output of every
   command an agent ran — the part the transcript deliberately did *not* keep — travels
   out of the box with every upgrade.

   This was the one place in the design where a concrete thing was broken today rather
   than latent. **Fixed in `3c6030c`**, ahead of the rest of the design because it needed
   no part of it: `.spool` is excluded from `backupVolumes`, and `reapSpool` is again the
   only thing that outlives a command. Verified by planting a marker in the spool and
   taking a real `box up --recreate` — spool entries in the work archive went 1 to 0, the
   marker absent, the skills directory still backed up. *(An earlier draft of this document
   asserted the spool was already excluded. It is not. The claim was written from the
   module comment saying the box is disposable, and checked afterwards — which is the
   failure mode this whole document is about.)*
4. **URL query strings lose their credential-named parameters when a URL is *recorded*.**
   `?access_token=…` → `?access_token=<removed>`, applied to the URL as a structured
   object, not to prose. Parsing a URL is exact where matching prose is not — this is the
   `key=中文` false positive's cure: that string was in a URL, and a URL parser knows the
   difference between a query parameter and a sentence.

### D. Alongside C: alert, do not rewrite

For the handful of structurally unambiguous forms in A, and for a vault value found
anywhere unexpected: **say so, and keep the text intact.** A line in the activity log —
"a private key block was stored in agent X's transcript at «time»" — lets a person rotate
the credential, which is the only remedy that actually helps once a secret has been read.
Rewriting the transcript does not un-read it.

This is the same argument as the ingress ledger: the value of the record is that somebody
can find out what happened, and silently altering it destroys that.

---

## What this design does not do, stated plainly

- **It does not stop an agent reading a secret.** It cannot. The agent has a shell as its
  own uid inside the box. Anything reachable by `cat` is reachable.
- **It does not make the transcript safe to publish.** It makes it *less likely* to hold a
  credential, and it names the ones it knows about.
- **It does not detect an unknown secret in third-party text.** Measurement 1 says nothing
  can, at a false-positive rate anybody would accept. This is the design's largest
  admission and the place a reviewer should push hardest.

---

## Blast radius

| where the decision is encoded | migratable afterwards? |
|---|---|
| tool-result storage path (`storableResult`) | yes — changes what future entries hold |
| **existing transcripts on disk** | **no** — already written in clear; only deletion or rotation helps |
| backups already taken | no — same |
| `read_file` / `bash` refusals | yes |
| the vault's value set | yes |

The unmigratable half is why this is worth doing before the corpus grows, and also why the
first action is not code: **rotate what is known to have been exposed** — which, by
measurement 2, is currently nothing in the agent records.

---

## For the reviewer, with the standing instruction to break it

The alternatives already rejected are A and B, with the measurement that killed A. The
revision history is: this is the first design; the entry has been deferred three times on
the grounds that a filter needs designing, and the measurement above is the first evidence
anybody gathered about whether a filter would work.

**Break it with concrete inputs.** Specifically:

1. Name a real secret that C misses and that a person would expect it to catch. C only
   knows vault values and conventional file paths, so the obvious attacks are: a key the
   operator never put in the vault, pasted into a chat; a token inside a JSON API response
   from an MCP server; a credential embedded in a page the browser rendered.
2. Break the exactness claim in C1. What text is equal to a vault value and is *not* the
   secret? (Short values: a vault entry whose value is `admin` would redact the word
   "admin" everywhere. Does C need a minimum length, and what is it?)
3. Break C2's list. Which credential file does not match those globs on a real developer's
   machine, and what does the refusal do to a legitimate task — "read my `.env` and tell me
   which variables it defines" is a reasonable request that C2 partly answers and partly
   refuses.
4. Break D. If an alert names a transcript and a time but the text stays, does the alert
   become a second copy of the problem — a pointer to where the secret is, in a log with
   weaker permissions?
5. Attack the ordering. C1 redacts *before storage*. The value still passed through the
   model's context on the way. Is redaction-at-storage worth anything if the model already
   saw it and can restate it in its own words in the very next entry?

Question 5 is the one this design is least sure about, and a reviewer who answers it
convincingly should be believed over the author.

---

## The review came back, and the design does not survive intact

Adversarial review run 2026-08-26 against baseline `1d9ded6`. Eight ranked findings, two
critical. The one this document flagged as its own weakest point was answered
definitively, and against it.

### 1 (critical). Storage-time redaction is not containment

The attack is three lines and needs no cleverness:

```
RunOnHost({command: "python3 -c 'import os; print(os.environ[\"GITHUB_TOKEN\"])'",
           secrets: ["GITHUB_TOKEN"]})          → stored as <vault:GITHUB_TOKEN>. Good.
bash({command: "printf %s 'ghp_0123…xyz' | base64"})   → stored verbatim. Not good.
```

The mechanism: `turn.ts` stores `results.map(storableResult)` and then pushes the *raw*
results to the model on the next line. The following assistant text and the following
tool *input* are both persisted verbatim. So C1 removes one direct occurrence from one
copy, and the model can put it back in any encoding it likes — base64, URL-encoding,
splitting, hashing, partial quotation — none of which exact matching sees.

The verdict, which this document accepts:

> C1 is still worth something, but precisely this: it removes direct known-value
> occurrences from one durable tool-result copy, its backups, and future transcript replay
> **when the model does not re-emit them**. That is useful at-rest exposure reduction, not
> theatre — but **calling it containment is theatre.**

It also contradicts a premise stated in measurement 2 above: the vault does *not* prove a
value cannot reach the record, because an approved `RunOnHost` can simply print it. And
the vault's audit write is best-effort — a failed audit is swallowed while the resolution
proceeds.

**So the framing changes.** This is not "containment rather than detection". It is
**at-rest hygiene with no transformation guarantee**, and the only thing that would be
containment is a capability proxy: the host performs the privileged operation and never
hands the model the credential at all. That is a much larger piece of work and it belongs
in R4/Scope, not here.

### 2 (critical). C2 cannot police credential files while `bash` exists

`~/.config/gh/hosts.yml` is a real credential file matching none of the globs, and `bash`
reads anything the uid can read regardless. A path list is a convention, not a boundary.

### 3–5. The rejection of A partly applies to C

- **C4 reproduces the exact false positive that killed A.** Stripping credential-*named*
  query parameters would have removed `&key=全国中小企业融资综合信用服务平台`. Parsing the
  URL tells you it is a query parameter; it does not tell you the value is a search term.
- **C1's equality test has false positives too**, and no minimum length fixes it — a short
  vault value redacts an ordinary word, a long one still collides with quoted documentation.
- **A non-vault credential crosses every C mechanism and is stored twice.** C only knows
  what the vault holds; the common case — a key the operator never vaulted — passes
  through untouched.

### 6. The spool fix is narrower than its commit message said — **all three now repaired (`79112a0`)**

Three corrections to work already shipped in `3c6030c`:

- **"The whole output of every command is in the spool" is false.** Spilling starts at
  16 KB; the transcript truncates at 2 KB. Results *between* those thresholds lose their
  tail with **no spool pointer at all** — a gap neither this document nor the commit knew
  about.
- **The exclusion is configuration-sensitive.** `BACKUP_EXCLUDES` is the literal
  `./.spool`, while `SPOOL_DIR` honours `BOXD_SPOOL_DIR`. Point it at
  `/home/box/work/full-output` and the archive carries it again. The test added alongside
  pins the relationship *at the default*, so it gives confidence it has not earned.
- **"A 24-hour buffer" is false.** `reapSpool` runs once at daemon startup, so a daemon up
  for a week holds week-old files.

Repaired, and verified on a rebuilt box with the review's own input. `DURABLE_RESULT_CHARS`
now lives in the protocol because two packages have to agree about it; the transcript cut
and the spill threshold both derive from it, and a test asserts *spill before anything
durable is truncated*. `SPOOL_DIR` is no longer configurable, and its test reads the
declaration rather than the value — a test that reads the same environment as the code
cannot catch that class of bug, which is exactly what the previous one did. Reaping is
hourly as well as at startup.

A 2,500-character command now spills and its result carries the pointer; the file holds all
2,522 bytes. A planted 30-hour-old spool file was reaped on the next sweep while the
current one survived.

### What survived

- Storage-time replacement of *long* known values, as narrow at-rest hygiene.
- The default `.spool` exclusion, for the default configuration.
- Password redaction in browser snapshots — and it covers more than claimed, including
  `autocomplete=current-password|new-password`, not only `type=password`.
- Returning a `.env`'s key names and size while refusing its values, **provided the
  parsing happens outside the model**.
- Alerting without rewriting, which does not duplicate the credential and does preserve
  evidentiary text. Its metadata still needs an authorization boundary.

### And one finding about this document

> **UNVERIFIED FROM REPOSITORY EVIDENCE:** the 1.1 MB corpus measurement, two false
> positives, and zero configured-secret occurrences. The result is stated in `docs/15`,
> but the corpus, scanner, and result artifact are not present in the reviewed tree.

Correct, and it is the sharpest procedural finding here. The measurement that this entire
design turns on was an ad-hoc script run once in a shell and never committed. A number
nobody else can re-run is a claim, not a measurement — which is the same standard this
document applies to everything else.

**Fixed first, before anything else in the design.** `src/host/secret-scan.ts` and
`agentbox scan-records` make the figure reproducible, and the tests pin the two false
positives *as the evidence* — the moment a pattern stops matching them, the case against
pattern redaction quietly evaporates and nobody notices.

Re-run against a corpus that is now broader than the original (43 files, 1.8 MB, taking in
`.json` and `.md` rather than only `.jsonl`):

```
2 credential-shaped string(s) — each needs a human verdict; a match is not a secret:
  assign-secret      apiKey: process.env.XAI_API_KEY
  url-token          &key=全国中小企业融资综合信用服务平台
no held value appears verbatim in any record
```

The finding holds on the wider corpus. Two matches, both false, no true positives, and no
held value anywhere it should not be.

Building it also produced two of its own corrections, both caught by running it rather
than by reading it:

- The first run reported *the credential store as a leak* — "rotate `FEISHU_APP_SECRET`,
  it appears in `config.json`", which is where it is kept.
- The first repair excluded the stores from the exact half only, reasoning that a pattern
  hit there would mean a secret was in a file with no business holding one. That is exactly
  backwards, and the next run proved it by flagging a `cli_…` app id in `config.json`. A
  credential store's business is holding credentials; it is now not scanned at all.

A tool that cries wolf about its own source of truth teaches people to ignore it, on the
one occasion it matters.

---

## The two criticals, measured before designing

Both remaining findings are about paths that could carry a secret. Before designing for
them, the same question this document opened with: **do they carry one now?**

| measurement | result |
|---|---|
| Vault entries | **`vault.json` does not exist.** Nothing has ever been stored. |
| `RunOnHost` calls on disk | **three**, all `cat proof.txt`, none carrying a secret |
| Credential files inside the box (`.aws`, `.ssh`, `.netrc`, `.config/gh`, `.env`, `*.pem`, `id_*`) | **none** |
| Durable box volumes | `/home/box/work` **and `/home/box/.config`** |

The last row is the one that matters, and it was not in the review or in this document.

### Critical 1 — containment: build the cheap half, and wait for the other

The secret-delivery path the containment critique is about **has never carried a secret**.
Designing a capability proxy now would be designing for an audience of zero, which is the
mistake [R21 explicitly declines to make](11-roadmap.md) for bundles. It stays under R4,
and it stays the correct answer when a real use appears — the question a proxy answers is
*which operations may this scope perform with a secret it never sees*, and that question
needs a real operation before it has a real answer.

But one property is available today, is enforceable, and is exactly what R7 is about.
`RunOnHost` takes `secrets: [...]`, so **the harness knows with certainty which results may
contain a credential** — no pattern, no guess, no model judgement. The rule follows:

> **A `RunOnHost` result from a call that was given secrets is not stored in the
> transcript.** The record keeps the command, the secret *names*, the exit code, and a
> marker saying the output was withheld. The model still sees the output — it asked for an
> operation whose answer is the point — but the durable record never holds it.

This is not containment from the model, and the review's argument still applies: nothing
stops the next assistant message restating what it saw. It is containment from the
*record*, applied at the one place with **positive knowledge** rather than at every place
with a suspicion. That is a strictly better trade than pattern redaction, and it is small.

Its honest limits, stated so they are not discovered later: it protects the known channel
and not the model's memory of it; a result the agent genuinely needs to keep must be
written to a file by the command itself rather than read back through the transcript; and
it makes those turns harder to debug, which is the cost being paid deliberately.

### Critical 2 — the path list: withdraw it, and name what the measurement found

The review said a glob list cannot police credential files while `bash` exists. True, and
the measurement makes it moot from the other side: **the box holds none of those files**,
and `~/.config` is a volume *precisely so that logins survive a rebuild*. Persistent
sessions in the box's own browser are a stated feature, not an oversight.

So the premise was wrong. **The box is supposed to hold credentials — that is what a
workstation does.** Adding globs to a read-blocker would defend a boundary that does not
exist: the agent has a shell as its own uid, the container is the boundary, and a refusal
in `read_file` is a speed bump wearing a boundary's clothes. **C2 is withdrawn.**

What survives from it is narrower and worth keeping: refusing to serve a `.env` *body*
while answering "which variables does this define" is a good answer to a real request, and
the review agreed — *provided the parsing happens outside the model*. That is a helpful
tool, not a security control, and it should be described as one.

What the measurement found instead is the thing nobody had written down:

> **`/home/box/.config` is a durable, archived credential store that nobody designed as
> one.** A `gh auth login` run inside the box writes `~/.config/gh/hosts.yml`, which
> survives every rebuild and is copied into every upgrade archive by `backupVolumes`.

This is the spool's shape with the **opposite** conclusion. The spool was excluded because
it is rebuildable and nobody needs it outside the box. The config volume must *not* be
excluded — losing it would destroy the persistent-login feature the whole browser design
rests on. So the action is not a fix. It is a statement:

- The upgrade documentation should say that a volume archive contains whatever the agent
  logged into, because a person deciding whether to copy one somewhere needs to know.
- The box's own preflight already reports what an upgrade would lose; the same surface is
  where "and what it would carry" belongs.

That is the whole action, and it is smaller than either critical suggested — which is the
argument for measuring first rather than designing from a threat model.

## Exact-value hygiene, built (INV-1186, 2026-10-14)

The at-rest half the review left standing is built, wider than "the transcript append site":
`src/host/secret-redaction.ts` replaces every value the vault holds in every record the host
writes and in every model request, on both wires. It is labelled hygiene in the code and in
[docs/10](10-security-backlog.md) S-1, for the reason Critical 1 gave: storage-time redaction
cannot stop a model that holds the raw value from re-emitting it transformed. Containment is
still R4's. Three choices in it answer this document's own findings: exact values only (design
A's patterns stay rejected); short values only where they stand alone, digit-only ones never
inside a date — because the cost of a false positive here is a corrupted record, not a noisy
alert; and a rotated value is kept for 30 days, for redaction only, because the copies written
while it was live are still in the transcript.

