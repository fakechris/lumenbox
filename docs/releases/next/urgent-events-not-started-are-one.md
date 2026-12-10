section: Fixed
inv: INV-2855

Several urgent events in a row that an agent never got to — it was paused, or its chat was busy — are now one thing. You are told at the first that it was not handled, and the ones after it are counted on the same entry under "Needs you" instead of each being announced again. That entry counts each event once; it used to count an event twice when its run never started. The routine's next run that really starts is told how many events were missed in all: a run that never started no longer uses up that count.
