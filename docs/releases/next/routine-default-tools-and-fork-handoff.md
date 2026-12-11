section: Fixed
inv: INV-2957

Unattended routines no longer receive `Fork`, `Orchestrate`, `Delegate`, or `SendToAgent` unless explicitly listed in `allowed-tools`, all built-in catalog routines declare minimal `allowed-tools`, and routines that explicitly allow `Fork` forward their routine trigger context to spawned and resumed child sessions.
