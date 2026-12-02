import { describeTemplate, type BotTemplate } from "../host/template.ts";

export type StagedTemplate = { agentId: string; id: string; version: number; template: BotTemplate };
export type TemplateStagedEvent = {
  type: "template_staged";
  agentId: string;
  agentName: string;
  id: string;
  version: number;
  name: string;
  description: string;
  counts: string;
};

export function registerTemplateStagedNotification(
  host: { onTemplateStaged: ((staged: StagedTemplate) => void) | undefined },
  agentNameFor: (id: string) => string | undefined,
  broadcast: (event: TemplateStagedEvent) => void,
  log: (line: string) => void
): void {
  host.onTemplateStaged = staged => {
    const agentName = agentNameFor(staged.agentId) ?? staged.agentId;
    const counts = describeTemplate(staged.template);
    log(`${agentName} staged template version ${staged.version} (${counts})`);
    broadcast({
      type: "template_staged",
      agentId: staged.agentId,
      agentName,
      id: staged.id,
      version: staged.version,
      name: staged.template.profile.name,
      description: staged.template.profile.description,
      counts,
    });
  };
}
