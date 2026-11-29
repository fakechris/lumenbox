#!/usr/bin/env node
// readonly-guard.mjs - says whether SQL only reads.
//
// Usage:
//   node readonly-guard.mjs query.sql
//   node readonly-guard.mjs < query.sql
//
// Exit 0 and one line "read-only: ..." when every statement only reads.
// Exit 1 and one line "refused: ..." when any statement writes, or when the text cannot be checked.
// Exit 2 when there is no SQL to read.
//
// Words inside string literals, quoted identifiers and comments are not keywords.
// Databases disagree on where a string or a comment ends (backslash escapes, "#" comments,
// nested block comments, dollar quotes). So the text is read twice, once each way, and it
// passes only when both readings find nothing that writes. A doubt is a refusal.
// Plain Node, no dependencies.

import { readFileSync } from "node:fs";

const READ_START = new Set(["SELECT", "WITH", "EXPLAIN", "SHOW", "DESCRIBE", "DESC"]);

// A word that writes wherever it stands outside a string or a comment, and why.
const WRITES = new Map([
  ["INSERT", "changes data"],
  ["UPDATE", "changes data"],
  ["DELETE", "changes data"],
  ["MERGE", "changes data"],
  ["UPSERT", "changes data"],
  ["TRUNCATE", "removes data"],
  ["DROP", "changes the schema"],
  ["ALTER", "changes the schema"],
  ["CREATE", "changes the schema"],
  ["RENAME", "changes the schema"],
  ["GRANT", "changes permissions"],
  ["REVOKE", "changes permissions"],
  ["COPY", "moves data into or out of a table or a file"],
  ["CALL", "runs a procedure, which can write"],
  ["EXEC", "runs a procedure, which can write"],
  ["EXECUTE", "runs a statement or a procedure, which can write"],
  ["INTO", "writes the result into a table, a file or variables (SELECT ... INTO)"],
  ["LOCK", "takes locks"],
]);

// Functions that change state although they are called from a SELECT.
const WRITING_FUNCTIONS = new Set([
  "NEXTVAL", "SETVAL", "SET_CONFIG", "PG_TERMINATE_BACKEND", "PG_CANCEL_BACKEND", "PG_RELOAD_CONF",
  "PG_ROTATE_LOGFILE", "PG_FILE_WRITE", "LO_IMPORT", "LO_EXPORT", "LO_UNLINK", "LO_CREATE", "LO_FROM_BYTEA",
  "DBLINK_EXEC", "PG_ADVISORY_LOCK", "PG_ADVISORY_XACT_LOCK", "PG_TRY_ADVISORY_LOCK", "PG_TRY_ADVISORY_XACT_LOCK",
]);

// The two readings. "standard": no backslash escapes, nested block comments, dollar quotes, "--" always a comment.
// "mysql": backslash escapes in strings, "#" comments, flat block comments, "--" a comment only before a space.
const DIALECTS = [
  { name: "standard", backslash: false, hash: false, nested: true, dollar: true, dashNeedsSpace: false },
  { name: "mysql", backslash: true, hash: true, nested: false, dollar: false, dashNeedsSpace: true },
];

class Doubt extends Error {}

