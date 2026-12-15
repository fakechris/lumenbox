# Reporting a security problem

Please report a vulnerability in LumenBox privately, not in a public issue:

**https://github.com/fakechris/lumenbox/security/advisories/new**

Only the maintainers see a report there. Say what you found, the version (`agentbox --version`
or Settings → About), how to reproduce it, and what it lets someone do. You will get an
acknowledgement within three working days and a first assessment within ten. We fix what we
can confirm, credit you in the advisory unless you ask us not to, and publish the advisory when a
fixed release is out.

Please give us a chance to ship a fix before you publish, and do not test against an installation
that is not yours.

## What is in scope

The remote surface especially: the web server and its sign-in, the client API (`/api/v1`), device
credentials and pairing, the phone relay, the push gateway, the control plane's gateway, desktop
streams, and the boundary between a box and the machine that runs it. What each exposure level
promises is in [docs/106 §5](docs/106-stable-surface-and-client-api.md); what we know is still
open is in [docs/10](docs/10-security-backlog.md) — a report of something listed there as open is
still welcome if it goes further than the page says.

The [LumenBox threat model](THREAT_MODEL.md) describes the system's trust boundaries, attack
surface, and security invariants.

A Box with root-capable agents is one trust domain. Browser approvals cover the managed
browser requests only. A program in the same Box can interact with the browser separately.
When the orchestrator also lives there, its signing key shares that domain. Do not rely
on the signature to isolate that orchestrator from Box administrators or root-capable
agents. Keep independent approvals and resources requiring isolation in a separate trust
domain. See [Box authority](docs/130-box-authority.md).

## What ships with each release

The third-party components the app carries, with their licences, are listed in
`dist/third-party-licenses.txt` inside the app and written by `npm run build:licenses`.
