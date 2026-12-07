section: Fixed
inv: INV-2801

A box update now fetches the new image before it removes the old container: a pull that fails, stalls or is refused leaves the running box in place instead of taking it offline until the rollback rebuilds it.
