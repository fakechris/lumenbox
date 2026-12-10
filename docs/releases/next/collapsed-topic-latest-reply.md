section: Fixed
inv: INV-2909

A collapsed chat topic no longer falls back to an earlier reply when an older conversation-list request finishes after the latest one. The newest response now wins, so an agent's final reply and the topic's read state stay on the page instead of going back to "received" until you reload.
