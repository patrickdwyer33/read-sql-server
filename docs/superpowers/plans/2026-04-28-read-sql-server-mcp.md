# read-sql-server MCP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the read-sql-server Claude Code plugin: a Node.js MCP server that connects to SQL Server via SQL Auth and exposes 7 schema-discovery + 3 structured-data tools, distributable through the pattymarket marketplace.

**Architecture:** ESM Node.js MCP server using `@modelcontextprotocol/sdk`. Pure-logic modules (identifiers, filters, safety) are unit-tested with the built-in `node --test` runner; DB-touching code uses a thin executor abstraction so unit tests don't need a live SQL Server. Integration tests against a Docker SQL Server instance are gated on env vars.

**Tech Stack:** Node.js (ESM, `"type": "module"`), `@modelcontextprotocol/sdk`, `mssql`, `dotenv`, `zod`. Tests: `node --test` (zero deps).

**Reference spec:** `docs/superpowers/specs/2026-04-28-read-sql-server-mcp-design.md` (committed at `c162485`).

---

## File Structure

| Path | Responsibility |
|---|---|
| `package.json` | ESM module declaration; deps: `@modelcontextprotocol/sdk`, `mssql`, `dotenv`, `zod` |
| `.gitignore` | exclude `node_modules`, `.env`, `*.log` |
| `.claude-plugin/plugin.json` | plugin metadata + `mcpServers` entry pointing at `${CLAUDE_PLUGIN_ROOT}/server.js` |
| `README.md` | install steps, env vars, security model, install-permission flow |
| `server.js` | MCP entry: combined startup check, tool registration, request dispatch |
| `src/connection.js` | env-var validation, dotenv CWD load + diagnostic, mssql `ConnectionPool` factory, TLS warning |
| `src/identifiers.js` | live-metadata lookup (table existence + columns), `[bracketed]` quoting with `]]` escape |
| `src/filters.js` | structured `Filter[]` → parameterized WHERE; IN-cap at 500; LIKE-metachar escape for `name_like` |
| `src/safety.js` | wrap query batches with TRANCOUNT-guard + isolation + LOCK_TIMEOUT + BEGIN TRAN/ROLLBACK; per-cell 64 KB truncation |
| `src/tools/discovery.js` | 7 discovery tools: `list_databases`, `list_schemas`, `list_tables`, `describe_table`, `list_routines`, `get_object_definition`, `dump_schema` |
| `src/tools/data.js` | 3 data tools: `sample_rows`, `count_rows`, `distinct_values` |
| `tests/identifiers.test.js` | unit tests |
| `tests/filters.test.js` | unit tests |
| `tests/safety.test.js` | unit tests |
| `tests/startup-check.test.js` | unit tests for combined dep+env startup gate |
| `tests/discovery.test.js` | unit tests with mock executor |
| `tests/data.test.js` | unit tests with mock executor |
| `tests/integration.test.js` | optional, gated on `MSSQL_*` env vars; spins through a Docker server |

Files that change together live together: each `src/*.js` module has its own test file. `server.js` and `tests/startup-check.test.js` cover the wiring layer.

---

## Task 1: Scaffold the project

**Files:**
- Create: `package.json`
- Create: `.gitignore`
- Create: `.claude-plugin/plugin.json`
- Create: `README.md` (skeleton — full content in Task 11)

- [ ] **Step 1: Create `package.json`**

```json
{
  "name": "read-sql-server",
  "version": "0.1.0",
  "description": "Claude Code plugin MCP for read-only SQL Server schema discovery and structured data inspection.",
  "type": "module",
  "main": "server.js",
  "scripts": {
    "test": "node --test tests/",
    "test:integration": "node --test tests/integration.test.js"
  },
  "dependencies": {
    "@modelcontextprotocol/sdk": "^1.0.0",
    "dotenv": "^16.4.5",
    "mssql": "^11.0.1",
    "zod": "^3.23.8"
  },
  "engines": {
    "node": ">=20"
  },
  "license": "MIT"
}
```

- [ ] **Step 2: Create `.gitignore`**

```
node_modules/
.env
.env.*
!.env.example
*.log
.DS_Store
```

- [ ] **Step 3: Create `.claude-plugin/plugin.json`**

```json
{
  "name": "read-sql-server",
  "description": "MCP server for connecting to SQL Server (SQL Auth) and running read-only schema/discovery queries against a privileged login.",
  "version": "0.1.0",
  "author": {
    "name": "Patrick Dwyer",
    "email": "patrick@patrickdwyer.com"
  },
  "homepage": "https://github.com/patrickdwyer33/read-sql-server",
  "repository": "https://github.com/patrickdwyer33/read-sql-server",
  "license": "MIT",
  "keywords": ["sql-server", "mcp", "database", "schema", "claude-code"],
  "mcpServers": {
    "read-sql-server": {
      "command": "node",
      "args": ["${CLAUDE_PLUGIN_ROOT}/server.js"]
    }
  }
}
```

- [ ] **Step 4: Create skeleton `README.md`**

```markdown
# read-sql-server

Claude Code plugin: an MCP server that connects to SQL Server with SQL Auth and exposes read-only schema-discovery and structured-data tools.

Full README content is generated in Task 11.
```

- [ ] **Step 5: Commit**

```bash
git add package.json .gitignore .claude-plugin/plugin.json README.md
git commit -m "Scaffold plugin metadata and package.json"
```

---

## Task 2: Identifiers module (TDD)

**Files:**
- Create: `src/identifiers.js`
- Test: `tests/identifiers.test.js`

The identifiers module has two exports: `quoteIdent(name)` for safe `[bracketed]` emission, and `loadTableMetadata(executor, schema, table)` that consults `INFORMATION_SCHEMA` and returns `{ schema, table, columns: string[] }` or `null` if unknown. Tests use a fake executor (a function returning a mock recordset) so they don't need a live DB.

- [ ] **Step 1: Write failing tests**

Create `tests/identifiers.test.js`:

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { quoteIdent, loadTableMetadata } from "../src/identifiers.js";

test("quoteIdent wraps simple identifier in brackets", () => {
  assert.equal(quoteIdent("Users"), "[Users]");
});

test("quoteIdent escapes embedded ] as ]]", () => {
  assert.equal(quoteIdent("weird]name"), "[weird]]name]");
});

test("quoteIdent allows Unicode, hyphens, periods, spaces", () => {
  assert.equal(quoteIdent("Förderung"), "[Förderung]");
  assert.equal(quoteIdent("Order-Items"), "[Order-Items]");
  assert.equal(quoteIdent("Sales.2024"), "[Sales.2024]");
  assert.equal(quoteIdent("My Table"), "[My Table]");
});

test("loadTableMetadata returns columns for a known table", async () => {
  const fakeExecutor = async (sql, params) => {
    assert.match(sql, /INFORMATION_SCHEMA\.COLUMNS/);
    assert.equal(params.schema, "dbo");
    assert.equal(params.table, "Users");
    return {
      recordset: [
        { COLUMN_NAME: "Id" },
        { COLUMN_NAME: "Email" },
      ],
    };
  };
  const meta = await loadTableMetadata(fakeExecutor, "dbo", "Users");
  assert.deepEqual(meta, { schema: "dbo", table: "Users", columns: ["Id", "Email"] });
});

