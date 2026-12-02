section: Fixed
inv: INV-2590
Delayed saves and desktop hand-backs can no longer complete a newer pending request for the same setting name or agent; stale AskSecret responses still report a changed request after a new generation appears, rejected batches keep answers only for requests still pending in the same generation, and classic Save, Dismiss, and Hand back failures remain visible by action in the collapsed Activity summary.
