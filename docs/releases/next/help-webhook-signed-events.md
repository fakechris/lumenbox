section: Organisation administration
inv: INV-3000

An organisation can now receive a signed event at its own HTTPS address whenever something needs a person: a routine run that is blocked, failed, unreported or asking for help, an approval waiting more than fifteen minutes, an agent stuck in a loop, a chat that cannot be reached, or a spend alert. Each event has a stable id and a versioned schema, and a second event says when the problem has cleared. Admins set the address, rotate the signing secret, send a test event and see recent deliveries in Settings → Team. A failing address is retried like a chat message and shows once under Needs you. The routine help webhook setting from the previous change keeps working and is now signed.
