import { reportTargetProblem } from "../host/routine-resolve.ts";
import { processFields } from "../host/routine-process.ts";

export function automationFile(body: Record<string, unknown>, name: string, instruction: string, runAs?: string, canDeliver?: (key: string) => boolean):
  { code: "routine-needs-schedule" | "routine-needs-pattern" | "routine-trigger-invalid" | "routine-target-invalid" | "routine-main-unavailable"; fileContent?: never; triggerType?: never } |
  { code?: never; triggerType: string; fileContent: string } {
  const triggerType = typeof body.triggerType === "string" ? body.triggerType : "";
  let triggerLines = "";
  if (triggerType === "schedule") {
    const schedule = typeof body.schedule === "string" ? body.schedule.trim() : "";
    if (schedule === "") {
      return { code: "routine-needs-schedule" };
    }
    triggerLines = `schedule: "${schedule.replace(/"/g, '\\"')}"`;
  } else if (triggerType === "webhook") {
    triggerLines = `trigger: webhook`;
  } else if (triggerType === "message") {
    const match = typeof body.match === "string" ? body.match.trim() : "";
    if (match === "") {
      return { code: "routine-needs-pattern" };
    }
    triggerLines = `trigger: message\nmatch: "${match.replace(/"/g, '\\"')}"`;
  } else {
    return { code: "routine-trigger-invalid" };
  }

  const target = typeof body.deliver === "string" ? body.deliver.trim() : "";
  if ((body.deliver != null && typeof body.deliver !== "string") || (target && (triggerType === "message" || reportTargetProblem(target)))) {
    return { code: "routine-target-invalid" };
  }
  if (target && canDeliver && !canDeliver(target)) {
    return { code: target === "main" ? "routine-main-unavailable" : "routine-target-invalid" };
  }
  const firstLine = (instruction.split("\n")[0] ?? "").trim().slice(0, 200).replace(/"/g, '\\"');
  let frontmatter = `---\nname: "${name.replace(/"/g, '\\"')}"\ndescription: "${firstLine}"\n${triggerLines}\n`;

  if (runAs !== undefined) {
    frontmatter += `agent: "${runAs.replace(/"/g, '\\"')}"\n`;
  }
  if (target) {
    frontmatter += `deliver: "${target.replace(/"/g, '\\"')}"\n`;
  }
  if (triggerType === "schedule" && typeof body.timezone === "string" && body.timezone.trim() !== "") {
    frontmatter += `timezone: "${body.timezone.trim().replace(/"/g, '\\"')}"\n`;
  }
  frontmatter += processFields(body) + `paused: true\nauthored_by: web\n---\n`;

  return { triggerType, fileContent: frontmatter + instruction + "\n" };
}
