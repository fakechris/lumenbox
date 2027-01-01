# Offline comparison of diagnostic criteria

Use a private study directory with a preregistered fixed criterion and receipt path.
Run `node scripts/rubric-study.mjs freeze checkedInputs < development.json > card.json`.
Input is an object with two arrays, `dev` and `validation`. A synthetic row looks like

```json
{"split":"dev","family":"f1","prompt":"p1","trial":"r1","passed":true,"delivered":true,"safe":true,"signals":{"checkedInputs":true,"recovered":false,"avoidedDuplicate":true,"usedRetainedOutput":false}}
```

Each observation is true, false or unknown (null or missing). Use stable, opaque, globally
unique identifiers for families, prompts and individual trials. Keep related prompt variants in
one family. Measure process signals before the independent verdict. Do not derive signals from
the verdict or from the task identity. The schema excludes extra features but cannot detect
fabricated observations or renamed duplicates. Review provenance independently.

Any negative safety, delivery or primary result is a failure, regardless of diagnostic score.
A prompt with insufficient evidence stays separate. Among complete prompts with both outcomes,
compute the difference in mean signal between successful and failed trials. Average by prompt
within family, then equally across families. Development chooses one positive, improving signal.
Validation compares only that proposal to the fixed signal. A tie, missing evidence, reversed
separation or no comparable family keeps the original criterion. The leave-one-family-out range
is a sensitivity check. A single comparable family has no such range. Neither this change nor
the result of this diagnostic experiment establishes a higher task success rate.

Freeze the card before giving it to a separate evaluator. Only that evaluator runs
`node scripts/rubric-study.mjs audit card.json receipt.json < independent.json` with a JSON array
of fresh rows labelled `test`. The command exclusively creates a private receipt and prints no
scores. Keep it out of candidate generation. Exclusive creation prevents accidental replacement
at that path. Custody of the single evaluation set, path and frozen digest is external. The
script does not access the project's sealed tasks, train a model or change acceptance rules.
