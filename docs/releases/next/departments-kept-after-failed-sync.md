section: Fixed
inv: INV-3885
Organisation: after a directory sync that fails, the departments stay listed under sandbox quotas and under usage and budgets, with the limits set for them, and both pages say they are from the list before; the budget page also says what a department budget does until a sync succeeds. Before, one failed sync took the department rows away although the last complete list was kept; giving out anything new still waits for a sync that succeeds.
