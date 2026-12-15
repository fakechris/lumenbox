section: Security
inv: INV-3205
The host can now check a personal sandbox's live instance, ownership, mounts and routing. Kubernetes requires dedicated work and config claims. With ReadWriteOnce, a storage administrator must guarantee exclusive use and annotate each claim with `agentbox/isolated-for` set to the full box ID. Without this evidence, existing approval checks remain in place.
