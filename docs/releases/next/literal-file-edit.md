section: Fixed
inv: INV-4006
File edits now preserve dollar signs and replacement text exactly. The assistant gets an error without a write when matches overlap or the replacement is missing, invalid or identical. An explicit empty string still deletes the match.
