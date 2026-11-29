---
module: repository
tags: [arch-ratchet, baseline, file-size]
problem_type: best-practice
found: 2026-10-24, docs/27
---
# A file at its ceiling cannot gain a line: pay for every line with a fold, or move code out

**Symptom.** `npm run check` fails with "src/host/tools.ts is 5483 lines, over its ceiling of 5482: it may only get shorter" after a two-line change.

**Cause.** `arch-baseline.json` lists every production file over 1000 lines at its current length; the effective limit is ceiling − 1 (`wc -l`); the baseline only ever lowers (`--write-baseline`). Since INV-2351 each listed file also holds its characters (`size.chars`, whitespace not counted), and each file with lines over 240 characters the characters on those lines (`width.chars`): "src/web/server.ts has 351885 characters (whitespace not counted), over its ceiling of 351882" is the same failure in characters. Env reads outside `config.ts` / `cli.ts` / the daemons' `main.ts` are ratcheted the same way.

**Fix.** Move the new code into a new module (which has room) and call it from the ceilinged file, paying for the call by removing as many characters from the file. Folding a multi-line comment into one line pays for a line but not for a character: joining lines is no longer a way under the ceiling. After a file shrinks, run `node scripts/arch-ratchet.mjs --write-baseline` so the ceiling follows it down.

**Verify.** `node scripts/arch-ratchet.mjs` prints `[arch] ok`.
