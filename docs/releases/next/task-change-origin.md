section: Fixed

Replace implicit task/routine state inference with explicit contracts: stamp every `TaskChange` with `origin` (`person` / `agent` / `system`) from a single `task-actors` registry, unify routine lifecycle notifications under an exhaustive `RoutineLifecycleEvent` union, preserve `blocked` status on pursuit completion, and clear stale channel timeout blocks when a subsequent turn succeeds.
