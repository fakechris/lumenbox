section: Security
inv: INV-2755

- A sandbox handed to somebody else now also loses the previous holder's keys and sign-ins in its home folder outside `~/.config`: `~/.ssh`, `~/.netrc`, `~/.docker`, `~/.gitconfig`, `~/.git-credentials`, `~/.npmrc` and any other tool's `~/.<name>`, with the logins kept in `~/.local/share` and the coding engines' own login files. What the image put there stays, and the sandbox is not rebuilt. Sites imported into its browser are no longer listed once the browser's logins are cleared. An organisation skill the previous holder agreed to keeps running: Settings → Mine now shows that it was their agreement, and when, so the new holder can withdraw it with Decline; the administration record's hand-over line names each such agreement.
