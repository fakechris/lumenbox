---
module: release
tags: [boxd, packaging, config]
problem_type: runtime-error
found: 2026-12-27, INV-3695
---
# The headless daemon exits before health checks

**Symptom.** The CommonJS bundle exits in `fileURLToPath` with an undefined path on both Linux architectures. The build itself succeeds.

**Cause.** Reading numeric environment variables through host configuration pulled the host database and build information into the daemon. The host module evaluates `import.meta.url` at load time.

**Fix.** Share the numeric parser in `config-number.ts`. Pass the environment from the daemon or display module. Keep host configuration imports out of those modules.

**Verify.** Run `npm run build` and the release check. The actual daemon must answer its headless health request and the bundle must pass the absolute path check.
