section: Upgrading
inv: INV-2368

- The sandbox's browser no longer opens a private-network address by default, with or without an egress relay. To let it open an intranet site through a relay, name the site in the relay's allow list (`agentbox egress --allow intranet.example.com`); an allow list of `*` or no list does not count as naming it. This computer, the cloud metadata service and the sandbox's own control ports are never opened. The image and the daemon change together: recreate the sandbox (`agentbox box up --recreate`) to get both.
- Kubernetes: sandbox pods now carry an Egress NetworkPolicy. A sandbox that has to reach something on the cluster or your network other than the control plane needs a NetworkPolicy of your own that allows it (deploy/kubernetes/README.md shows one). The policy is only enforced by a CNI that implements NetworkPolicy.
