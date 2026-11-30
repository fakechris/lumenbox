section: Security
inv: INV-2368

- The browser in a sandbox can no longer be led to an inside address after a page opens. Every stream it makes — the page, each redirect, images and frames, a script's `fetch` or WebSocket, a link the agent clicks — goes through a proxy in the sandbox that judges the address where the name is resolved and dials the address it judged, so a name that answers outside first and inside later is refused the second time. Refused: this computer, private networks, carrier-internal addresses and the cloud metadata service, in every spelling. The agent's result says which address was not opened and why. Before this, only the URL the agent first asked for was checked, on this computer, and a sandbox with no egress relay sent the browser straight out.
- A page can no longer reach the sandbox's own daemon, the browsers' debugging ports or the desktops' screens through the browser. What an agent serves on the sandbox's `localhost` (a development server it started) still opens.
- The fetch used while the sandbox's browser is down goes through the same proxy and checks every redirect itself.
- On Kubernetes, a sandbox's NetworkPolicy now restricts what it sends as well as what it receives: DNS, the control plane, and the internet without the private, carrier-internal and link-local ranges (the cloud metadata service among them).
