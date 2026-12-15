section: Fixed
inv: INV-3120

- Owners and organisation admins can update a running personal Kubernetes sandbox from Settings → Sandboxes. Review the current and configured images before confirming. The update checks for active work, keeps the same volumes and attempts to restore the previous image if verification fails.
