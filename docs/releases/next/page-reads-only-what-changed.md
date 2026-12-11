section: Fixed
inv: INV-2853

The page no longer goes quiet when its connection to the host is lost. It says so at the top while it is reconnecting, opens the connection again by itself when the browser has given up (after the host restarts for an update, or a tunnel drops), and then reads again whatever it missed, so the dots, badges and cards are not left as they were. It also asks the host for less: when an agent finishes a step the page reads the two lists that can have changed instead of everything, and a burst of activity is one read of each.
