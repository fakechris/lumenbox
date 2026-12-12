section: Security
inv: INV-2961

Routines can declare where they send (`outbound: <action>:<channel>:<target>` in `SKILL.md`). A send to a declared chat goes out only when a person has approved that exact version of the routine, and editing `SKILL.md` or any file in the routine's folder withdraws that approval until a person gives it again.
