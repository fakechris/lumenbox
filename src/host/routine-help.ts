/** Only fixed host text can leave the installation. No model-provided secret, address or link. */
export const helpText = {
  credential: {
    en: "Missing credentials. Check Settings → Team → Secrets or connect the missing service. Never send credentials in chat. Resume the routine after setup.",
    zh: "缺少凭据。请在设置的团队密钥页补齐凭据，或连接缺失的服务，再恢复任务。请勿在聊天中发送凭据。",
  },
  risk: {
    en: "A serious risk needs review. Check the routine before continuing.",
    zh: "发现重大风险，请查看本次任务记录，确认后再继续。",
  },
  input: {
    en: "Only you can supply the missing information. Check the routine and provide the required input.",
    zh: "任务缺少只有你能提供的信息。请查看任务记录并补充。",
  },
};
export type HelpKind = keyof typeof helpText;
export type RoutineHelp = { kind: HelpKind; owner?: string; alertId?: string };

export function isHelpKind(value: unknown): value is HelpKind {
  return typeof value === "string" && Object.hasOwn(helpText, value);
}

export function maySeeHelp(help: RoutineHelp | undefined, person?: string, admin = false): boolean {
  return help === undefined || (help.owner === undefined ? admin : help.owner === person);
}
