section: Fixed
inv: INV-2846

A routine's window that passed while the computer was asleep is now written down, like one that passed while the app was not running: the run list shows how many windows were not run and since when, and the routine's next run is told. Before, a daily routine whose time fell inside a closed lid simply did not happen, with no trace. An interval routine (`@every`) also keeps its rhythm across a restart: trying it by hand no longer moves its next run to a day after the try once the app restarts, and a window that was skipped or only observed is not run again straight after a restart.
