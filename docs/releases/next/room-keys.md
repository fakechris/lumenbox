section: Fixed
inv: INV-3152

- Group access now uses exact channel and room IDs. Existing nonempty room-name lists pause group admission until an administrator replaces them in channels.json. See docs/50, I3. Direct chats and guest restrictions remain in effect.
