section: Security
inv: INV-2811
A connector or skill shared with your organisation no longer carries the sharer's credentials. Passwords in addresses and connection strings, key parameters in addresses, bearer tokens in any case, GitLab and GitHub tokens, cloud keys, signed tokens and secret flags are all replaced by a slot each member fills in, including when one item holds several of them. Whoever approves a shared item now sees what it will run: its address, command and text.
