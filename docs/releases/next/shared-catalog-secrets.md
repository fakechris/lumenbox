section: Security
inv: INV-2811
A connector or skill shared with your organisation no longer carries the sharer's credentials. Passwords in addresses and connection strings, key parameters in addresses, bearer tokens in any case, GitLab and GitHub tokens, cloud keys, signed tokens and secret flags are all replaced by a slot each member fills in, including when one item holds several of them. Items shared before this update are cleaned the same way when it starts. Whoever approves a shared item now sees what approving publishes: its address, command and text.

Correction to 0.4.24: "Org required" items were never installed for members, and their secrets were never filled in. Promoting an item to required is no longer offered; an item already marked required is shown as a shared item, used by each member who turns it on.
