# @lumenopen/lumenbox-relay

Standalone, stateless, zero-knowledge WebSocket relay server for [LumenBox](https://github.com/fakechris/lumenbox) personal Mac and mobile app pairing.

It stores no database, user keys, or transcripts. All traffic between your Mac and phone is end-to-end encrypted with `Noise_NK` (pairing) and `Noise_IK` (reconnection).

## Quick start

Requires Node.js >= 22.18.0.

```bash
# Run directly with npx
npx @lumenopen/lumenbox-relay

# Or install globally
npm install -g @lumenopen/lumenbox-relay
lumenbox-relay --host 127.0.0.1 --port 8787 --trusted-proxy 127.0.0.1
```

## Options

| Flag | Environment variable | Default | Description |
|---|---|---|---|
| `--host <addr>` | `RELAY_HOST` | `0.0.0.0` | Bind address |
| `--port <num>` | `RELAY_PORT` / `PORT` | `8787` | Listen port (`0` picks a free port) |
| `--trusted-proxy <ip,...>` | `RELAY_TRUSTED_PROXIES` | *(none)* | Comma-separated proxy IPs trusted for `X-Forwarded-For` |
| `--max-conn-per-ip <num>` | `RELAY_MAX_CONN_PER_IP_PER_MIN` | `120` | Max WebSocket upgrades per IP per minute |
| `--max-sockets <num>` | `RELAY_MAX_SOCKETS` | `10000` | Max concurrent WebSocket connections |
| `--max-memory-mb <num>` | `RELAY_MAX_MEMORY_MB` | `0` | RSS watermark in MiB for load shedding (`0` disables) |
| `--admin-host <addr>` | `RELAY_ADMIN_HOST` | `127.0.0.1` | Bind address for the optional dashboard & `/metrics` server |
| `--admin-port <num>` | `RELAY_ADMIN_PORT` | *(disabled)* | Enable the Cacti-style dashboard & `/metrics` on this port |
| `--admin-token <token>` | `RELAY_ADMIN_TOKEN` | *(none)* | Require Basic / Bearer / `X-Admin-Token` auth for dashboard & `/metrics` |
| `--admin-show-ip` | `RELAY_ADMIN_SHOW_IP` | `false` | Show live client IPs in the dashboard table (in memory only; never persisted or exported to `/metrics`) |
| `--stats-file <path>` | `RELAY_STATS_FILE` | *(in-memory)* | Optional RRD ring-buffer JSON file to persist history across restarts |

## Health endpoints

- `GET /health` — returns `200 {"ok":true}`
- `GET /ready` — returns `200 {"status":"ready"}`, or `503` when over socket limit or memory watermark

## Dashboard & metrics (optional)

Enable a zero-dependency, Cacti-style monitoring dashboard on a separate port (kept off the public relay port by default):

```bash
lumenbox-relay \
  --host 127.0.0.1 --port 8787 \
  --admin-host 127.0.0.1 --admin-port 8788 \
  --admin-token "replace-with-random-token" \
  --stats-file /var/lib/lumenbox-relay/rrd.json
```

Access it privately over SSH:

```bash
ssh -L 8788:127.0.0.1:8788 user@your-relay-server
# Open http://127.0.0.1:8788/
```

Endpoints on the admin port:

- `GET /` — Cacti-style HTML/SVG dashboard (live upstream/downstream traffic, active connections, error counts, RSS memory, `1h / 24h / 7d / 30d` RRD windows, and anonymized active connection table)
- `GET /api/stats?window=1h` — JSON snapshot (`1h`, `24h`, `7d`, or `30d`)
- `GET /metrics` — Prometheus metrics exposition

No route IDs, client IPs, public keys, or payloads are stored or displayed in the dashboard or RRD file.

## TLS / Reverse proxy (required for remote phones)

LumenBox requires `wss://` for any non-loopback relay address. Put Caddy, Nginx, or Cloudflare Tunnel in front of `127.0.0.1:8787`:

**Caddyfile example:**

```caddy
relay.example.com {
  reverse_proxy 127.0.0.1:8787
}
```

Then configure the relay URL in the LumenBox Mac app:

- **Settings → Mine → Phones → Custom relay**: enter `wss://relay.example.com` and click **Save and connect**; or
- Set `AGENTBOX_MOBILE_RELAY=wss://relay.example.com` in your environment or `~/.agentbox/config.json`.
