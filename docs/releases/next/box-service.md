section: Fixed
inv: INV-3209
Routines in a verified personal Box can leave a named service running without holding up later runs. They can reuse the service and stop it through Jobs. Ordinary background commands still wait for a result.
