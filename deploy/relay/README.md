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

## Health endpoints

- `GET /health` — returns `200 {"ok":true}`
- `GET /ready` — returns `200 {"status":"ready"}`, or `503` when over socket limit or memory watermark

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
