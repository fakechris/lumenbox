section: Fixed
inv: INV-2364

The "data volume nearly full" notice on Settings → Team now also looks at how much room is left: a large computer disk with tens of gigabytes free is no longer told writes are about to fail, and a personal installation is told to clear or enlarge its disk instead of growing a Kubernetes volume.
