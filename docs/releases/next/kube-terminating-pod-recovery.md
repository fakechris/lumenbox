section: Fixed
inv: INV-2895

On a Kubernetes organisation, a personal box whose pod was still shutting down when the server restarted is now re-created once the pod is gone, instead of being reported as running on another configuration and staying down until a second restart.
