section: Fixed
inv: INV-2754

- With more than one sandbox, **Pause**, **Turn on** and the mode button on the Automations page now act on the routine in the sandbox it lives in. They used to rewrite the installation's own sandbox's routine of the same name, or fail with "Could not read …" when it had none. When two sandboxes each have a routine of one name and a request does not say which, it is refused instead of guessed; `PATCH /api/v1/routines/{id}` switches a routine in another sandbox the person may see, and answers 404 for a name two of them share.
