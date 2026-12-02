section: Fixed
inv: INV-2611
Template imports now check the registry-normalized name before creating an agent, so a suffix truncated at the 72-character limit cannot create a duplicate name.
