export const AGENT_NAME_MAX_LENGTH = 72;

export const normalizeAgentName = (raw: string): string => raw.replace(/\s+/g, " ").trim().slice(0, AGENT_NAME_MAX_LENGTH).trimEnd();
