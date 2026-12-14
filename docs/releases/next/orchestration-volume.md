section: Automations
inv: INV-3072
Large Orchestrate plans now queue automatically, including plans over 200 items. The default is four active items per plan. Set AGENTBOX_ORCHESTRATE_CONCURRENCY to adjust it or AGENTBOX_ORCHESTRATE_CONFIRM_AT=20 to keep the old approval threshold. Existing approval requests still wait for an answer.
Plan summaries and results no longer lose their tail at the chat message limit. An unsuccessful summary prevents a plan from reporting full success.
