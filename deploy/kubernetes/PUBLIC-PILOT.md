# Controlled browser and native access for a DingTalk organisation

Use one organisation server replica. Finish setup privately, configure the
organisation's internal DingTalk application and link the approved employees
to the roster. Verify the app belongs to the intended enterprise. A wrong
application selects a different directory. Use a dedicated HTTPS hostname
with no old service workers, shared cookies or cached application pages.

The optional listener is off by default. In the organisation Deployment set
`AGENTBOX_EXPOSURE=public`, `AGENTBOX_PUBLIC_URL` to the exact HTTPS origin,
`AGENTBOX_TRUSTED_PROXIES` to the direct TLS proxy addresses,
`AGENTBOX_PILOT_CLIENTS` to `any` for roaming employees or to approved client addresses, and
`AGENTBOX_PILOT_DINGTALK_CHANNEL` to the exact configured channel ID. Register
the HTTPS callback ending in `/auth/<channel-id>/callback` with DingTalk.
With `any`, the login page is reachable from every network. A trusted proxy,
a single valid client IP, DingTalk employee verification and roster membership
are still mandatory. Omitting the policy stops startup when the listener is enabled.
For address lists use comma-separated IP addresses or CIDRs with nonzero
prefixes. Use the smallest ranges possible. Never trust a shared pod subnet.
The immediate peer must be a named proxy. It must overwrite Host with the public
authority, X-Forwarded-Proto with https and X-Forwarded-For with a single
verified client IP. Missing, untrusted or chained values receive an empty 404,
including on the sign-in page. Check actual source IP preservation at the edge.
Leave gateway identity forwarding disabled. Keep a private recovery path.
A failed prerequisite can stop the server. Test configuration on a staging
copy first. Do not change the internal Service, probe or box routes.

Create a separate ClusterIP Service for the HTTPS ingress only. The example
below assumes an ingress-nginx controller and organisation boxes sharing the
server namespace. Adapt the namespace and pod labels together. Verify that
no other policy permits ingress from the controller to port 7777. Policies
are additive. Replace the general ingress policy in the private staging
environment first. Retain any separate, required private administration paths
only after confirming that they cannot be reached through this controller.

```yaml
apiVersion: v1
kind: Service
metadata:
  name: organisation-pilot
  namespace: agentbox
spec:
  selector:
    app.kubernetes.io/name: agentbox-organisation
  ports:
    - name: web
      port: 7780
      targetPort: 7780
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: agentbox-organisation-ingress
  namespace: agentbox
spec:
  podSelector:
    matchLabels:
      app.kubernetes.io/name: agentbox-organisation
  policyTypes: [Ingress]
  ingress:
    - from:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: ingress-nginx
          podSelector:
            matchLabels:
              app.kubernetes.io/name: ingress-nginx
              app.kubernetes.io/component: controller
      ports:
        - { protocol: TCP, port: 7780 }
    - from:
        - podSelector:
            matchExpressions:
              - { key: agentbox/box, operator: Exists }
      ports:
        - { protocol: TCP, port: 7777 }
```

Before admitting testers

- Route every path on that hostname to the pilot Service. Remove any external
  route to the original Service, including wildcard hosts and fallback rules.
  Keep port 7777, databases, box endpoints and administrative services private.
  Verify actual firewall and CNI enforcement. Allow the ingress controller
  to reach only 7780. Keep the original service available to its internal clients.
- Apply the chosen client policy. Pin Host,
  replace forwarding headers, enforce HTTPS, disable proxy caching and set
  private, no-store on all responses at the edge. Disable access logs containing
  queries, cookies or redirect locations. Limit request rates and connections.
  Support streaming and WebSocket upgrades.
- With `any`, verify that an employee can switch networks and an anonymous visitor still cannot read data. With an address list, confirm that clients outside the allowlist receive an empty 404, even with a valid browser session. Check the anonymous page, external contact, employee outside the roster,
  authorised administrator, sign-out and removal using test accounts. Confirm
  the directory returns explicit employee status. Missing status denies access.
  In a browser, an employee verified by DingTalk but not yet on the roster
  should see a pending receipt (HTTP 202), not a session. Repeat the scan
  and verify a single request in the Admin overview. Approve it there and
  sign in again. External contacts and unknown employee status must not
  generate requests or see a receipt.
  In the mobile app, repeat these checks through the organisation's native
  sign-in. A verified applicant gets `asked_to_join` at code exchange, without
  device credentials, until approved.
  Check that the ingress has no proxy-generated error pages or public asset cache.
- Verify the normal internal service and box traffic separately. Test device
  discovery and sign-in separately as described below. Keep invitations private.

The login link necessarily reveals DingTalk, a client identifier and a callback
address. The provider may display application or organisation branding. Use an
upstream allowlist if these must stay private. Local roster and session validity
are checked on each request and every 15 seconds on streams. DingTalk employment
is checked at sign-in. Revoke local access immediately on departure. Browser grants expire
after one hour or a process restart. A browser with valid credentials can see
whatever its roster role permits.

To stop the test, close external access first, remove the pilot Service and unset
both pilot variables. Restore the previous private settings and restart.
Never redirect traffic to the original Service as a fallback.

## Reviewing refused access

Use the organisation sign-in audit or its existing audit export. Check the
source address, the proxy peer, the result and the reason together.

