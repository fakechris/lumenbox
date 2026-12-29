section: Fixed
Added a 25-second WebSocket `ping`/`pong` keepalive heartbeat to the relay server so idle host and phone connections stay alive behind reverse proxies (such as Cloudflare's ~100s idle timeout) instead of dropping every two minutes, while cleaning up unresponsive dead sockets.
