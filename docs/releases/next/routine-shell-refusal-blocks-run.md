section: Security
inv: INV-2973

When a routine tries to send to a chat it declares with a shell command and is refused for lack of a person's approval, that run now ends as blocked and shows under Needs you, even if the routine then reports it was done. A send target assembled while the routine runs (from an environment variable, a download, or text built in the shell) is still not recognised from the command.
