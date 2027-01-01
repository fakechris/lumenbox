---
module: boxd shell-service
tags: [shell, spool, truncation, INV-4015]
problem_type: runtime-error
found: 2027-01-01, INV-4015
---
# A long build loses its last error before the host trims the preview

**Symptom.** An error near exit is missing even though the host keeps both ends of its input.

**Cause.** The daemon used to send only the first 2 MiB. The apparent end was the end of that prefix. A file pointer can also outlive the file.

**Fix.** Keep the start and a circular tail separately for each stream. Save raw bytes before overwriting preview bytes. Retain the saving status after the tail, where the host can preserve it. Old daemons still require reading the saved file to see the actual tail.

**Verify.** Run `node --experimental-transform-types scripts/output-study.mjs --box`. Check the final marker, independently hashed file, expiry, timeout and explicit job. The shell service tests also cover split UTF-8 and failed writes.
