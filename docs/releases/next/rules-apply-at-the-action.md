section: Fixed
inv: INV-3431

Changing a rule no longer stops work that was already under way and makes its requester authorise it again. Rules apply, as they are now, to each action when an agent tries it: an action a new rule forbids is refused there, one that now needs approval asks there, and work the rule does not touch goes on. Work still stops for good when a person stops it, and waits when the person who asked for it can no longer direct work. Anything that was waiting for re-authorisation only because the rules had changed is no longer held after the upgrade.
