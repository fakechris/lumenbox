/**
 * The sender of a message the system generates about itself.
 *
 * Its own name so these cannot cascade: a failure notice never produces another one, whatever
 * happens to the turn that receives it.
 */
export const SYSTEM_SENDER = "system";
