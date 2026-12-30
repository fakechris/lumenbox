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
