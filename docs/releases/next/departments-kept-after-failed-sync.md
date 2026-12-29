section: Fixed
inv: INV-3885
Organisation: after a directory sync that fails, the departments stay listed under sandbox quotas and under usage and budgets, with the limits set for them, and the quota page says they are from the list before. Before, one failed sync took the department rows away although the last complete list was kept; giving out anything new still waits for a sync that succeeds.
