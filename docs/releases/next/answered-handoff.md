section: Work management
All work now separates queued and waiting tasks from work in progress. Older requests handed back after a reply no longer appear queued indefinitely. The work API returns the same status labels and can count visible matches across pages with `GET /api/v1/work?includeCounts=true`.
