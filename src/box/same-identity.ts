/** Whether two reports of a box's daemon are the same build and protocol: a change means the box was replaced or upgraded (INV-2549). */

import type { BoxClient } from "./client.ts";

export function sameBoxIdentity(left: BoxClient["identity"], right: BoxClient["identity"]): boolean {
  if (left === undefined || right === undefined) return left === right;
  return left.protocol === right.protocol && left.protocolMin === right.protocolMin && JSON.stringify(left.build) === JSON.stringify(right.build);
}
