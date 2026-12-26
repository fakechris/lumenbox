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

## Journey outcomes (v1)

Run the same collector and authorize POST /v1/journeys at the reverse proxy only
where intended. Same bearer, JSON content type, 2 KiB limit and 30-day retention
as release health. Inspect the aggregate (no attempt IDs) with:

    node scripts/release-health.mjs journeys /private/health.db
    node scripts/release-health.mjs local-journeys "/path/to/journeys.json"

One JSON object per request. Required: schema (1), id (random lowercase UUIDv4
per attempt, never a session or business ID), platform, version, build, osMajor,
channel and desktop-only os as for release health, plus exactly these fields:

- event: login (scan or sign-in to authentication), first_reply (first question in
  a new conversation to its first visible reply), notification (actual wake to
  successful handling), share (import to accepted send).
- outcome: started, success, failure or interrupted.
- duration: none for started; otherwise lt1s, 1to5s, 5to30s, 30to120s or ge120s.
  Lower bounds inclusive. Never send clocks or raw durations.
- code: none for started and success; network, auth, invalid, timeout, unavailable
  or other for failure; cancelled or abandoned for interrupted.

Keep release fields and id unchanged from start through completion. A new user
attempt gets a new id; retransmission does not. Success and exact retries return
204; invalid samples 400; conflicting outcomes or release/event changes 409.
A terminal implies its start; a late start cannot undo it. Android uses standard
or gms; standard notification samples are rejected, not counted as non-clicks.
Reports group by event and release. Success rate divides successes by all distinct
observed attempts including interruptions and pending starts. Pending does not
mean failed. Histograms split durations by outcome. These are attempt counts,
not people, a delivery rate, or evidence of a user's intent.

Desktop uses the same launch-time policy as release health. It keeps the latest
100 attempts in journeys.json, clears on off or authorization changes, and never
backfills local-only history. Under self-hosting it retries transient delivery
after a minute and on restart with unchanged destination and credential.
Collection is best effort: a killed process may leave a pending start, and an
offline terminal can replace its unsent start. No screenshot, filename, address,
message, user identifier or raw error is included.

Desktop measures the organisation sign-in window until the session cookie,
a native notification click until the shell handles navigation, and the personal
composer (import by attaching files, first question in a loaded conversation with
no prior user message). The reply must match the question or its turn in the
loaded transcript. Switching away can delay observation until the next read.
Remote organisation views and standalone browsers do not get the desktop bridge.

## Following one send from the app to the model

Off by default. Set LUMENBOX_SEND_TRACE=1 **in addition to** a valid self-hosted
health policy before launching Electron. Local diagnostics alone never opt in.
This sends a header to each connected installation (personal loopback or HTTPS
organisation), not to the health service. Only enable it for trusted hosts.
The host needs AGENTBOX_TRACE_URL pointing to your private OTLP collector.
Leave AGENTBOX_TRACE_MESSAGES off: that separate option captures content.
Unset the send flag and restart to stop adding headers. No tracing is needed to send.

Desktop POST /api/prompt and mobile POST /api/v1/conversations and
/api/v1/conversations/{id}/messages use this optional header inside the authenticated transport:

    X-LumenBox-Send-Trace: v1:<platform>:<id>:<submittedAtMs>

Platforms: desktop, ios, android, android-gms. With explicit consent, generate
a fresh random UUID v4 (32 lowercase hex digits without dashes) per send and
stamp its first submission in Unix milliseconds. Reuse the entire value on
transport retry, not on another press of Send. Drop it on withdrawal or after
15 minutes; never regenerate it for a pending retry. It is neither a credential
nor a message ID. Keep existing idempotency keys and bodies unchanged.

In the collector look up the ID as an OTLP trace ID:

- send.received counts authorized submissions reaching the handler, including
  cached replays. send.submit_to_receive estimates elapsed time since first
  submission, including offline time; clock skew can distort it.
- send.queued marks actual admission. send.admission measures time from receipt.
- send.execution records the Agent taking the message. send.queue_wait measures
  time from admission. Count distinct agentbox.execution_id values, not spans:
  steering and several messages may share one running execution.
- send.model links to the existing chat agentbox span for each model attempt.
  Follow its OTLP link for duration and status. Retries and tool rounds can
  produce many links in one execution.

Three receipts and one distinct execution show one observed execution, not
three. Missing stages are unknown, not proof of failure or permission to retry.
Invalid, future and expired headers are ignored. Restart, expiry or an unavailable
collector can break the chain: send spans are never spooled to disk. Set retention
and header redaction independently on your collector and reverse proxy; expiry
does not erase spans already delivered. Client-supplied IDs are diagnostic hints,
not an audit guarantee or proof of exactly-once external effects.
