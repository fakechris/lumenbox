/**
 * The electron-builder `sign` hook for a local build (scripts/mac-local-signing.mjs).
 *
 * electron-builder's own identity lookup accepts only Apple's certificate names, so it cannot
 * pick up the local certificate; it is applied here instead, with the same library
 * electron-builder signs with. The app then carries a code identity that is the same in every
 * local build, and macOS keeps one Login Items row for it instead of one per version.
 */

import { signWithLocalCertificate } from "../scripts/mac-local-signing.mjs";

/** electron-builder calls this with the sign options; it signs the app in place. */
export async function sign(options) {
  await signWithLocalCertificate(options);
}
