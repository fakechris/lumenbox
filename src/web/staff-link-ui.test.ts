import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { STAFF_LINK_JS } from "./staff-link-ui.ts";

test("same display name cannot attach a new login to an existing administrator", () => {
  const people = [{ name: "Sam", id: "old", role: "admin", identity: "web:old" }];
  const fields = { setpadd: { onclick: () => assert.fail() }, setperson: { value: "" }, setpname: { value: "Sam" },
    setpid: { value: "web:new" }, setprole: { value: "viewer" }, setpeoplestatus: {} };
  let saves = 0;
  runInNewContext(STAFF_LINK_JS, { people, $: (key: keyof typeof fields) => fields[key], renderPeople() {}, savePeople() { saves++; } });
  fields.setpadd.onclick();
  assert.equal(people[1]?.id, "web:new");
  assert.equal(people[1]?.role, "viewer");
  fields.setperson.value = "old";
  fields.setpid.value = "web:new";
  fields.setpadd.onclick();
  assert.equal(saves, 1);
  fields.setpid.value = "web:extra";
  fields.setpadd.onclick();
  assert.equal(people[2]?.id, "old");
  assert.equal(people[2]?.role, "admin");
});
