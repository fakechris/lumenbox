// MySQL requires bounded index keys. The widest key is three utf8mb4 IDs
// (3 * 256 * 4 bytes). Never truncate keys or use prefix uniqueness.
const widths: Record<string,number> = {
  id:256, member_id:256, principal:700, owner:256, request:500, stream:64,
  identity:700, duty:64, source_id:256, subject:256, department_id:256,
  event_id:256, occurred_at:64, scope_kind:64,
};
export function mysqlStatement(sql: string) {
  if (!sql.startsWith("CREATE TABLE")) return sql;
  const ddl = sql
    .replace(/(\w+) TEXT\b/g, (_,field:string) => {
      const size = field === "stream" && sql.includes("archived INTEGER") ? 512 :
        field === "name" && sql.startsWith("CREATE TABLE org_documents ") ? 128 : widths[field];
      return field + (size ? " VARCHAR("+size+")" : " LONGTEXT");
    })
    .replace(" REFERENCES org_members(id)", "");
  const fk = sql.includes("REFERENCES org_members(id)") ? ", FOREIGN KEY(member_id) REFERENCES org_members(id)" : "";
  return ddl.slice(0,-1) + fk + ") ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin";
}
