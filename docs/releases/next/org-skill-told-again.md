section: Fixed
inv: INV-2744

- When a box is rebuilt and a tool an organisation skill installed is gone, its agent is told to install it again. Before, an agent told once about a skill's install or sign-in was never told again, even after the check failed; now each check runs on every sync, and the agent hears it once each time a check that passed starts failing.
