/**
 * A person's sign-ins on the rebuilt Settings → Team pane (INV-2352): revoking one of them. The classic page's words
 * for the question, kept. No space beside a {blank} in the Chinese.
 */
export const UI_SIGN_INS: Record<string, readonly [string, string]> = {
  "ui.next.team.signIns.count": ["{n}个登录身份", "Sign-ins ({n})"],
  "ui.next.team.signIns.revoke": ["撤销…", "Revoke…"],
  "ui.next.team.signIns.revokeAsk": ["移除{name}的登录身份{identity}？对方仍是成员。", "Remove {identity} from {name}? They remain a staff member."],
  "ui.next.team.signIns.revokeSure": ["撤销这个登录身份", "Revoke this sign-in"],
  "ui.next.team.signIns.revoked": ["{name}不能再用{identity}登录", "{name} can no longer sign in with {identity}"],
  "ui.next.team.signIns.retired": ["已不能用来登录", "no longer works for signing in"],
  "ui.next.team.signIns.only": ["这是对方唯一的登录身份：要收回，请移除这个成员。", "Their only sign-in: to take it away, remove the person."],
  "ui.next.team.signIns.onlyAdmin": ["唯一的管理员必须保留一个能用的登录身份。", "The only admin must keep a sign-in that works."],
};
