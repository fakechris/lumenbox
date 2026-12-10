section: Fixed
inv: INV-2880

A desktop an agent handed over, and work stopped before it started because the credentials it needs are missing, are now listed under "Needs you" like every other thing that waits on you. They were cards in the conversation alone, so the "N needs you" pill said 1 where the sidebar and the agent's row said nothing, and a reload lost the credentials card altogether.
Handing the desktop back, or putting the credentials in place, takes the item off the pill and the sidebar in the same draw as its card. Each item says what happens if you do nothing: the agent stays where it is until the desktop is handed back, and the work stays stopped until the credentials are in place.
What a template import is missing is still said on the card only: no request waits on it.