| Audit category | Meaning |
| --- | --- |
| `pilot-login` | Successful DingTalk sign-in or a rejected login flow, including failed callback validation. Repeated failures can temporarily delay further login from the same address. |
| `pilot-admission` | The identity provider did not confirm an employee or the person lacked roster approval. |
| `pilot-api` | The entrance refused a browser API request or a connection upgrade before handing it to the application. |

Repeated admission and API refusals are grouped per source. A limited record
in those two categories means repeated audit entries are suppressed temporarily.
Neither category consumes the login retry budget. Administrator alerts are
muted for 15 minutes per category after a notification. Ordinary role denials
inside the web application keep their existing audit behavior. Requests outside
the permitted network receive no application response body and do not enter the
sign-in audit. Monitor those at the trusted proxy.

## Native clients and standalone Nginx

The organisation QR names this installation's HTTPS origin, not a shared
callback service. The unauthenticated discovery responses expose version,
build, installation identity, enabled capabilities and the selected DingTalk
provider. Use an IP allowlist if those details must remain private.

1. Upgrade the pilot listener first. Merge [the Nginx example](pilot-nginx.conf.example)
   into the existing TLS configuration, replacing the old versioned-API deny
   rule, **not** the bot map, rate limits, connection limits or network policy.
   Pin one host, keep only the pilot upstream, use a rejecting default virtual
   host and run `nginx -t` before reloading. Keep URI queries out of logs,
   including upstream error tracing. Do not route all of `/api/v1/` to port 7777.
2. Without cookies check `GET /api/v1/meta` and `GET /api/v1/auth/providers`
   return JSON. Only the configured channel should appear. Check the bot
   policy still blocks both, and `/bootstrap`, `/mcp`, `/api/v1/auth/pair`,
   `/api/v1/devices` and `/api/operator-session` return 404 at the edge.
3. Start at `POST /api/v1/auth/oauth/start` with state and S256. Open the
   returned same-origin `/auth/<channel-id>?device=...` in the system browser.
   The registered DingTalk callback stays on this server. A verified employee
   receives a one-use code and state at `lumenbox://oauth/callback`,
   `lumenbox://login/complete` or an explicitly registered HTTPS app link.
   Exchange with the original verifier and redirect URI at
   `POST /api/v1/auth/oauth/exchange` on the scanned origin. A restart during
   login discards pending codes; start again. Only rostered employees get
   device credentials at exchange. No web session is issued.
4. Verify `GET /api/v1/me` and conversations with the device bearer,
   `POST /api/v1/auth/refresh` and `POST /api/v1/auth/logout`. Device access
   follows normal rotation and revocation, not the one-hour browser grant.
   Changing origin, channel incarnation or DingTalk app requires signing in
   again. Test removal during streaming. Private credentials, browser cookies
   and service tokens cannot substitute for a pilot device. Downloads require
   a live pilot device's short-lived file link. Device management, native
   desktop tickets and administrative pause/resume are not published.
   The browser still uses `/enter` and its own grant and role checks.

## Offline check before opening the entrance

For the single-organisation layout above, prepare a local Kubernetes JSON
`List` of **all** Services, Ingresses and NetworkPolicies in the application
namespace. Include the private Service and the controller's route. Do not
include Secrets or other kinds. The reference check expects the labels shown
above and a single TLS host with an explicit certificate secret reference.
The root Prefix must use the numeric Service port 7780.

```sh
node scripts/check-pilot-ingress.mjs trial.example agentbox ingress-nginx < resources.json
```

The arguments are the public hostname, application namespace and controller
namespace. Exit 0 means the supplied resources passed these checks. A missing
resource, an ambiguous selector or an unsupported layout requires manual review.
This command reads stdin only. It cannot establish inventory completeness,
actual pod labels, CNI enforcement, DNS, forwarding headers, TLS termination,
Gateway API routes, host ports or cloud firewall rules. Verify those separately.

## Trial capacity

The pilot listener accepts up to 256 concurrent sockets, with 10 seconds for
headers and 120 seconds to receive a request. The request timeout covers
uploading the body. Established streams keep their own lifetime policies.
A rolling minute allows 24 login starts per forwarded client address and
90 per instance. Callback processing has separate limits of three concurrent
attempts per address and eight per instance. Each identity provider request
has a ten-second deadline. At capacity a new attempt returns the same
sign-in page for browser entry or HTTP 429 for OAuth start. Both native
start and browser handoff consume start capacity. Already admitted users do not need a new login for each request.
Keep request, connection and upload limits at the TLS proxy. Users sharing a
VPN egress address share the per-address budget. IPv6 clients in the same
/64 share both limits. Keep ingress rate limits in place for distributed traffic.

## Sign-in branding

The public sign-in page shows the installation name and a DingTalk button.
Without a brand file the name is LumenBox. Set `AGENTBOX_BRAND_FILE` to an
operator-managed JSON file and restart the organisation service. For example

```json
{
  "name": "North",
  "title": "North Workspace",
  "description": "North team workspace",
  "logo": "symbol.png",
  "favicon": "tab.svg"
}
```

Only `name` is required. The title defaults to the name, description to the
title, and favicon to the logo. Title, name, description and images are public.
Use a PNG or static SVG up to 128 KiB each in the same directory. Use a simple
filename without a directory or URL. Copy projected files to regular files
before startup. Symbolic links are rejected. Export SVG as paths without scripts,
external references or embedded stylesheets. Use unquoted local references
such as `url(#gradient)`. Remove private artwork metadata
before deployment. The server embeds the selected images in the HTML. It does
not send the configuration file or a client-side branding script. Keep the
existing CSP and do not intercept the application's 401 responses at the proxy.
