section: Automations
inv: INV-2973

A routine run that ends without saying how it went now shows under Needs you, once for as long as its runs keep ending that way, and leaves it when a run says it is done. A routine whose run sends work to a fork that takes longer than ten minutes is no longer marked failed: the run waits for the fork. A late result stays with its original run. The result a routine reports is kept with its run as soon as it is reported, so it is no longer lost when a long conversation is shortened during the run.
