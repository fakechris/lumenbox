section: Automations
inv: INV-3003

On an organisation, a routine that keeps failing is no longer paused unless an Admin chose a number of failures before pausing. It keeps its schedule and waits longer between runs while it fails, up to an hour, and runs at its usual pace again after one success. You are told once when it starts failing and once when it recovers, in the app and on the help webhook. Webhooks and messages it listens for still run it straight away.
