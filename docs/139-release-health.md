<!-- doc: 139-release-health
     title: Release health and safe startup
     family: guide
     status: current
     updated: 2026-12-26
-->
# Release health and safe startup

Desktop defaults to local only. In Electron's user data directory, release-health.json
contains the current attempt and up to 100 earlier sessions. Set LUMENBOX_HEALTH=off
before launching to delete this file and stop recording. The separate startup-attempts
counter still protects startup: after two unfinished launches, the shell offers to
quit or open with GPU acceleration disabled before bringing up services. A loaded
window resets the counter. A deliberate quit before load does not increment it.
This is a recovery option, not a repair for an incompatible installation.

To inspect this device without running a server, use the following from a source
checkout. The report includes the current session, whose outcome may still be unknown.

    node scripts/release-health.mjs local "/path/to/release-health.json"

## Self-hosting

Use Node 22.13+ and a dedicated service account with a private data directory.
Inject a dedicated random HEALTH_WRITE_TOKEN (at least 32 characters) from a secret
manager. Start one collector per trust domain, never one shared across tenants:

    node scripts/release-health.mjs serve /private/health.db

Expose only POST /v1/release-health through an HTTPS reverse proxy to 127.0.0.1:8788.
Limit request rates and sizes there and disable access/body/header logging. Clients
with the write credential can contribute arbitrary samples, not read reports.
Stop the process to disable intake. Remove the database to erase retained samples.
Records older than 30 days by receipt time expire on ingestion or reporting.

On managed desktops set LUMENBOX_HEALTH=self-hosted, LUMENBOX_HEALTH_ORIGIN
to the HTTPS origin only, and inject LUMENBOX_HEALTH_TOKEN with the dedicated
write credential before launch. Restart to change policy. Only the preceding session
is sent at next launch, only if both launches opted into the same destination.
No redirect following, no historical backfill. Delivery is best effort (three
attempts for transient errors); a device that never returns is not represented.

Schedule the following check in your monitoring system. JSON on stdout groups by
platform, version, build, OS family, major and channel. Exit 2 alerts for at least
20 known samples of a metric and startup failure ≥5%, crash-free ≤99%, or Android
ANR ≥1%. Compare adjacent builds in the report; these are absolute thresholds,
not statistical significance tests. No data is not evidence of a healthy release.

    node scripts/release-health.mjs report /private/health.db

## Session contract v1

One terminal JSON object per cold process launch, at most 2048 bytes, Content-Type
application/json, Authorization: Bearer with the write credential. Retry with the same
random lowercase UUID v4. Within retention, 204 means accepted or already recorded;
409 means conflicting content. Do not retry 4xx except 429.

```json
{"schema":1,"id":"e1531c4a-755e-43cb-8104-ef1c502b0169","platform":"android","version":"0.5.11","build":"123","osMajor":35,"channel":"standard","startup":"ready","session":"crash","anr":false,"safeMode":false}
```

- Required fields as shown. Version has one to four decimal components of one to
  six digits each. Build is a string of one to twenty digits. osMajor is an
  integer 1–999 (Android API level). safeMode is boolean.
- Channels: android standard/gms/dev; ios appstore/testflight/dev; desktop
  stable/beta/dev. Only desktop also requires os: macos/windows/linux.
- startup: failed / (failed + ready); session: clean / (clean + crash).
  Either can be unknown. Android anr: true / (true + false); null when unobserved,
  always null elsewhere. Unknowns are counted separately; zero denominator gives null.
- Optional stackHash: lowercase SHA-256 hex of normalized application frames only.
  No other fields. Never include device IDs, screenshots, user content, paths,
  raw errors or dumps. Missing evidence stays unknown, not a confirmed crash.

Electron groups uncaught shell exceptions by up to twelve application frame locations
without the installation root. Renderer crashes and unexpected server failures can
be counted without a stack. Abrupt process loss may leave an unknown outcome.
Settings restarts and tray restarts are not crashes. The Mac release job archives
the checksum-verified Electron arm64 Breakpad symbols separately as mac-symbols
with the source SHA and decimal build number (short git hash interpreted as hex).
Use these offline with independently obtained matching native evidence; a stack hash
cannot be reversed into a stack. Retain the artifact before CI retention expires.
