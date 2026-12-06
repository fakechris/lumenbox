section: Client API
inv: INV-2751

- `/api/v1` 1.19: `GET /meta` says which installation answered — `installation.id`, stable across restarts and a second pairing and different on every installation, and `installation.name` to show. On a Mac it is the fingerprint of the key the phone's QR code carried and every relay handshake proves, so a phone paired with several Macs can tell them apart and check which one it reached; on an organisation's server it is the server's own id. Phones show the computer's name (an organisation's: its address) until the Owner or an Admin gives it another in Settings → Mine → Phones.
