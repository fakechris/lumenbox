section: Fixed
inv: INV-2626
Closing LumenBox, or removing or changing a connector, now ends everything that connector's server started, not only its first process. A server that was a launcher for another program (`npx`, a wrapper script, the sandbox itself on Linux) could leave that program running with nothing to stop it, and a connector stopped in the moment it was starting was started anyway.
