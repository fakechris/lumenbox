import { seedStarterSkills } from "../host/starter-skills.ts";

type SkillBox = Parameters<typeof seedStarterSkills>[0];

export async function seedConnectedStarterSkills(
  host: {
    boxStatus: () => { id: string; name: string; connected: boolean }[];
    boxClientById: (id: string) => SkillBox | undefined;
    skillsFor: (id: string) => { refresh: (force?: boolean) => Promise<unknown> };
  },
  skillsDir: (boxId: string) => string,
  log: (line: string) => void,
  boxId?: string,
): Promise<void> {
  let connected: { id: string; name: string; connected: boolean }[];
  try {
    connected = host.boxStatus().filter(status => status.connected && (boxId === undefined || status.id === boxId));
  } catch (error) {
    log(`starter skills: could not list connected boxes: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  await Promise.all(connected.map(async status => {
    let client: SkillBox | undefined;
    try {
      client = host.boxClientById(status.id);
    } catch (error) {
      log(`${status.name}: could not find box client for starter skills: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (client === undefined) return;
    try {
      await seedStarterSkills(client, line => log(`${status.name}: ${line}`), skillsDir(status.id));
    } catch (error) {
      log(`${status.name}: could not seed starter skills: ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      await host.skillsFor(status.id).refresh(true);
    } catch (error) {
      log(`${status.name}: could not refresh skills after seeding: ${error instanceof Error ? error.message : String(error)}`);
    }
  }));
}
