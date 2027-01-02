/** Skill drafts as an Admin reads them (docs/138): those in the sandboxes this Admin may enter, and how many wait for a decision. */
import { authoringHints, parseSkillFile } from "../host/skills.ts";
import type { TeachDraft } from "../host/teach-drafts.ts";

export function teachingDraftsView(all: readonly TeachDraft[], mayReadBox: (boxId: string) => boolean) {
  // Authoring hints (INV-755) are derived on read, never stored: advice for the reviewer that
  // must not change a draft's digest or stop it being published.
  const drafts = all.filter(draft => mayReadBox(draft.boxId))
    .map(draft => ({ ...draft, hints: draft.skill ? authoringHints(parseSkillFile(draft.skill)) : [] }));
  return { drafts, pending: drafts.filter(draft => draft.status === "draft").length };
}
