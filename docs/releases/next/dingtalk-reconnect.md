section: Fixed

A DingTalk bot no longer goes deaf after the computer sleeps or the network drops. If a reconnect fails, it is tried again, a little later each time up to once a minute, until the connection is back; before, one failed attempt was the last and the bot answered nobody until the app was restarted. A connection that died without saying so is now noticed and replaced. Settings shows the connection as lost, with the reason, while it is being retried, instead of "connected".
