section: Fixed
inv: INV-3529
- What came back for a request while the conversation was on it — a background command's end, a fork's report — and had not been read when the person turned to something else is no longer thrown away. It is kept with the request and read when that is taken up again.
- A background command that ends after its request was already answered is no longer recorded as having been reported: nobody was told, and the record says so.