/** Splits SQL into statements of tokens: { kind: "word" | "quoted" | "punct", text }. Strings and comments are dropped. */
function tokenize(sql, d) {
  const statements = [[]];
  const push = token => statements[statements.length - 1].push(token);
  let i = 0;
  const n = sql.length;
  const isWordStart = c => /[A-Za-z_\u0080-\uffff]/.test(c);
  const isWordChar = c => /[A-Za-z0-9_$\u0080-\uffff]/.test(c);

  // Reads a quoted run that ends with `quote`; a doubled quote stays inside. Returns the index after it.
  const quoted = (start, quote, backslash) => {
    let j = start + 1;
    while (j < n) {
      const c = sql[j];
      if (backslash && c === "\\") { j += 2; continue; }
      if (c === quote) {
        if (sql[j + 1] === quote) { j += 2; continue; }
        return j + 1;
      }
      j += 1;
    }
    throw new Doubt(`a quoted text that opens near "${sql.slice(start, start + 20).replace(/\s+/g, " ")}" never closes`);
  };

  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];
    if (/\s/.test(c)) { i += 1; continue; }

    // Comments.
    if (c === "-" && next === "-" && (!d.dashNeedsSpace || i + 2 >= n || /\s/.test(sql[i + 2]))) {
      while (i < n && sql[i] !== "\n") i += 1;
      continue;
    }
    if (c === "#" && d.hash) {
      while (i < n && sql[i] !== "\n") i += 1;
      continue;
    }
    if (c === "/" && next === "*") {
      if (sql[i + 2] === "!") throw new Doubt("an executable comment (/*! ... */) runs as SQL on some databases");
      let depth = 1;
      let j = i + 2;
      while (j < n && depth > 0) {
        if (d.nested && sql[j] === "/" && sql[j + 1] === "*") { depth += 1; j += 2; continue; }
        if (sql[j] === "*" && sql[j + 1] === "/") { depth -= 1; j += 2; continue; }
        j += 1;
      }
      if (depth > 0) throw new Doubt("a block comment never closes");
      i = j;
      continue;
    }

    // String literals: '...', E'...' (backslash escapes), N'...', X'...', B'...'.
    if (c === "'") { i = quoted(i, "'", d.backslash); continue; }
    if ((c === "E" || c === "e") && next === "'") { i = quoted(i + 1, "'", true); continue; }
    if (/[NnXxBbUu]/.test(c) && next === "'" && !isWordChar(sql[i - 1] ?? " ")) { i = quoted(i + 1, "'", d.backslash); continue; }

    // Dollar-quoted strings: $$...$$ or $tag$...$tag$.
    if (c === "$" && d.dollar && !isWordChar(sql[i - 1] ?? " ")) {
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (tag) {
        const end = sql.indexOf(tag[0], i + tag[0].length);
        if (end < 0) throw new Doubt(`a dollar-quoted text ${tag[0]} never closes`);
        i = end + tag[0].length;
        continue;
      }
    }

    // Quoted identifiers are names, never keywords.
    if (c === '"') { const end = quoted(i, '"', d.backslash); push({ kind: "quoted", text: sql.slice(i, end) }); i = end; continue; }
    if (c === "`") { const end = quoted(i, "`", false); push({ kind: "quoted", text: sql.slice(i, end) }); i = end; continue; }

    if (c === "\\") throw new Doubt("a backslash command is a client command, not SQL");

    if (c === ";") { statements.push([]); i += 1; continue; }

    if (isWordStart(c)) {
      let j = i + 1;
      while (j < n && isWordChar(sql[j])) j += 1;
      push({ kind: "word", text: sql.slice(i, j) });
      i = j;
      continue;
    }

    push({ kind: "punct", text: c });
    i += 1;
  }
  return statements.filter(tokens => tokens.length > 0);
}

/** The reason a statement is not read-only, or undefined when it only reads. */
function writes(tokens) {
  let k = 0;
  while (k < tokens.length && tokens[k].kind === "punct" && tokens[k].text === "(") k += 1;
  const first = tokens[k];
  if (first === undefined || first.kind !== "word") return "it does not start with a keyword";
  const head = first.text.toUpperCase();
  if (!READ_START.has(head)) {
    if (WRITES.has(head)) return `${head} ${WRITES.get(head)}`;
    if (head === "SET" || head === "RESET") return `${head} changes session or server state`;
    return `it starts with ${head}; only SELECT, WITH, EXPLAIN, SHOW and DESCRIBE read`;
  }
  for (let t = 0; t < tokens.length; t += 1) {
    const token = tokens[t];
    if (token.kind !== "word") continue;
    const word = token.text.toUpperCase();
    // A qualified name (t.update) or a named argument is a name, not a keyword.
    const before = tokens[t - 1];
    if (before !== undefined && before.kind === "punct" && before.text === ".") continue;
    const after = tokens[t + 1];
    if (word === "FOR" && after !== undefined && after.kind === "word" && /^(UPDATE|SHARE|KEY|NO)$/i.test(after.text)) return `FOR ${after.text.toUpperCase()} takes row locks`;
    const reason = WRITES.get(word);
    if (reason !== undefined) return `${word} ${reason}`;
    if (WRITING_FUNCTIONS.has(word) && after !== undefined && after.kind === "punct" && after.text === "(") return `${token.text}() changes state`;
  }
  return undefined;
}

/** { ok: true, line } or { ok: false, line }. */
function check(sql) {
  let count = 0;
  for (const dialect of DIALECTS) {
    let statements;
    try {
      statements = tokenize(sql, dialect);
    } catch (error) {
      if (error instanceof Doubt) return { ok: false, line: `refused: cannot check this SQL: ${error.message}` };
      throw error;
    }
    if (statements.length === 0) return { ok: false, line: "refused: there is no SQL statement here" };
    for (let s = 0; s < statements.length; s += 1) {
      const reason = writes(statements[s]);
      if (reason !== undefined) {
        const which = statements.length > 1 ? `statement ${s + 1} of ${statements.length}` : "the statement";
        return { ok: false, line: `refused: ${which} is not read-only: ${reason}` };
      }
    }
    count = Math.max(count, statements.length);
  }
  return { ok: true, line: `read-only: ${count} statement${count === 1 ? "" : "s"}` };
}

{
  let sql;
  try {
    sql = process.argv[2] !== undefined ? readFileSync(process.argv[2], "utf8") : readFileSync(0, "utf8");
  } catch (error) {
    process.stderr.write(`no SQL read: ${error.message}\n`);
    process.exit(2);
  }
  if (sql.trim() === "") {
    process.stderr.write("no SQL read: the input is empty\n");
    process.exit(2);
  }
  const result = check(sql);
  if (result.ok) {
    process.stdout.write(`${result.line}\n`);
    process.exit(0);
  }
  process.stderr.write(`${result.line}\n`);
  process.exit(1);
}
