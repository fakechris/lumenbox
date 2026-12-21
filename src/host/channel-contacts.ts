/** A contact only names a sender at one incarnation of a channel. No login, role or box membership. */
export interface ChannelContact {
  identity: string;
  incarnation: number;
  name: string;
  allowed: boolean;
}

export function channelContact(identity: string, incarnation: number, name: string, allowed: boolean): ChannelContact | undefined {
  const colon = identity.indexOf(":");
  if (colon < 1 || colon === identity.length - 1 || (allowed && identity.startsWith("web:")) || identity.startsWith("local:")) return undefined;
  if (!Number.isSafeInteger(incarnation) || incarnation < 1) return undefined;
  return { identity, incarnation, name, allowed };
}
