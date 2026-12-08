section: Security

- The hosted gateway now checks, on every page request and every desktop socket, that the person and their account are still active and that they are still a member: suspending someone, suspending an account or removing a member closes their desktop at once instead of when their sign-in expires, and a lowered role applies immediately.
- In a DingTalk group, a sender without a staff id (an outside contact) is now their own person, not the group: linking one such sender no longer gives everyone in that group the same identity and role.
- DingTalkWrite now writes only into the calendar and documents of the person who asked; an `operator_union_id` naming anyone else is refused.
