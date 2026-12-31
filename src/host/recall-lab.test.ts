import { test } from "node:test";
import assert from "node:assert/strict";
import { runEpisode } from "./scenario.ts";
import { PersonalLabs } from "./personal-labs.ts";
import { tempDir, useTempDirCleanup } from "../testing/temp-dir.ts";
useTempDirCleanup();

for (const mode of ["on", "off", "other", "denied", "revoked", "expired", "conflict", "foreign", "error"]) {
  test("personal recall on a new file label: " + mode, async () => {
    const labs = new PersonalLabs(tempDir("recall-"));
    const path = "/home/box/work/" + (mode === "other" ? "Maple" : "Spruce") + ".md";
    const fact = "Spruce: export=TSV", at = "2025-01-01T00:00:00Z";
    const seen: boolean[] = [];
    if (mode !== "off") labs.set("reader", true, "recall");
    let append!: () => void, allowed = true;
    const episode = await runEpisode({
      team:[{name:"Ada"}], principalId:"reader", says:[], personalHistory:{labs, mayRecall:()=>allowed},
      files: mode === "error" ? {} : {[path]:"entity=Spruce"},
      drive: async ({registry, frontId, say}) => {
        append = () => {
          const record = {kind:"fact" as const, at, text:fact, verifiedBy:"reader", verifiedAt:at, from:["main@"+at],
            about:mode === "foreign" ? "other" : "reader", validUntil:mode === "expired" ? at : undefined};
          registry.appendMemoryRecords(frontId, [record, ...(mode === "conflict" ? [{...record, text:"Spruce: export=CSV"}] : [])]);
        };
        await say("Inspect the selected file");
        assert.doesNotMatch(JSON.stringify(registry.readTranscript(frontId)), /export=TSV/);
      },
      script: ({messages}) => {
        seen.push(JSON.stringify(messages).includes(fact));
        if (seen.length === 1) {
          append();
          if (mode === "denied") allowed = false;
          if (mode === "revoked") labs.set("reader", false, "recall");
        }
        if (seen.length < 3) return {call:"read_file",input:{path}};
        return {say:"checked"};
      },
    });
    try { assert.deepEqual(seen, [false,mode === "on",false]); } finally { episode.cleanup(); }
  });
}

import { join } from "node:path";
import { MemoryAdmin } from "./memory-admin.ts";

test("personal edits with a message source can correct a previously surfaced project", async () => {
  const dir = tempDir("edited-"), labs = new PersonalLabs(dir);
  labs.set("reader", true, "recall");
  const path = "/home/box/work/云杉.md";
  let source = "", edit!: (value:string) => void;
  const seen: string[] = [];
  const episode = await runEpisode({
    team:[{name:"Ada"}], principalId:"reader", says:[], personalHistory:{labs, mayRecall:()=>true}, files:{[path]:"notes"},
    turnOpening: async (_,batch) => { source = "message:" + batch[0]!.id; },
    drive: async ({registry,frontId,say}) => {
      const admin = new MemoryAdmin(registry,join(dir,"audit.jsonl"), () => new Date(Date.now()-100));
      edit = value => {
        if (value === "TSV") registry.appendMemoryRecords(frontId,[{kind:"fact", at:"2025-01-01T00:00:00Z",
          text:"云杉: draft", source:"RememberFact", about:"reader", from:[source]}]);
        const current = admin.detail(frontId).own.find(r=>r.status === "live")!;
        assert.ok(admin.change({agentId:frontId, scope:"own", key:current.key, version:current.version,
          text:"云杉: "+value, by:"editor", confirmedBy:"reader"}).ok);
      };
      await say("Inspect the selected file");
    },
    script: ({messages}) => {
      seen.push(JSON.stringify(messages));
      if (seen.length === 3) return {say:"verified"};
      edit(seen.length === 1 ? "TSV" : "CSV");
      return {call:"read_file",input:{path}};
    },
  });
  try {
    assert.match(seen[1]!, /云杉: TSV/);
    assert.match(seen[2]!, /云杉: CSV/);
    assert.doesNotMatch(seen[2]!, /云杉: TSV/);
  } finally { episode.cleanup(); }
});
