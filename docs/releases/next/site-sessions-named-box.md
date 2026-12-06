section: Fixed
inv: INV-2757
Importing or revoking a site's sign-in for a named sandbox now reaches that sandbox's browser; before, the cookies went to the installation's own sandbox while the record named the other one. A named sandbox that is not connected is refused instead of falling back to the default.