test("loadTableMetadata returns null for unknown table", async () => {
  const fakeExecutor = async () => ({ recordset: [] });
  const meta = await loadTableMetadata(fakeExecutor, "dbo", "DoesNotExist");
  assert.equal(meta, null);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/identifiers.test.js`
Expected: All tests FAIL with `Cannot find module '../src/identifiers.js'`.

- [ ] **Step 3: Write the minimal implementation**

Create `src/identifiers.js`:

```js
export function quoteIdent(name) {
  if (typeof name !== "string" || name.length === 0) {
    throw { code: "invalid_identifier", message: "Identifier must be a non-empty string" };
  }
  return `[${name.replaceAll("]", "]]")}]`;
}

export async function loadTableMetadata(executor, schema, table) {
  const result = await executor(
    `SELECT COLUMN_NAME
     FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = @schema AND TABLE_NAME = @table
     ORDER BY ORDINAL_POSITION`,
    { schema, table }
  );
  if (result.recordset.length === 0) return null;
  return {
    schema,
    table,
    columns: result.recordset.map((r) => r.COLUMN_NAME),
  };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/identifiers.test.js`
Expected: All 5 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add src/identifiers.js tests/identifiers.test.js
git commit -m "Add identifiers module with bracket-quoting and live-metadata lookup"
```

---

## Task 3: Filters module (TDD)

**Files:**
- Create: `src/filters.js`
- Test: `tests/filters.test.js`

The filters module exports `buildWhere(filters, validColumns)` that returns `{ whereSql, params }` and `buildLikePattern(input)` for `name_like` substring search (escapes `%`/`_`/`[`/`]`, wraps in `%...%`).

- [ ] **Step 1: Write failing tests**

Create `tests/filters.test.js`:

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildWhere, buildLikePattern } from "../src/filters.js";

const COLS = ["Id", "Email", "Status", "Count"];

test("buildWhere returns empty for no filters", () => {
  const r = buildWhere([], COLS);
  assert.equal(r.whereSql, "");
  assert.deepEqual(r.params, {});
});

test("buildWhere emits = with parameter binding", () => {
  const r = buildWhere([{ column: "Email", op: "=", value: "x@y.com" }], COLS);
  assert.equal(r.whereSql, "WHERE [Email] = @p0");
  assert.deepEqual(r.params, { p0: "x@y.com" });
});

test("buildWhere AND-joins multiple filters", () => {
  const r = buildWhere(
    [
      { column: "Status", op: "=", value: "Active" },
      { column: "Count", op: ">", value: 5 },
    ],
    COLS
  );
  assert.equal(r.whereSql, "WHERE [Status] = @p0 AND [Count] > @p1");
  assert.deepEqual(r.params, { p0: "Active", p1: 5 });
});

test("buildWhere supports IN with parameterized list", () => {
  const r = buildWhere(
    [{ column: "Id", op: "IN", values: [1, 2, 3] }],
    COLS
  );
  assert.equal(r.whereSql, "WHERE [Id] IN (@p0, @p1, @p2)");
  assert.deepEqual(r.params, { p0: 1, p1: 2, p2: 3 });
});

test("buildWhere supports IS NULL / IS NOT NULL with no parameter", () => {
  const r = buildWhere(
    [
      { column: "Email", op: "IS NULL" },
      { column: "Status", op: "IS NOT NULL" },
    ],
    COLS
  );
  assert.equal(r.whereSql, "WHERE [Email] IS NULL AND [Status] IS NOT NULL");
  assert.deepEqual(r.params, {});
});

test("buildWhere rejects unknown column", () => {
  assert.throws(
    () => buildWhere([{ column: "Bogus", op: "=", value: 1 }], COLS),
    (e) => e.code === "unknown_identifier"
  );
});

test("buildWhere rejects unsupported op", () => {
  assert.throws(
    () => buildWhere([{ column: "Id", op: "REGEX", value: "/x/" }], COLS),
    (e) => e.code === "invalid_filter"
  );
});

test("buildWhere caps IN list at 500 entries", () => {
  const huge = Array.from({ length: 501 }, (_, i) => i);
  assert.throws(
    () => buildWhere([{ column: "Id", op: "IN", values: huge }], COLS),
    (e) => e.code === "in_list_too_large"
  );
});

test("buildWhere rejects empty IN list", () => {
  assert.throws(
    () => buildWhere([{ column: "Id", op: "IN", values: [] }], COLS),
    (e) => e.code === "invalid_filter"
  );
});

test("buildWhere parameterizes LIKE values verbatim (wildcards intentional)", () => {
  const r = buildWhere([{ column: "Email", op: "LIKE", value: "%@example.com" }], COLS);
  assert.equal(r.whereSql, "WHERE [Email] LIKE @p0");
  assert.deepEqual(r.params, { p0: "%@example.com" });
});

test("buildLikePattern escapes wildcards and wraps in %...%", () => {
  assert.equal(buildLikePattern("Customer"), "%Customer%");
  assert.equal(buildLikePattern("50% off"), "%50\\% off%");
  assert.equal(buildLikePattern("a_b"), "%a\\_b%");
  assert.equal(buildLikePattern("[bracket]"), "%\\[bracket\\]%");
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/filters.test.js`
Expected: All tests FAIL with `Cannot find module '../src/filters.js'`.

- [ ] **Step 3: Write the implementation**

Create `src/filters.js`:

```js
import { quoteIdent } from "./identifiers.js";

const SIMPLE_OPS = new Set(["=", "!=", "<", "<=", ">", ">=", "LIKE"]);
const NULL_OPS = new Set(["IS NULL", "IS NOT NULL"]);
const LIST_OPS = new Set(["IN", "NOT IN"]);
const MAX_IN_LIST = 500;

export function buildWhere(filters, validColumns) {
  if (!filters || filters.length === 0) {
    return { whereSql: "", params: {} };
  }
  const validSet = new Set(validColumns);
  const clauses = [];
  const params = {};
  let i = 0;

  for (const f of filters) {
    if (!validSet.has(f.column)) {
      throw { code: "unknown_identifier", message: `Unknown column: ${f.column}` };
    }
    const col = quoteIdent(f.column);

    if (SIMPLE_OPS.has(f.op)) {
      const pname = `p${i++}`;
      params[pname] = f.value;
      clauses.push(`${col} ${f.op} @${pname}`);
    } else if (NULL_OPS.has(f.op)) {
      clauses.push(`${col} ${f.op}`);
    } else if (LIST_OPS.has(f.op)) {
      if (!Array.isArray(f.values) || f.values.length === 0) {
        throw { code: "invalid_filter", message: `${f.op} requires non-empty values array` };
      }
      if (f.values.length > MAX_IN_LIST) {
        throw {
          code: "in_list_too_large",
          message: `${f.op} list has ${f.values.length} entries; max is ${MAX_IN_LIST}`,
        };
      }
      const placeholders = f.values.map((v) => {
        const pname = `p${i++}`;
        params[pname] = v;
        return `@${pname}`;
      });
      clauses.push(`${col} ${f.op} (${placeholders.join(", ")})`);
    } else {
      throw { code: "invalid_filter", message: `Unsupported op: ${f.op}` };
    }
  }

  return { whereSql: `WHERE ${clauses.join(" AND ")}`, params };
}

export function buildLikePattern(input) {
  if (typeof input !== "string") {
    throw { code: "invalid_filter", message: "name_like must be a string" };
  }
  const escaped = input
    .replaceAll("\\", "\\\\")
    .replaceAll("%", "\\%")
    .replaceAll("_", "\\_")
    .replaceAll("[", "\\[")
    .replaceAll("]", "\\]");
  return `%${escaped}%`;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/filters.test.js`
Expected: All 11 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add src/filters.js tests/filters.test.js
git commit -m "Add filters module: structured Filter[] to parameterized WHERE"
```

---

## Task 4: Safety module (TDD)

**Files:**
- Create: `src/safety.js`
- Test: `tests/safety.test.js`

Two exports:
- `wrapBatch(querySql)` returns the full batch string with TRANCOUNT-guard + isolation + LOCK_TIMEOUT + XACT_ABORT + BEGIN TRAN + ROLLBACK
- `truncateRows(rows, maxBytes = 65536)` returns a new array with string/Buffer cells longer than `maxBytes` truncated with a marker

- [ ] **Step 1: Write failing tests**

Create `tests/safety.test.js`:

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { wrapBatch, truncateRows } from "../src/safety.js";

test("wrapBatch prepends TRANCOUNT guard, isolation, lock timeout, xact_abort, begin tran", () => {
  const wrapped = wrapBatch("SELECT 1");
  assert.match(wrapped, /IF @@TRANCOUNT > 0 ROLLBACK/);
  assert.match(wrapped, /SET TRANSACTION ISOLATION LEVEL READ COMMITTED/);
  assert.match(wrapped, /SET LOCK_TIMEOUT 5000/);
  assert.match(wrapped, /SET XACT_ABORT ON/);
  assert.match(wrapped, /BEGIN TRAN/);
  assert.match(wrapped, /SELECT 1/);
  assert.match(wrapped, /ROLLBACK;\s*$/);
});

test("wrapBatch sequence: tran-guard before begin tran; rollback last", () => {
  const wrapped = wrapBatch("SELECT 1");
  const guardIdx = wrapped.indexOf("@@TRANCOUNT");
  const beginIdx = wrapped.indexOf("BEGIN TRAN");
  const queryIdx = wrapped.indexOf("SELECT 1");
  const rollbackIdx = wrapped.lastIndexOf("ROLLBACK");
  assert.ok(guardIdx < beginIdx, "tran-guard must come before BEGIN TRAN");
  assert.ok(beginIdx < queryIdx, "BEGIN TRAN must come before user query");
  assert.ok(queryIdx < rollbackIdx, "user query must come before final ROLLBACK");
});

test("truncateRows passes short strings through unchanged", () => {
  const rows = [{ id: 1, name: "Alice" }, { id: 2, name: "Bob" }];
  assert.deepEqual(truncateRows(rows), rows);
});

test("truncateRows truncates strings exceeding maxBytes with marker", () => {
  const big = "x".repeat(100);
  const rows = [{ id: 1, blob: big }];
  const out = truncateRows(rows, 50);
  assert.equal(out[0].id, 1);
  assert.match(out[0].blob, /^x{50}\.\.\.\[truncated, 100 bytes total\]$/);
});

test("truncateRows truncates Buffers and base64-encodes the prefix", () => {
  const big = Buffer.alloc(100, 0x41); // 100 'A' bytes
  const rows = [{ id: 1, blob: big }];
  const out = truncateRows(rows, 50);
  assert.match(out[0].blob, /\.\.\.\[truncated, 100 bytes total\]$/);
  assert.ok(out[0].blob.startsWith(big.subarray(0, 50).toString("base64")));
});

test("truncateRows leaves null and number cells alone", () => {
  const rows = [{ id: 1, count: 42, name: null }];
  assert.deepEqual(truncateRows(rows), rows);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/safety.test.js`
Expected: All tests FAIL with `Cannot find module '../src/safety.js'`.

- [ ] **Step 3: Write the implementation**

Create `src/safety.js`:

```js
const PREAMBLE = [
  "IF @@TRANCOUNT > 0 ROLLBACK",
  "SET TRANSACTION ISOLATION LEVEL READ COMMITTED",
  "SET LOCK_TIMEOUT 5000",
  "SET XACT_ABORT ON",
  "BEGIN TRAN",
].join("; ");

export function wrapBatch(querySql) {
  return `${PREAMBLE}; ${querySql}; ROLLBACK;`;
}

export function truncateRows(rows, maxBytes = 65536) {
  return rows.map((row) => {
    const out = {};
    for (const [k, v] of Object.entries(row)) {
      if (typeof v === "string") {
        const len = Buffer.byteLength(v, "utf8");
        if (len > maxBytes) {
          out[k] = `${v.slice(0, maxBytes)}...[truncated, ${len} bytes total]`;
          continue;
        }
      } else if (Buffer.isBuffer(v)) {
        if (v.length > maxBytes) {
          const prefix = v.subarray(0, maxBytes).toString("base64");
          out[k] = `${prefix}...[truncated, ${v.length} bytes total]`;
          continue;
        }
      }
      out[k] = v;
    }
    return out;
  });
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/safety.test.js`
Expected: All 6 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add src/safety.js tests/safety.test.js
git commit -m "Add safety module: batch wrap with TRANCOUNT guard and per-cell truncation"
```

---

## Task 5: Connection module

**Files:**
- Create: `src/connection.js`
- Test: `tests/connection.test.js`

The connection module exports `loadEnv()` (calls `dotenv.config()` from CWD, returns a CWD-load diagnostic), `validateRequiredEnv()` (returns `{ ok, missing: string[] }`), and `createPool(env)` (constructs an `mssql.ConnectionPool`). The pool is NOT created in unit tests; we only test env loading + validation + the TLS warning emission.

- [ ] **Step 1: Write failing tests**

Create `tests/connection.test.js`:

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateRequiredEnv, REQUIRED_ENV } from "../src/connection.js";

test("REQUIRED_ENV lists the four required variables", () => {
  assert.deepEqual(
    [...REQUIRED_ENV].sort(),
    ["MSSQL_DATABASE", "MSSQL_HOST", "MSSQL_PASSWORD", "MSSQL_USER"]
  );
});

test("validateRequiredEnv returns ok when all present", () => {
  const env = {
    MSSQL_HOST: "h",
    MSSQL_USER: "u",
    MSSQL_PASSWORD: "p",
    MSSQL_DATABASE: "d",
  };
  assert.deepEqual(validateRequiredEnv(env), { ok: true, missing: [] });
});

test("validateRequiredEnv returns missing list when vars absent", () => {
  const env = { MSSQL_HOST: "h" };
  const r = validateRequiredEnv(env);
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing.sort(), ["MSSQL_DATABASE", "MSSQL_PASSWORD", "MSSQL_USER"]);
});

test("validateRequiredEnv treats empty strings as missing", () => {
  const env = {
    MSSQL_HOST: "h",
    MSSQL_USER: "",
    MSSQL_PASSWORD: "p",
    MSSQL_DATABASE: "d",
  };
  const r = validateRequiredEnv(env);
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing, ["MSSQL_USER"]);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/connection.test.js`
Expected: All tests FAIL with `Cannot find module '../src/connection.js'`.

- [ ] **Step 3: Write the implementation**

Create `src/connection.js`:

```js
import dotenv from "dotenv";
import sql from "mssql";
import { existsSync } from "node:fs";
import { join } from "node:path";

export const REQUIRED_ENV = ["MSSQL_HOST", "MSSQL_USER", "MSSQL_PASSWORD", "MSSQL_DATABASE"];

export function loadEnv(cwd = process.cwd()) {
  const envPath = join(cwd, ".env");
  if (existsSync(envPath)) {
    dotenv.config({ path: envPath });
    return { loaded: true, path: envPath };
  }
  return { loaded: false, path: envPath };
}

export function validateRequiredEnv(env) {
  const missing = REQUIRED_ENV.filter((k) => !env[k] || env[k].length === 0);
  return { ok: missing.length === 0, missing };
}

export async function createPool(env) {
  const trustServerCertificate = env.MSSQL_TRUST_SERVER_CERTIFICATE === "true";
  if (trustServerCertificate) {
    process.stderr.write(
      "read-sql-server: TLS certificate validation is DISABLED. " +
        "This is unsafe outside of trusted dev environments.\n"
    );
  }
  const pool = new sql.ConnectionPool({
    server: env.MSSQL_HOST,
    port: parseInt(env.MSSQL_PORT || "1433", 10),
    user: env.MSSQL_USER,
    password: env.MSSQL_PASSWORD,
    database: env.MSSQL_DATABASE,
    options: {
      encrypt: env.MSSQL_ENCRYPT !== "false",
      trustServerCertificate,
      appName: "read-sql-server-mcp",
    },
    requestTimeout: parseInt(env.MSSQL_REQUEST_TIMEOUT_MS || "15000", 10),
    connectionTimeout: 10000,
    pool: { max: parseInt(env.MSSQL_POOL_MAX || "4", 10) },
  });
  await pool.connect();
  return pool;
}

export function tlsErrorMessage(underlying) {
  return (
    `read-sql-server: TLS handshake failed (${underlying}). ` +
    "If your SQL Server uses a self-signed or internal-CA certificate, " +
    "set MSSQL_TRUST_SERVER_CERTIFICATE=true. " +
    "This disables certificate validation — only do this on a trusted network."
  );
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/connection.test.js`
Expected: All 4 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add src/connection.js tests/connection.test.js
git commit -m "Add connection module: env validation, dotenv CWD load, mssql pool factory"
```

---

## Task 6: Startup check (TDD)

**Files:**
- Create: `src/startup.js`
- Test: `tests/startup-check.test.js`

The combined dep+env startup gate is its own module so it can be unit-tested without spawning a process. Two exports:
- `checkDependencies(pluginRoot)` returns `{ ok, missing: string[] }` — checks for `mssql`, `@modelcontextprotocol/sdk`, `dotenv`, `zod` in `<pluginRoot>/node_modules`
- `formatStartupError({ depCheck, envCheck, pluginRoot })` returns the exact stderr string from the spec

- [ ] **Step 1: Write failing tests**

Create `tests/startup-check.test.js`:

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkDependencies, formatStartupError } from "../src/startup.js";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("checkDependencies reports all missing when node_modules absent", () => {
  const tmp = mkdtempSync(join(tmpdir(), "rsst-"));
  try {
    const r = checkDependencies(tmp);
    assert.equal(r.ok, false);
    assert.ok(r.missing.includes("mssql"));
    assert.ok(r.missing.includes("@modelcontextprotocol/sdk"));
    assert.ok(r.missing.includes("dotenv"));
    assert.ok(r.missing.includes("zod"));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("checkDependencies reports ok when packages present", () => {
  const tmp = mkdtempSync(join(tmpdir(), "rsst-"));
  try {
    for (const pkg of ["mssql", "dotenv", "zod"]) {
      mkdirSync(join(tmp, "node_modules", pkg), { recursive: true });
    }
    mkdirSync(join(tmp, "node_modules", "@modelcontextprotocol", "sdk"), { recursive: true });
    const r = checkDependencies(tmp);
    assert.equal(r.ok, true);
    assert.deepEqual(r.missing, []);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("formatStartupError emits combined dep + env failure", () => {
  const out = formatStartupError({
    depCheck: { ok: false, missing: ["mssql", "dotenv"] },
    envCheck: { ok: false, missing: ["MSSQL_HOST", "MSSQL_USER"] },
    pluginRoot: "/tmp/plugin",
  });
  assert.match(out, /\[1\] Dependencies not installed/);
  assert.match(out, /npm install --omit=dev --prefix \/tmp\/plugin/);
  assert.match(out, /\[2\] Required environment variables not set: MSSQL_HOST, MSSQL_USER/);
});

test("formatStartupError omits sections that pass", () => {
  const out = formatStartupError({
    depCheck: { ok: true, missing: [] },
    envCheck: { ok: false, missing: ["MSSQL_HOST"] },
    pluginRoot: "/tmp/plugin",
  });
  assert.doesNotMatch(out, /\[1\] Dependencies/);
  assert.match(out, /Required environment variables not set: MSSQL_HOST/);
});

test("formatStartupError returns null when both checks pass", () => {
  const out = formatStartupError({
    depCheck: { ok: true, missing: [] },
    envCheck: { ok: true, missing: [] },
    pluginRoot: "/tmp/plugin",
  });
  assert.equal(out, null);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/startup-check.test.js`
Expected: All tests FAIL with `Cannot find module '../src/startup.js'`.

- [ ] **Step 3: Write the implementation**

Create `src/startup.js`:

```js
import { existsSync } from "node:fs";
import { join } from "node:path";

const REQUIRED_DEPS = ["mssql", "@modelcontextprotocol/sdk", "dotenv", "zod"];

export function checkDependencies(pluginRoot) {
  const missing = REQUIRED_DEPS.filter(
    (pkg) => !existsSync(join(pluginRoot, "node_modules", pkg))
  );
  return { ok: missing.length === 0, missing };
}

export function formatStartupError({ depCheck, envCheck, pluginRoot }) {
  if (depCheck.ok && envCheck.ok) return null;
  const sections = ["read-sql-server: cannot start.", ""];
  if (!depCheck.ok) {
    sections.push(
      "[1] Dependencies not installed.",
      "    Run this once to install (you'll be prompted to approve):",
      `      npm install --omit=dev --prefix ${pluginRoot}`,
      "    This installs: mssql, @modelcontextprotocol/sdk, dotenv, zod (plus transitive deps).",
      ""
    );
  }
  if (!envCheck.ok) {
    sections.push(
      `[${depCheck.ok ? 1 : 2}] Required environment variables not set: ${envCheck.missing.join(", ")}`,
      "    Set them in a .env file at the directory you launch Claude Code from, or in",
      "    Claude Code's mcpServers.env block. Required: MSSQL_HOST, MSSQL_USER,",
      "    MSSQL_PASSWORD, MSSQL_DATABASE.",
      ""
    );
  }
  return sections.join("\n");
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/startup-check.test.js`
Expected: All 5 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add src/startup.js tests/startup-check.test.js
git commit -m "Add startup check: combined dep + env validation with single diagnostic"
```

---

## Task 7: Discovery tools (TDD)

**Files:**
- Create: `src/tools/discovery.js`
- Test: `tests/discovery.test.js`

Each discovery tool is an async function that takes an `executor` (any function `(sql, params) => Promise<{recordset}>`) plus its inputs, builds a static SQL string with parameter binding, calls the executor, and returns a normalized result. Tests use a fake executor that captures the SQL/params and returns canned data.

This task has 7 sub-units. Do them as a single TDD pass (all tests + all impls + commit).

- [ ] **Step 1: Write failing tests**

Create `tests/discovery.test.js`:

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  listDatabases,
  listSchemas,
  listTables,
  describeTable,
  listRoutines,
  getObjectDefinition,
  dumpSchema,
} from "../src/tools/discovery.js";

function fakeExecutor(responses) {
  // responses is a function (sql, params) => recordset for that call
  const calls = [];
  const exec = async (sql, params) => {
    calls.push({ sql, params });
    return { recordset: responses(sql, params) ?? [] };
  };
  return { exec, calls };
}

test("listDatabases returns name/create_date/state/recovery_model", async () => {
  const { exec, calls } = fakeExecutor(() => [
    { name: "master", create_date: "x", state: "ONLINE", recovery_model: "SIMPLE" },
  ]);
  const r = await listDatabases(exec);
  assert.match(calls[0].sql, /sys\.databases/);
  assert.equal(r[0].name, "master");
});

test("listSchemas filters by database when provided", async () => {
  const { exec, calls } = fakeExecutor(() => [{ schema_name: "dbo", owner: "dbo" }]);
  await listSchemas(exec);
  assert.match(calls[0].sql, /INFORMATION_SCHEMA\.SCHEMATA/);
});

test("listTables filters by schema and name_like with escaped wildcards", async () => {
  const { exec, calls } = fakeExecutor(() => []);
  await listTables(exec, { schema: "dbo", name_like: "User%" });
  assert.match(calls[0].sql, /TABLE_SCHEMA = @schema/);
  assert.match(calls[0].sql, /TABLE_NAME LIKE @name_like ESCAPE '\\\\'/);
  assert.equal(calls[0].params.schema, "dbo");
  assert.equal(calls[0].params.name_like, "%User\\%%");
});

test("describeTable assembles columns + pk + fks_out + fks_in + indexes", async () => {
  const responses = (sql) => {
    if (/INFORMATION_SCHEMA\.COLUMNS/.test(sql)) {
      return [
        { COLUMN_NAME: "Id", DATA_TYPE: "int", IS_NULLABLE: "NO", COLUMN_DEFAULT: null,
          CHARACTER_MAXIMUM_LENGTH: null, NUMERIC_PRECISION: 10, NUMERIC_SCALE: 0 },
      ];
    }
    if (/INFORMATION_SCHEMA\.KEY_COLUMN_USAGE/.test(sql) && /PRIMARY KEY/.test(sql)) {
      return [{ COLUMN_NAME: "Id" }];
    }
    if (/foreign_keys/.test(sql) && /parent_object_id/.test(sql)) {
      return []; // fks_out
    }
    if (/foreign_keys/.test(sql) && /referenced_object_id/.test(sql)) {
      return []; // fks_in
    }
    if (/sys\.indexes/.test(sql)) {
      return [{ index_name: "PK_Users", type: "CLUSTERED", is_unique: true, is_primary_key: true, columns: "Id" }];
    }
    return [];
  };
  const { exec } = fakeExecutor(responses);
  const r = await describeTable(exec, { schema: "dbo", table: "Users" });
  assert.equal(r.columns.length, 1);
  assert.equal(r.columns[0].name, "Id");
  assert.deepEqual(r.pk_columns, ["Id"]);
  assert.deepEqual(r.fks_out, []);
  assert.deepEqual(r.fks_in, []);
  assert.equal(r.indexes.length, 1);
});

test("listRoutines filters by schema and kind", async () => {
  const { exec, calls } = fakeExecutor(() => []);
  await listRoutines(exec, { schema: "dbo", kind: "PROCEDURE" });
  assert.match(calls[0].sql, /sys\.objects/);
  assert.match(calls[0].sql, /SCHEMA_NAME\(schema_id\) = @schema/);
  assert.equal(calls[0].params.kind, "P"); // procs are type 'P'
});

test("getObjectDefinition returns sys.sql_modules definition", async () => {
  const { exec, calls } = fakeExecutor(() => [{ definition: "CREATE PROC ... AS BEGIN SELECT 1 END" }]);
  const r = await getObjectDefinition(exec, { schema: "dbo", name: "MyProc" });
  assert.match(calls[0].sql, /sys\.sql_modules/);
  assert.match(calls[0].sql, /OBJECT_ID\(@qname\)/);
  assert.equal(calls[0].params.qname, "[dbo].[MyProc]");
  assert.match(r.definition, /CREATE PROC/);
});

test("getObjectDefinition returns null for unknown object", async () => {
  const { exec } = fakeExecutor(() => []);
  const r = await getObjectDefinition(exec, { schema: "dbo", name: "Bogus" });
  assert.equal(r, null);
});

test("dumpSchema issues separate queries for tables, views, routines", async () => {
  const responses = (sql) => {
    if (/TABLE_TYPE = 'BASE TABLE'/.test(sql)) return [{ TABLE_SCHEMA: "dbo", TABLE_NAME: "Users" }];
    if (/TABLE_TYPE = 'VIEW'/.test(sql)) return [];
    if (/sys\.objects/.test(sql)) return [];
    if (/INFORMATION_SCHEMA\.COLUMNS/.test(sql)) return [];
    return [];
  };
  const { exec, calls } = fakeExecutor(responses);
  const r = await dumpSchema(exec, {});
  assert.ok(calls.length >= 3);
  assert.ok(Array.isArray(r.tables));
  assert.ok(Array.isArray(r.views));
  assert.ok(Array.isArray(r.routines));
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/discovery.test.js`
Expected: All tests FAIL with `Cannot find module '../src/tools/discovery.js'`.

- [ ] **Step 3: Write the implementation**

Create `src/tools/discovery.js`:

```js
import { quoteIdent } from "../identifiers.js";
import { buildLikePattern } from "../filters.js";

export async function listDatabases(exec) {
  const r = await exec(
    `SELECT name, create_date, state_desc AS state, recovery_model_desc AS recovery_model
     FROM sys.databases
     ORDER BY name`,
    {}
  );
  return r.recordset;
}

export async function listSchemas(exec, { database } = {}) {
  // Note: cross-DB not supported per spec; database arg is informational only
  const r = await exec(
    `SELECT SCHEMA_NAME AS schema_name, SCHEMA_OWNER AS owner
     FROM INFORMATION_SCHEMA.SCHEMATA
     ORDER BY SCHEMA_NAME`,
    {}
  );
  return r.recordset;
}

export async function listTables(exec, { schema, name_like } = {}) {
  const where = [];
  const params = {};
  if (schema) {
    where.push("TABLE_SCHEMA = @schema");
    params.schema = schema;
  }
  if (name_like) {
    where.push("TABLE_NAME LIKE @name_like ESCAPE '\\'");
    params.name_like = buildLikePattern(name_like);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const r = await exec(
    `SELECT t.TABLE_SCHEMA AS [schema], t.TABLE_NAME AS name, t.TABLE_TYPE AS type,
            CAST(p.rows AS bigint) AS row_count_estimate
     FROM INFORMATION_SCHEMA.TABLES t
     LEFT JOIN sys.partitions p
       ON p.object_id = OBJECT_ID(QUOTENAME(t.TABLE_SCHEMA) + '.' + QUOTENAME(t.TABLE_NAME))
       AND p.index_id IN (0, 1)
     ${whereSql}
     ORDER BY t.TABLE_SCHEMA, t.TABLE_NAME`,
    params
  );
  return r.recordset.map((row) => ({
    ...row,
    type: row.type === "BASE TABLE" ? "TABLE" : row.type,
  }));
}

export async function describeTable(exec, { schema, table }) {
  const cols = await exec(
    `SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE, COLUMN_DEFAULT,
            CHARACTER_MAXIMUM_LENGTH, NUMERIC_PRECISION, NUMERIC_SCALE
     FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = @schema AND TABLE_NAME = @table
     ORDER BY ORDINAL_POSITION`,
    { schema, table }
  );
  if (cols.recordset.length === 0) {
    throw { code: "unknown_identifier", message: `Unknown table: ${schema}.${table}` };
  }

  const pk = await exec(
    `SELECT kcu.COLUMN_NAME
     FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
     JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE kcu
       ON tc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
      AND tc.TABLE_SCHEMA = kcu.TABLE_SCHEMA
     WHERE tc.CONSTRAINT_TYPE = 'PRIMARY KEY'
       AND tc.TABLE_SCHEMA = @schema AND tc.TABLE_NAME = @table
     ORDER BY kcu.ORDINAL_POSITION`,
    { schema, table }
  );

  const fkOut = await exec(
    `SELECT fk.name AS fk_name,
            SCHEMA_NAME(tp.schema_id) + '.' + tp.name + '.' + cp.name AS parent,
            SCHEMA_NAME(tr.schema_id) + '.' + tr.name + '.' + cr.name AS referenced,
            fk.delete_referential_action_desc AS delete_action,
            fk.update_referential_action_desc AS update_action
     FROM sys.foreign_keys fk
     JOIN sys.tables tp ON tp.object_id = fk.parent_object_id
     JOIN sys.tables tr ON tr.object_id = fk.referenced_object_id
     JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
     JOIN sys.columns cp ON cp.object_id = fk.parent_object_id AND cp.column_id = fkc.parent_column_id
     JOIN sys.columns cr ON cr.object_id = fk.referenced_object_id AND cr.column_id = fkc.referenced_column_id
     WHERE SCHEMA_NAME(tp.schema_id) = @schema AND tp.name = @table`,
    { schema, table }
  );

  const fkIn = await exec(
    `SELECT fk.name AS fk_name,
            SCHEMA_NAME(tp.schema_id) + '.' + tp.name + '.' + cp.name AS parent,
            SCHEMA_NAME(tr.schema_id) + '.' + tr.name + '.' + cr.name AS referenced,
            fk.delete_referential_action_desc AS delete_action,
            fk.update_referential_action_desc AS update_action
     FROM sys.foreign_keys fk
     JOIN sys.tables tp ON tp.object_id = fk.parent_object_id
     JOIN sys.tables tr ON tr.object_id = fk.referenced_object_id
     JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
     JOIN sys.columns cp ON cp.object_id = fk.parent_object_id AND cp.column_id = fkc.parent_column_id
     JOIN sys.columns cr ON cr.object_id = fk.referenced_object_id AND cr.column_id = fkc.referenced_column_id
     WHERE SCHEMA_NAME(tr.schema_id) = @schema AND tr.name = @table`,
    { schema, table }
  );

  const idx = await exec(
    `SELECT i.name AS index_name, i.type_desc AS type, i.is_unique, i.is_primary_key,
            STRING_AGG(c.name, ',') WITHIN GROUP (ORDER BY ic.key_ordinal) AS columns
     FROM sys.indexes i
     JOIN sys.tables t ON t.object_id = i.object_id
     JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
     JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
     WHERE SCHEMA_NAME(t.schema_id) = @schema AND t.name = @table
       AND i.index_id > 0
     GROUP BY i.name, i.type_desc, i.is_unique, i.is_primary_key`,
    { schema, table }
  );

  return {
    schema,
    table,
    columns: cols.recordset.map((c) => ({
      name: c.COLUMN_NAME,
      type: c.DATA_TYPE,
      nullable: c.IS_NULLABLE === "YES",
      default: c.COLUMN_DEFAULT,
      max_len: c.CHARACTER_MAXIMUM_LENGTH,
      precision: c.NUMERIC_PRECISION,
      scale: c.NUMERIC_SCALE,
    })),
    pk_columns: pk.recordset.map((r) => r.COLUMN_NAME),
    fks_out: fkOut.recordset,
    fks_in: fkIn.recordset,
    indexes: idx.recordset.map((i) => ({
      ...i,
      columns: i.columns ? i.columns.split(",") : [],
    })),
  };
}

const ROUTINE_KIND_MAP = { PROCEDURE: "P", FUNCTION: "FN", TRIGGER: "TR" };

export async function listRoutines(exec, { schema, kind } = {}) {
  const where = ["o.type IN ('P', 'FN', 'IF', 'TF', 'TR')"];
  const params = {};
  if (schema) {
    where.push("SCHEMA_NAME(schema_id) = @schema");
    params.schema = schema;
  }
  if (kind) {
    if (!ROUTINE_KIND_MAP[kind]) {
      throw { code: "invalid_filter", message: `Unsupported routine kind: ${kind}` };
    }
    if (kind === "FUNCTION") {
      where.push("o.type IN ('FN', 'IF', 'TF')");
    } else {
      where.push("o.type = @kind");
      params.kind = ROUTINE_KIND_MAP[kind];
    }
  }
  const r = await exec(
    `SELECT SCHEMA_NAME(schema_id) AS [schema], o.name,
            CASE o.type
              WHEN 'P' THEN 'PROCEDURE'
              WHEN 'FN' THEN 'FUNCTION'
              WHEN 'IF' THEN 'FUNCTION'
              WHEN 'TF' THEN 'FUNCTION'
              WHEN 'TR' THEN 'TRIGGER'
            END AS kind,
            o.create_date AS created, o.modify_date AS modified
     FROM sys.objects o
     WHERE ${where.join(" AND ")}
     ORDER BY [schema], name`,
    params
  );
  return r.recordset;
}

export async function getObjectDefinition(exec, { schema, name }) {
  const qname = `${quoteIdent(schema)}.${quoteIdent(name)}`;
  const r = await exec(
    `SELECT OBJECT_DEFINITION(OBJECT_ID(@qname)) AS definition`,
    { qname }
  );
  if (!r.recordset[0] || r.recordset[0].definition == null) return null;
  return { definition: r.recordset[0].definition };
}

export async function dumpSchema(exec, { schemas } = {}) {
  const schemaFilter = schemas && schemas.length
    ? `AND TABLE_SCHEMA IN (${schemas.map((_, i) => `@s${i}`).join(", ")})`
    : "";
  const params = {};
  if (schemas) schemas.forEach((s, i) => (params[`s${i}`] = s));

  const tables = await exec(
    `SELECT TABLE_SCHEMA AS [schema], TABLE_NAME AS name
     FROM INFORMATION_SCHEMA.TABLES
     WHERE TABLE_TYPE = 'BASE TABLE' ${schemaFilter}
     ORDER BY TABLE_SCHEMA, TABLE_NAME`,
    params
  );
  const views = await exec(
    `SELECT TABLE_SCHEMA AS [schema], TABLE_NAME AS name
     FROM INFORMATION_SCHEMA.TABLES
     WHERE TABLE_TYPE = 'VIEW' ${schemaFilter}
     ORDER BY TABLE_SCHEMA, TABLE_NAME`,
    params
  );

  const tableDetails = [];
  for (const t of tables.recordset) {
    tableDetails.push(await describeTable(exec, { schema: t.schema, table: t.name }));
  }

  const routines = await listRoutines(exec, {});
  return {
    tables: tableDetails,
    views: views.recordset,
    routines,
  };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/discovery.test.js`
Expected: All 8 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add src/tools/discovery.js tests/discovery.test.js
git commit -m "Add discovery tools: list_*, describe_table, get_object_definition, dump_schema"
```

---

## Task 8: Data tools (TDD)

**Files:**
- Create: `src/tools/data.js`
- Test: `tests/data.test.js`

Each data tool: validates schema/table via `loadTableMetadata` (fails fast on unknown), validates `columns` against the live column list, builds the WHERE via `buildWhere`, emits a `SELECT TOP @limit ...` (or `COUNT(*)` etc.), runs through the executor with parameter binding, applies `truncateRows`.

- [ ] **Step 1: Write failing tests**

Create `tests/data.test.js`:

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { sampleRows, countRows, distinctValues } from "../src/tools/data.js";

function makeExec(metadataCols, dataResponse) {
  const calls = [];
  const exec = async (sql, params) => {
    calls.push({ sql, params });
    if (/INFORMATION_SCHEMA\.COLUMNS/.test(sql)) {
      return { recordset: metadataCols.map((c) => ({ COLUMN_NAME: c })) };
    }
    return { recordset: dataResponse };
  };
  return { exec, calls };
}

test("sampleRows emits SELECT TOP n with bracketed identifiers and parameterized filter", async () => {
  const { exec, calls } = makeExec(
    ["Id", "Email", "Status"],
    [{ Id: 1, Email: "a@b.com", Status: "Active" }]
  );
  const rows = await sampleRows(exec, {
    schema: "dbo",
    table: "Users",
    columns: ["Id", "Email"],
    filters: [{ column: "Status", op: "=", value: "Active" }],
    limit: 10,
  });
  const dataCall = calls.find((c) => /SELECT TOP/.test(c.sql));
  assert.match(dataCall.sql, /SELECT TOP \(10\) \[Id\], \[Email\]/);
  assert.match(dataCall.sql, /FROM \[dbo\]\.\[Users\]/);
  assert.match(dataCall.sql, /WHERE \[Status\] = @p0/);
  assert.equal(dataCall.params.p0, "Active");
  assert.equal(rows[0].Id, 1);
});

test("sampleRows defaults to SELECT * with limit 50", async () => {
  const { exec, calls } = makeExec(["Id"], [{ Id: 1 }]);
  await sampleRows(exec, { schema: "dbo", table: "Users" });
  const dataCall = calls.find((c) => /SELECT TOP/.test(c.sql));
  assert.match(dataCall.sql, /SELECT TOP \(50\) \*/);
});

test("sampleRows clamps limit to [1, 1000]", async () => {
  const { exec, calls } = makeExec(["Id"], []);
  await sampleRows(exec, { schema: "dbo", table: "Users", limit: 5000 });
  const dataCall = calls.find((c) => /SELECT TOP/.test(c.sql));
  assert.match(dataCall.sql, /SELECT TOP \(1000\)/);
});

test("sampleRows rejects unknown column", async () => {
  const { exec } = makeExec(["Id"], []);
  await assert.rejects(
    sampleRows(exec, { schema: "dbo", table: "Users", columns: ["Bogus"] }),
    (e) => e.code === "unknown_identifier"
  );
});

test("sampleRows rejects unknown table", async () => {
  const exec = async (sql) => {
    if (/INFORMATION_SCHEMA\.COLUMNS/.test(sql)) return { recordset: [] };
    return { recordset: [] };
  };
  await assert.rejects(
    sampleRows(exec, { schema: "dbo", table: "Bogus" }),
    (e) => e.code === "unknown_identifier"
  );
});

test("countRows emits SELECT COUNT(*) with WHERE", async () => {
  const { exec, calls } = makeExec(["Id", "Status"], [{ count: 42 }]);
  const r = await countRows(exec, {
    schema: "dbo",
    table: "Users",
    filters: [{ column: "Status", op: "=", value: "Active" }],
  });
  const dataCall = calls.find((c) => /COUNT\(\*\)/.test(c.sql));
  assert.match(dataCall.sql, /SELECT COUNT\(\*\) AS \[count\] FROM \[dbo\]\.\[Users\]/);
  assert.match(dataCall.sql, /WHERE \[Status\] = @p0/);
  assert.equal(r.count, 42);
});

test("distinctValues emits SELECT DISTINCT TOP n column with count grouping", async () => {
  const { exec, calls } = makeExec(
    ["Id", "Status"],
    [
      { value: "Active", count: 100 },
      { value: "Inactive", count: 5 },
    ]
  );
  const r = await distinctValues(exec, {
    schema: "dbo",
    table: "Users",
    column: "Status",
    limit: 50,
  });
  const dataCall = calls.find((c) => /GROUP BY/.test(c.sql));
  assert.match(dataCall.sql, /SELECT TOP \(50\) \[Status\] AS \[value\], COUNT\(\*\) AS \[count\]/);
  assert.match(dataCall.sql, /GROUP BY \[Status\]/);
  assert.match(dataCall.sql, /ORDER BY \[count\] DESC/);
  assert.equal(r.length, 2);
  assert.equal(r[0].value, "Active");
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/data.test.js`
Expected: All tests FAIL with `Cannot find module '../src/tools/data.js'`.

- [ ] **Step 3: Write the implementation**

Create `src/tools/data.js`:

```js
import { quoteIdent, loadTableMetadata } from "../identifiers.js";
import { buildWhere } from "../filters.js";

const MIN_LIMIT = 1;
const MAX_LIMIT = 1000;

function clampLimit(limit, fallback) {
  const n = Number.isFinite(limit) ? Math.floor(limit) : fallback;
  return Math.max(MIN_LIMIT, Math.min(MAX_LIMIT, n));
}

function buildOrderBy(orderBy, validCols) {
  if (!orderBy || orderBy.length === 0) return "";
  const validSet = new Set(validCols);
  const parts = orderBy.map((o) => {
    if (!validSet.has(o.column)) {
      throw { code: "unknown_identifier", message: `Unknown column in order_by: ${o.column}` };
    }
    const dir = (o.dir || "ASC").toUpperCase();
    if (dir !== "ASC" && dir !== "DESC") {
      throw { code: "invalid_filter", message: `order_by dir must be ASC or DESC, got: ${o.dir}` };
    }
    return `${quoteIdent(o.column)} ${dir}`;
  });
  return `ORDER BY ${parts.join(", ")}`;
}

async function requireTableMeta(exec, schema, table) {
  const meta = await loadTableMetadata(exec, schema, table);
  if (!meta) {
    throw { code: "unknown_identifier", message: `Unknown table: ${schema}.${table}` };
  }
  return meta;
}

export async function sampleRows(exec, { schema, table, columns, filters, order_by, limit }) {
  const meta = await requireTableMeta(exec, schema, table);
  let colsSql;
  if (!columns || columns.length === 0) {
    colsSql = "*";
  } else {
    const validSet = new Set(meta.columns);
    for (const c of columns) {
      if (!validSet.has(c)) {
        throw { code: "unknown_identifier", message: `Unknown column: ${c}` };
      }
    }
    colsSql = columns.map(quoteIdent).join(", ");
  }
  const { whereSql, params } = buildWhere(filters, meta.columns);
  const orderSql = buildOrderBy(order_by, meta.columns);
  const n = clampLimit(limit, 50);
  const sql = `SELECT TOP (${n}) ${colsSql} FROM ${quoteIdent(schema)}.${quoteIdent(table)} ${whereSql} ${orderSql}`.trim();
  const r = await exec(sql, params);
  return r.recordset;
}

export async function countRows(exec, { schema, table, filters }) {
  const meta = await requireTableMeta(exec, schema, table);
  const { whereSql, params } = buildWhere(filters, meta.columns);
  const sql = `SELECT COUNT(*) AS [count] FROM ${quoteIdent(schema)}.${quoteIdent(table)} ${whereSql}`.trim();
  const r = await exec(sql, params);
  return { count: r.recordset[0].count };
}

export async function distinctValues(exec, { schema, table, column, filters, limit }) {
  const meta = await requireTableMeta(exec, schema, table);
  if (!meta.columns.includes(column)) {
    throw { code: "unknown_identifier", message: `Unknown column: ${column}` };
  }
  const { whereSql, params } = buildWhere(filters, meta.columns);
  const n = clampLimit(limit, 100);
  const col = quoteIdent(column);
  const sql = `SELECT TOP (${n}) ${col} AS [value], COUNT(*) AS [count] FROM ${quoteIdent(schema)}.${quoteIdent(table)} ${whereSql} GROUP BY ${col} ORDER BY [count] DESC`.trim();
  const r = await exec(sql, params);
  return r.recordset;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/data.test.js`
Expected: All 7 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add src/tools/data.js tests/data.test.js
git commit -m "Add data tools: sample_rows, count_rows, distinct_values"
```

---

## Task 9: MCP server wiring

**Files:**
- Create: `server.js`

The server.js entry point:
1. Resolves `__dirname` via `import.meta.url`
2. Loads `.env` via `connection.loadEnv()` (logs CWD-load result to stderr)
3. Runs the combined dep + env startup check; if it fails, writes the formatted error to stderr and exits 1
4. Constructs the `mssql` `ConnectionPool`
5. Builds the `executor` closure (wraps `pool.request()` + parameter binding + safety wrap)
6. Registers all 10 tools on an `McpServer` with zod input schemas
7. Connects via `StdioServerTransport`

This task isn't TDD'd at the unit level (the wiring is tested via the integration task and via manual smoke). Each module it composes IS unit-tested.

- [ ] **Step 1: Write `server.js`**

```js
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import {
  loadEnv,
  validateRequiredEnv,
  createPool,
  tlsErrorMessage,
} from "./src/connection.js";
import { checkDependencies, formatStartupError } from "./src/startup.js";
import { wrapBatch, truncateRows } from "./src/safety.js";
import {
  listDatabases,
  listSchemas,
  listTables,
  describeTable,
  listRoutines,
  getObjectDefinition,
  dumpSchema,
} from "./src/tools/discovery.js";
import { sampleRows, countRows, distinctValues } from "./src/tools/data.js";

const PLUGIN_ROOT = dirname(fileURLToPath(import.meta.url));

// 1. Load .env from CWD with diagnostic
const envLoad = loadEnv();
process.stderr.write(
  envLoad.loaded
    ? `read-sql-server: loaded .env from ${envLoad.path}\n`
    : `read-sql-server: no .env at ${envLoad.path}; relying on environment / mcpServers config\n`
);

// 2. Combined startup check
const depCheck = checkDependencies(PLUGIN_ROOT);
const envCheck = validateRequiredEnv(process.env);
const startupError = formatStartupError({ depCheck, envCheck, pluginRoot: PLUGIN_ROOT });
if (startupError) {
  process.stderr.write(startupError);
  process.exit(1);
}

// 3. Construct pool (TLS errors caught and rewritten)
let pool;
try {
  pool = await createPool(process.env);
} catch (err) {
  if (/self signed certificate|certificate/i.test(err.message)) {
    process.stderr.write(tlsErrorMessage(err.message) + "\n");
  } else {
    process.stderr.write(`read-sql-server: connection failed: ${err.message}\n`);
  }
  process.exit(1);
}

// 4. Build executor closure: parameter binding + safety wrap + per-cell truncation
async function executor(sql, params = {}) {
  const wrapped = wrapBatch(sql);
  const request = pool.request();
  for (const [name, value] of Object.entries(params)) {
    request.input(name, value);
  }
  const t0 = Date.now();
  const result = await request.query(wrapped);
  const elapsed = Date.now() - t0;
  process.stderr.write(
    `read-sql-server: query elapsed=${elapsed}ms params=${Object.keys(params).length} rows=${result.recordset?.length ?? 0}\n`
  );
  if (result.recordset) {
    result.recordset = truncateRows(result.recordset);
  }
  return result;
}

// 5. Register tools
const server = new McpServer({ name: "read-sql-server", version: "0.1.0" });

const handler = (fn) => async (args) => {
  try {
    const result = await fn(executor, args);
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    };
  } catch (err) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({ code: err.code || "error", message: err.message || String(err) }),
        },
      ],
    };
  }
};

server.tool("list_databases", {}, handler(async (exec) => listDatabases(exec)));

server.tool(
  "list_schemas",
  { database: z.string().optional() },
  handler(async (exec, args) => listSchemas(exec, args))
);

server.tool(
  "list_tables",
  { schema: z.string().optional(), name_like: z.string().optional() },
  handler(async (exec, args) => listTables(exec, args))
);

server.tool(
  "describe_table",
  { schema: z.string(), table: z.string() },
  handler(async (exec, args) => describeTable(exec, args))
);

server.tool(
  "list_routines",
  {
    schema: z.string().optional(),
    kind: z.enum(["PROCEDURE", "FUNCTION", "TRIGGER"]).optional(),
  },
  handler(async (exec, args) => listRoutines(exec, args))
);

server.tool(
  "get_object_definition",
  { schema: z.string(), name: z.string() },
  handler(async (exec, args) => getObjectDefinition(exec, args))
);

server.tool(
  "dump_schema",
  { schemas: z.array(z.string()).optional() },
  handler(async (exec, args) => dumpSchema(exec, args))
);

const FilterShape = z.object({
  column: z.string(),
  op: z.enum(["=", "!=", "<", "<=", ">", ">=", "IN", "NOT IN", "LIKE", "IS NULL", "IS NOT NULL"]),
  value: z.unknown().optional(),
  values: z.array(z.unknown()).optional(),
});

server.tool(
  "sample_rows",
  {
    schema: z.string(),
    table: z.string(),
    columns: z.array(z.string()).optional(),
    filters: z.array(FilterShape).optional(),
    order_by: z.array(z.object({ column: z.string(), dir: z.enum(["ASC", "DESC"]).optional() })).optional(),
    limit: z.number().int().min(1).max(1000).optional(),
  },
  handler(async (exec, args) => sampleRows(exec, args))
);

server.tool(
  "count_rows",
  {
    schema: z.string(),
    table: z.string(),
    filters: z.array(FilterShape).optional(),
  },
  handler(async (exec, args) => countRows(exec, args))
);

server.tool(
  "distinct_values",
  {
    schema: z.string(),
    table: z.string(),
    column: z.string(),
    filters: z.array(FilterShape).optional(),
    limit: z.number().int().min(1).max(1000).optional(),
  },
  handler(async (exec, args) => distinctValues(exec, args))
);

// 6. Connect
const transport = new StdioServerTransport();
await server.connect(transport);
```

- [ ] **Step 2: Smoke-test the startup-failure path**

```bash
cd /Users/patrick/dev/read-sql-server
unset MSSQL_HOST MSSQL_USER MSSQL_PASSWORD MSSQL_DATABASE
node server.js
echo "exit: $?"
```

Expected: stderr contains `read-sql-server: cannot start.` and `[1] Dependencies not installed.` (we haven't run `npm install` yet) and `[2] Required environment variables not set: ...`. Exit code 1.

- [ ] **Step 3: Run `npm install` and re-test the env-only failure path**

```bash
cd /Users/patrick/dev/read-sql-server
npm install --omit=dev
node server.js
echo "exit: $?"
```

Expected: stderr contains `[2] Required environment variables not set: MSSQL_DATABASE, MSSQL_HOST, MSSQL_PASSWORD, MSSQL_USER`. No `[1]` section. Exit code 1.

- [ ] **Step 4: Run all unit tests**

Run: `node --test tests/`
Expected: all tests pass across all unit-test files.

- [ ] **Step 5: Commit**

```bash
git add server.js package-lock.json
git commit -m "Wire MCP server: startup check, pool, executor, register all 10 tools"
```

(`node_modules/` is gitignored. `package-lock.json` should be committed for reproducible installs.)

---

## Task 10: Integration test (optional, gated)

**Files:**
- Create: `tests/integration.test.js`

End-to-end against a Docker SQL Server. Skipped automatically if `MSSQL_HOST` etc. are unset.

- [ ] **Step 1: Write the integration test**

Create `tests/integration.test.js`:

```js
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import sql from "mssql";
import { wrapBatch } from "../src/safety.js";
import { listTables, describeTable } from "../src/tools/discovery.js";
import { sampleRows, countRows } from "../src/tools/data.js";

const haveCreds =
  process.env.MSSQL_HOST &&
  process.env.MSSQL_USER &&
  process.env.MSSQL_PASSWORD &&
  process.env.MSSQL_DATABASE;

describe("integration (gated on MSSQL_* env)", { skip: !haveCreds }, () => {
  let pool;

  before(async () => {
    pool = new sql.ConnectionPool({
      server: process.env.MSSQL_HOST,
      port: parseInt(process.env.MSSQL_PORT || "1433"),
      user: process.env.MSSQL_USER,
      password: process.env.MSSQL_PASSWORD,
      database: process.env.MSSQL_DATABASE,
      options: {
        encrypt: process.env.MSSQL_ENCRYPT !== "false",
        trustServerCertificate: process.env.MSSQL_TRUST_SERVER_CERTIFICATE === "true",
      },
    });
    await pool.connect();
    await pool.request().query(`
      IF OBJECT_ID('dbo.RsstUsers', 'U') IS NULL
        CREATE TABLE dbo.RsstUsers (Id INT PRIMARY KEY, Email NVARCHAR(200), Status NVARCHAR(20));
      DELETE FROM dbo.RsstUsers;
      INSERT INTO dbo.RsstUsers (Id, Email, Status) VALUES (1, 'a@b.com', 'Active'), (2, 'c@d.com', 'Inactive');
    `);
  });

  after(async () => {
    await pool.request().query("DROP TABLE IF EXISTS dbo.RsstUsers;");
    await pool.close();
  });

  const exec = async (s, params = {}) => {
    const req = pool.request();
    for (const [k, v] of Object.entries(params)) req.input(k, v);
    return req.query(wrapBatch(s));
  };

  test("listTables finds RsstUsers", async () => {
    const r = await listTables(exec, { schema: "dbo", name_like: "RsstUsers" });
    assert.ok(r.find((t) => t.name === "RsstUsers"));
  });

  test("describeTable returns columns and PK", async () => {
    const r = await describeTable(exec, { schema: "dbo", table: "RsstUsers" });
    assert.deepEqual(
      r.columns.map((c) => c.name).sort(),
      ["Email", "Id", "Status"]
    );
    assert.deepEqual(r.pk_columns, ["Id"]);
  });

  test("sampleRows + countRows round-trip", async () => {
    const rows = await sampleRows(exec, { schema: "dbo", table: "RsstUsers", limit: 10 });
    assert.equal(rows.length, 2);
    const cnt = await countRows(exec, {
      schema: "dbo",
      table: "RsstUsers",
      filters: [{ column: "Status", op: "=", value: "Active" }],
    });
    assert.equal(cnt.count, 1);
  });

  test("ROLLBACK wrap prevents writes", async () => {
    // Try to use the executor to issue an UPDATE — should error or be rolled back
    try {
      await exec("UPDATE dbo.RsstUsers SET Status = 'Hacked' WHERE Id = 1");
    } catch {
      /* may error; that's fine */
    }
    const cnt = await pool
      .request()
      .query("SELECT COUNT(*) AS c FROM dbo.RsstUsers WHERE Status = 'Hacked'");
    assert.equal(cnt.recordset[0].c, 0, "rollback wrap must prevent UPDATE from persisting");
  });
});
```

- [ ] **Step 2: Run integration tests against a local Docker SQL Server**

```bash
docker run -d -e ACCEPT_EULA=Y -e MSSQL_SA_PASSWORD='Strong-Password1!' \
  -p 1433:1433 --name rsst-test mcr.microsoft.com/mssql/server:2022-latest

# wait ~10s for boot, then:
MSSQL_HOST=localhost MSSQL_USER=sa MSSQL_PASSWORD='Strong-Password1!' \
MSSQL_DATABASE=master MSSQL_TRUST_SERVER_CERTIFICATE=true \
node --test tests/integration.test.js
```

Expected: All 4 integration tests pass.

- [ ] **Step 3: Stop the Docker container**

```bash
docker rm -f rsst-test
```

- [ ] **Step 4: Commit**

```bash
git add tests/integration.test.js
git commit -m "Add integration tests gated on MSSQL_* env vars"
```

---

## Task 11: README

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Write the full README**

```markdown
# read-sql-server

Claude Code plugin: an MCP server that connects to SQL Server with SQL Auth and exposes read-only schema-discovery and structured-data tools, designed to be safe even against a privileged DB login.

## What it does

10 tools an agent can call to understand and inspect a SQL Server database:

**Discovery:** `list_databases`, `list_schemas`, `list_tables`, `describe_table`, `list_routines`, `get_object_definition`, `dump_schema`
**Data:** `sample_rows`, `count_rows`, `distinct_values`

The data tools take structured arguments (no SQL strings); identifiers are validated against live `INFORMATION_SCHEMA`; values bind through the `mssql` driver. By construction there is no path from caller input to any mutation, DDL, or `EXEC`.

## Installation

```
claude plugin marketplace add patrickdwyer33/pattymarket
claude plugin install read-sql-server
```

### One-time dependency install

Claude Code does not run `npm install` after cloning a plugin. The first time the MCP starts, you'll see a stderr message like:

```
read-sql-server: cannot start.

[1] Dependencies not installed.
    Run this once to install (you'll be prompted to approve):
      npm install --omit=dev --prefix /Users/<you>/.claude/plugins/cache/pattymarket/read-sql-server/<version>
```

Run that command (Claude will ask for permission via the normal Bash prompt). You only need to do this once per plugin version. The packages installed are: `mssql`, `@modelcontextprotocol/sdk`, `dotenv`, `zod`.

## Configuration

Set environment variables in a `.env` file at the project root (the directory you launch `claude` from), or in Claude Code's `mcpServers.env` block. Required vars:

```dotenv
MSSQL_HOST=your-server.example.com
MSSQL_USER=your-login
MSSQL_PASSWORD=your-password
MSSQL_DATABASE=your-database
```

Optional:

```dotenv
MSSQL_PORT=1433
MSSQL_ENCRYPT=true
MSSQL_TRUST_SERVER_CERTIFICATE=false
MSSQL_REQUEST_TIMEOUT_MS=15000
MSSQL_POOL_MAX=4
```

### `.env` security

- **`chmod 0600 .env`** — only your user should read it.
- **Add `.env` to `.gitignore`** in the project. Never commit it.
- **Don't put the project under cloud sync** (iCloud Drive, Dropbox, OneDrive) if you can avoid it — credentials syncing to cloud storage is a high-value target.

### TLS

Default: `MSSQL_ENCRYPT=true` and `MSSQL_TRUST_SERVER_CERTIFICATE=false`. If your server uses a self-signed or internal-CA cert (most on-prem corporate SQL Servers, the official Docker dev image), you'll see a TLS handshake failure with a hint to flip `MSSQL_TRUST_SERVER_CERTIFICATE=true`. Only do that on a trusted network.

## Security model

This plugin is designed to be safe against a privileged SQL Auth login: it makes mutations, DDL, and `EXEC` impossible by construction. **Read access is unconstrained** — anything the connection login can `SELECT` (including `sys.sql_logins`, proc/view source via `get_object_definition`, etc.) is readable through the MCP.

Defense in depth (10 layers):

1. Identifier validation against live `INFORMATION_SCHEMA` on every call
2. Bracket-quoted emission with `]]` escape
3. Driver-level parameterization for all values
4. No code path forwards a caller-supplied SQL string to the driver
5. Read-only transaction wrap with TRANCOUNT-guard
6. `READ COMMITTED` isolation + `LOCK_TIMEOUT 5000` prepended to every batch
7. `requestTimeout: 15000` (configurable)
8. Per-row hard cap (1000) + per-cell 64 KB truncation
9. No tool ever invokes `EXEC` / a stored procedure
10. Single-statement queries only

For read-side confidentiality (e.g., to prevent `sys.sql_logins` exposure), use a least-privileged DB user — `db_datareader` plus `VIEW DEFINITION` on the schemas you care about.

## Auto-updates

Claude Code does not auto-update third-party plugins by default:

1. Run `/plugin` in Claude Code
2. Marketplaces → pattymarket → enable Auto-update

After enabling, this plugin updates on every session start. After an update, you may need to re-run `npm install --omit=dev --prefix <plugin-path>` if dependencies changed.

## Development

```bash
# unit tests (no DB needed)
npm test

# integration tests (gated on MSSQL_* env vars)
MSSQL_HOST=localhost MSSQL_USER=sa MSSQL_PASSWORD=... MSSQL_DATABASE=master \
  MSSQL_TRUST_SERVER_CERTIFICATE=true \
  npm run test:integration
```

## License

MIT
```

- [ ] **Step 2: Commit**

```bash
git add README.md
git commit -m "Add full README: install, config, security model, dev workflow"
```

---

## Task 12: GitHub repo + pattymarket integration

**Files:**
- Modify: `~/dev/pattymarket/.claude-plugin/marketplace.json`

This task is partly external (creating the GitHub repo). It must be done before users can `claude plugin install read-sql-server`.

- [ ] **Step 1: Create the GitHub repo**

```bash
gh repo create patrickdwyer33/read-sql-server --public \
  --description "MCP server for read-only SQL Server schema discovery (Claude Code plugin)" \
  --source=/Users/patrick/dev/read-sql-server \
  --remote=origin \
  --push
```

Expected: repo created, current `main` branch pushed. Verify by visiting `https://github.com/patrickdwyer33/read-sql-server`.

- [ ] **Step 2: Add the plugin to pattymarket**

Edit `/Users/patrick/dev/pattymarket/.claude-plugin/marketplace.json`. After the existing `captain` entry in the `plugins` array, add:

```json
{
  "name": "read-sql-server",
  "description": "MCP server for connecting to SQL Server (SQL Auth) and running read-only schema/discovery queries against a privileged login.",
  "version": "0.1.0",
  "source": {
    "source": "url",
    "url": "https://github.com/patrickdwyer33/read-sql-server.git"
  },
  "author": {
    "name": "Patrick Dwyer",
    "email": "patrick@patrickdwyer.com"
  }
}
```

- [ ] **Step 3: Commit and push pattymarket**

```bash
cd /Users/patrick/dev/pattymarket
git add .claude-plugin/marketplace.json
git commit -m "Add read-sql-server plugin to marketplace"
git push
```

- [ ] **Step 4: End-to-end install test**

In a fresh Claude Code session:

```
/plugin
```

Navigate: Marketplaces → pattymarket → read-sql-server → Install. Expected: install succeeds. The MCP server starts on next session and emits the dependencies-missing message; user runs `npm install`; subsequent start emits the env-vars-missing message; user creates `.env`; subsequent start succeeds and `list_tables` etc. work.

- [ ] **Step 5: Tag v0.1.0**

```bash
cd /Users/patrick/dev/read-sql-server
git tag -a v0.1.0 -m "v0.1.0: initial release"
git push origin v0.1.0
```

---

## Self-review

- **Spec coverage:** every spec section has a task. Architecture (Task 1 + scaffold), Distribution (Task 12), Tool surface (Tasks 7-9), Filter shape (Task 3), Defense in depth (Tasks 2/3/4/5/9 + 10), Connection config (Task 5 + README), Install + permission flow (Tasks 6 + 9 + 11), Components (each its own task), Error handling (handler in Task 9 + per-tool throws), Testing (Task 10), Open Questions (none actionable in v0.1.0).
- **Placeholder scan:** no TBDs, no "implement later", every code step has actual code, every command has expected output.
- **Type consistency:** `executor` shape `(sql, params) => {recordset}` consistent across Tasks 2, 7, 8, 9, 10. `Filter` schema and op enum match between Tasks 3 and 9. `quoteIdent` exported from Task 2 and used in Tasks 3, 7, 8.
