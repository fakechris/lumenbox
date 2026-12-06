section: Security
inv: INV-2787

- A routine's run history no longer crosses sandboxes. On `/api/v1`, a bare routine id (`payroll`) names only the installation's own sandbox's routine and answers 404 when that sandbox has none, instead of reading another sandbox's routine of the same name; and on the page, `/api/schedules/runs` without a sandbox never picks a routine in a sandbox the person may not enter — they are answered as for a routine that does not exist. Before, runs whose agent had since been deleted, the routine's pause (who and why) and its failure count could reach someone outside that sandbox.
