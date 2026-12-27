import assert from "node:assert/strict";
import { test } from "node:test";
import { mysqlOptions } from "./org-mysql.ts";

test("MySQL remote connections verify the server and reject arbitrary driver options", () => {
  const uri = "mysql://operator@db.example.invalid:3307/organisation";
  const options = mysqlOptions(uri);
  assert.deepEqual(options.ssl, {rejectUnauthorized:true, verifyIdentity:true});
  assert.equal(options.port,3307);
  assert.equal(options.database,"organisation");
  assert.equal(options.multipleStatements,false);
  for (const flag of ["ssl=false","multipleStatements=true","debug=1","socketPath=/tmp/db","ssl-ca=relative","ssl-ca=/a&ssl-ca=/b"]) {
    assert.throws(()=>mysqlOptions(uri+"?"+flag));
  }
  for (const bad of ["mysql://localhost/db","mysql://operator@localhost/","https://operator@localhost/db"]) {
    assert.throws(()=>mysqlOptions(bad));
  }
});
