section: This computer
inv: INV-2393

- Settings → 本机 (This computer) is where you let agents use the Mac the app runs on: one switch, "Let agents use this computer", and the list of folders connected for each agent. In the app on that Mac you connect a folder for one agent with the system's folder window, read-only until you press Allow changes, and disconnect it from the same row; a folder connected for Ada is not available to Bob, and `.env` files, keys and certificates in it are not read. On a phone or another device the page shows the same list, whether the Mac is online and when it last was, and says connecting is only in the app there.
- While the switch is on, the app runs this computer's native environment itself and starts it again if it stops, at most five times before it says why on that page; quitting the app stops it. The tools agents use in connected folders come in a later release.
