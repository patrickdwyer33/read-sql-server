# read-sql-server: design

A small Claude Code plugin that exposes a Model Context Protocol (MCP) server for connecting to a SQL Server instance with SQL Auth and running read-only schema-discovery and structured-data queries. Distributed via the `pattymarket` marketplace alongside `captain`.

## Goal

Let an agentic coding assistant understand the structure of a SQL Server database — tables, columns, relationships, definitions — and inspect data via tightly constrained, parameterized queries. Suitable for use against a privileged login: the JS layer must make mutations, DDL, and stored-procedure execution impossible by construction. The read surface is unconstrained — anything the connection login can SELECT, the MCP can return.

## Non-goals

- Executing arbitrary user-supplied SQL.
- Running stored procedures or functions (`EXEC`, `sp_executesql`, etc.).
- Mutations of any kind (INSERT/UPDATE/DELETE/DDL).
- Joins, CTEs, UNIONs, subqueries, or any compound query in the data tools.
- Multi-connection / multi-profile config (see Open Questions for v0.2 candidate).
- Confidentiality of read data — if the configured login can SELECT something (including `sys.sql_logins`, proc/view source, etc.), the MCP can return it. Use a least-privileged DB user if you need read-side confinement.

## Architecture

```
~/dev/read-sql-server/
├── .claude-plugin/plugin.json     # plugin metadata + mcpServers entry
├── package.json                   # deps: @modelcontextprotocol/sdk, mssql, dotenv, zod
├── server.js                      # MCP entry; routes tool calls
├── src/
│   ├── connection.js              # env-var config + pool factory
│   ├── identifiers.js             # validate/quote schema/table/column names against live metadata (no cache)
│   ├── filters.js                 # convert structured filters → parameterized WHERE
│   ├── tools/
│   │   ├── discovery.js           # 7 metadata tools (sys.* / INFORMATION_SCHEMA only)
│   │   └── data.js                # 3 data tools (sample/count/distinct, structured params only)
│   └── safety.js                  # query batch wrapping (transaction + session SET + per-cell truncation)
├── README.md                      # install, env vars, install-permission flow, security model
└── .gitignore
```

The plugin follows the `captain` pattern: a git repo at `~/dev/<plugin>` that gets a corresponding entry in `~/dev/pattymarket/.claude-plugin/marketplace.json` pointing at its GitHub URL.

## Distribution

**Prereq before distribution:** the GitHub repo at `github.com/patrickdwyer33/read-sql-server` must exist and have at least one commit before adding the marketplace entry. `claude plugin install` performs `git clone` against the URL — a missing repo produces an opaque clone error rather than a structured plugin-resolution failure, and breaks `pattymarket` for everyone using the marketplace until fixed.

`pattymarket` marketplace gains a new plugin entry:

```json
{
  "name": "read-sql-server",
  "description": "MCP server for connecting to SQL Server (SQL Auth) and running read-only schema/discovery queries against a privileged login.",
  "version": "0.1.0",
  "source": {
    "source": "url",
    "url": "https://github.com/patrickdwyer33/read-sql-server.git"
  },
  "author": { "name": "Patrick Dwyer", "email": "patrick@patrickdwyer.com" }
}
```

Install path:
```
claude plugin marketplace add patrickdwyer33/pattymarket
claude plugin install read-sql-server
```

The plugin's `.claude-plugin/plugin.json` declares one MCP server. `${CLAUDE_PLUGIN_ROOT}` is a Claude Code substitution variable that resolves to the plugin's install directory (verified pattern — captain's `hooks.json` uses the same variable).

```json
{
  "mcpServers": {
    "read-sql-server": {
      "command": "node",
      "args": ["${CLAUDE_PLUGIN_ROOT}/server.js"]
    }
  }
}
```

## Tool surface

### Discovery tools (7)

Each runs a static, parameterized query against `sys.*` and `INFORMATION_SCHEMA.*` views.

| Tool | Inputs | Returns |
|---|---|---|
| `list_databases` | — | `name`, `create_date`, `state`, `recovery_model` |
| `list_schemas` | `database?` | `schema_name`, `owner` |
| `list_tables` | `schema?`, `name_like?` | `schema`, `name`, `type` (`TABLE`/`VIEW`), `row_count_estimate` |
| `describe_table` | `schema`, `table` | `columns[]` (name, type, nullable, default, max_len, precision, scale), `pk_columns[]`, `fks_out[]`, `fks_in[]`, `indexes[]` |
| `list_routines` | `schema?`, `kind?` (`PROCEDURE`/`FUNCTION`/`TRIGGER`) | `schema`, `name`, `kind`, `created`, `modified` |
| `get_object_definition` | `schema`, `name` | `definition` (source SQL from `sys.sql_modules`) |
| `dump_schema` | `schemas?` (filter list) | one-shot `tables[]` (each with columns, pk, fks_out, fks_in), `views[]`, `routines[]` (name + kind, no source) |

`describe_table` returns both outgoing FKs (`fks_out`) and incoming FKs (`fks_in`) for impact analysis. `dump_schema` is the high-leverage primitive for "agent boots, needs full schema overview" — it replaces what would otherwise be `1 + N(schemas) + N(tables)` discovery calls. `list_indexes` and `list_foreign_keys` were dropped as redundant with `describe_table`.

`name_like` for `list_tables` escapes LIKE pattern metacharacters (`%`, `_`, `[`, `]`) using `ESCAPE '\'` before binding, so user input is treated as a literal pattern unless they explicitly include wildcards via a separate API (not currently exposed).

### Data tools (3)

No SQL strings from the caller. All inputs are typed. Identifiers are validated against live metadata; values flow as driver parameters.

| Tool | Inputs | Returns |
|---|---|---|
| `sample_rows` | `schema`, `table`, `columns?` (default `*`), `filters?`, `order_by?` (`[{column, dir}]`), `limit` (1–1000, default 50) | rows |
| `count_rows` | `schema`, `table`, `filters?` | `count` |
| `distinct_values` | `schema`, `table`, `column`, `filters?`, `limit` (1–1000, default 100) | `[{value, count}]` |

### Filter shape

```ts
type Filter = {
  column: string;
  op: '=' | '!=' | '<' | '<=' | '>' | '>=' | 'IN' | 'NOT IN' | 'LIKE' | 'IS NULL' | 'IS NOT NULL';
  value?: unknown;     // omitted for IS NULL / IS NOT NULL
  values?: unknown[];  // for IN, NOT IN — capped at 500 entries
}
```

`filters: Filter[]` is **AND-only**. No OR, no nested groups, no expressions. If you need OR, call the tool twice. `BETWEEN` and `NOT LIKE` were dropped — `BETWEEN` is two filters with `>=`/`<=`, `NOT LIKE` was unused.

`IN` / `NOT IN` `values` length is capped at 500. SQL Server's hard parameter limit is 2,100 per request; 500 leaves headroom and produces a clean validation error rather than a driver error.

`LIKE` patterns are passed through verbatim — wildcards (`%`, `_`, `[`, `]`) in the value ARE interpreted as pattern metacharacters. This is intentional for `LIKE`. Use `=` if you want literal-string match.

## Defense in depth

The MCP enforces "no mutations, no DDL, no proc execution" at the JS layer regardless of what the connection login can do. Ten layers:

1. **Identifier validation against live metadata.** Schema/table/column names are looked up in `INFORMATION_SCHEMA` on every call (no cache). Unknown name → reject with `Unknown <kind>: <name>`. The shape regex was dropped — the live-metadata lookup is the boundary; a regex that excludes legitimate SQL Server identifiers (Unicode, hyphens, periods, `#`, `@`) breaks the tool against real-world databases without adding security beyond the lookup.
2. **Bracket-quoted emission.** Validated identifiers are emitted as `[bracketed]` with `]` → `]]` escape, defending against any character that survives a hypothetical metadata corruption.
3. **Driver-level parameterization.** All values bind via `mssql` `request.input('p0', value)` — never string-concatenated. `LIKE` patterns and `IN` lists all parameterized. `name_like` escapes pattern metacharacters via `ESCAPE '\'`.
4. **Server-side query construction only.** No code path forwards a caller-supplied SQL string to the driver. Discovery tools use static SQL with parameters; data tools assemble SQL from validated identifiers + parameter placeholders.
5. **Read-only transaction wrap with TRANCOUNT guard.** Every batch starts with `IF @@TRANCOUNT > 0 ROLLBACK; SET XACT_ABORT ON; BEGIN TRAN; <query>; ROLLBACK;`. The TRANCOUNT guard cleans any state left from a previous timeout-mid-transaction (where the request was cancelled between BEGIN TRAN and ROLLBACK and the connection was returned to the pool with an open transaction).
6. **Session SET options prepended to every batch.** `SET TRANSACTION ISOLATION LEVEL READ COMMITTED; SET LOCK_TIMEOUT 5000;` is prepended to every query batch (not applied "on connection acquire" — `mssql`'s pool has no acquire hook). `READ COMMITTED` is the SQL Server default and avoids dirty-reads-of-in-flight-writes that `READ UNCOMMITTED` would expose. `QUERY_GOVERNOR_COST_LIMIT` was dropped — its units (cost-estimate against a reference machine) are unreliable; `requestTimeout` is the deterministic backstop.
7. **Hard timeout.** `mssql` `requestTimeout: 15000` (configurable via `MSSQL_REQUEST_TIMEOUT_MS`). Connection acquire timeout 10s.
8. **Row + cell caps.** `limit` clamped server-side to `[1, 1000]`. Per-cell length capped at 64 KB during result assembly — values longer than that are truncated with a `...[truncated, NN bytes total]` marker. This prevents OOM on tables with `nvarchar(MAX)`/`varbinary(MAX)` columns without bookkeeping a payload-size measurement after the fact.
9. **No `EXEC`, no procedure invocation.** `get_object_definition` returns proc/function/trigger source text, but no tool runs them. There is no path from caller input to `EXEC`/`sp_executesql`/`xp_*`.
10. **No multi-statement.** Builder emits exactly one statement per call. No mid-string `;`, no trailing `;` appended (the BEGIN TRAN/ROLLBACK wrap is the only batch separator).

**Logging.** Every tool call writes one stderr line: tool name, validated identifiers, parameter count (not values), elapsed ms, row count.

## Connection config

All settings come from environment variables. Two equally supported flows:

1. **`.env` file** at the directory `claude` was launched from (typically the project root). Project-root `.env` should be `chmod 0600`, listed in `.gitignore`, and not stored in a directory under cloud sync (iCloud Drive, Dropbox, OneDrive). On startup the server logs `read-sql-server: loaded .env from <cwd>` or `read-sql-server: no .env at <cwd>; relying on environment / mcpServers config` so launch-CWD mismatches surface immediately.
2. **`mcpServers.env` block** in Claude Code's MCP config. Values set there override `.env`. If both are absent for a required variable, the server fails fast (see Install + permission flow below).

| Variable | Required | Default | Notes |
|---|---|---|---|
| `MSSQL_HOST` | yes | — | hostname or IP |
| `MSSQL_PORT` | no | `1433` | |
| `MSSQL_USER` | yes | — | SQL Auth login |
| `MSSQL_PASSWORD` | yes | — | SQL Auth password |
| `MSSQL_DATABASE` | yes | — | the only DB the MCP queries; no cross-DB 3-part-name support |
| `MSSQL_ENCRYPT` | no | `true` | TLS on the wire |
| `MSSQL_TRUST_SERVER_CERTIFICATE` | no | `false` | flip to `true` for self-signed / internal-CA certs (corporate SQL Server, Docker dev image) |
| `MSSQL_REQUEST_TIMEOUT_MS` | no | `15000` | hard cap per tool call |
| `MSSQL_POOL_MAX` | no | `4` | connection pool size |

Cross-database queries via 3-part names (`OtherDB.dbo.Tbl`) are NOT supported. Identifier validation only consults the connected database's metadata. If you need to query a different database, set `MSSQL_DATABASE` accordingly and restart Claude Code (or use the v0.2 multi-profile feature once it lands — see Open Questions).

`MSSQL_APP_NAME` was removed — the connection always identifies as `read-sql-server-mcp` in `sys.dm_exec_sessions`. If you need to distinguish multiple instances later, the variable can be added.

### TLS UX

`MSSQL_TRUST_SERVER_CERTIFICATE` is the single most likely first-run failure point. The defaults (`encrypt=true`, `trust=false`) reject self-signed and internal-CA certs, which most on-prem corporate SQL Servers and the `mcr.microsoft.com/mssql/server` Docker image use.

Two UX safeguards:

- On TLS handshake failure during connect, the server emits a structured error: `read-sql-server: TLS handshake failed (<underlying message>). If your SQL Server uses a self-signed or internal-CA certificate, set MSSQL_TRUST_SERVER_CERTIFICATE=true. This disables certificate validation — only do this on a trusted network.`
- On startup, if `MSSQL_TRUST_SERVER_CERTIFICATE=true`, the server logs a stderr warning: `read-sql-server: TLS certificate validation is DISABLED. This is unsafe outside of trusted dev environments.`

## Install + permission flow

Claude Code does not run `npm install` after cloning a plugin from a Git URL. To keep dependencies explicit and user-approved, the server **fails fast on first start** rather than self-installing. The first start checks dependencies AND env vars together so the user sees one combined diagnostic, not a sequence of cycles.

When `server.js` starts, it runs both checks and (if either fails) writes a single combined message to stderr and exits 1:

```
read-sql-server: cannot start.

[1] Dependencies not installed.
    Run this once to install (you'll be prompted to approve):
      npm install --omit=dev --prefix <resolved-plugin-path>
    This installs: mssql, @modelcontextprotocol/sdk, dotenv, zod (plus transitive deps).

[2] Required environment variables not set: MSSQL_HOST, MSSQL_USER, MSSQL_PASSWORD, MSSQL_DATABASE
    Set them in a .env file at the directory you launch Claude Code from, or in
    Claude Code's mcpServers.env block. Required: MSSQL_HOST, MSSQL_USER,
    MSSQL_PASSWORD, MSSQL_DATABASE.
```

Sections that don't apply are omitted. The plugin path is resolved at runtime via `path.dirname(fileURLToPath(import.meta.url))` so the `npm install` command is exact for the user's machine — the example path in this design (`<resolved-plugin-path>`) is a placeholder; in practice it expands to something like `~/.claude/plugins/cache/pattymarket/read-sql-server/<version>/`.

The user (or Claude on their behalf) runs the command; Claude Code's normal Bash permission prompt handles approval. After install + env-vars-set, the next MCP connect succeeds.

No silent installs. No postinstall scripts. No background processes.

## Components & responsibilities

- **`server.js`** — MCP entry. Starts MCP transport (stdio), runs the combined dep+env startup check, registers all tools with their input schemas (validated via `zod`), routes calls to the right module, formats responses.
- **`src/connection.js`** — Reads/validates env vars after `dotenv.config()` (logs CWD-load result). Constructs the `mssql` `ConnectionPool`. Logs the `MSSQL_TRUST_SERVER_CERTIFICATE` warning if set.
- **`src/identifiers.js`** — Looks up schemas/tables/columns in `INFORMATION_SCHEMA` on every call (no cache). Emits `[bracketed]` identifiers with `]]` escape.
- **`src/filters.js`** — Takes a validated table identifier + a `Filter[]` and returns `{ whereSql, params }` where `params` is a list of `{name, value}` for `request.input()`. Caps `IN`/`NOT IN` at 500 values; escapes `name_like` LIKE metacharacters.
- **`src/safety.js`** — Wraps every query batch as `IF @@TRANCOUNT > 0 ROLLBACK; SET TRANSACTION ISOLATION LEVEL READ COMMITTED; SET LOCK_TIMEOUT 5000; SET XACT_ABORT ON; BEGIN TRAN; <query>; ROLLBACK;`. Applies `requestTimeout`, clamps `limit`, performs per-cell 64 KB truncation. Catches TLS handshake errors and emits the structured diagnostic.
- **`src/tools/discovery.js`** — One function per discovery tool, each with static SQL and parameter binding only. `dump_schema` issues 3 batched queries (tables+columns+pk+fks, views, routines) and assembles the result.
- **`src/tools/data.js`** — Builders for `sample_rows`, `count_rows`, `distinct_values`. Compose validated identifiers + filter SQL + parameters; never accept raw SQL.

## Error handling

- **Validation errors** (unknown identifier, unsupported op, malformed filter, IN list >500) — return a structured tool error with a `code` (`unknown_identifier`, `invalid_filter`, `in_list_too_large`, etc.) and a human-readable `message`.
- **TLS errors** — surfaced with the structured TLS UX message described in Connection config.
- **Driver/connection errors** — surfaced as tool errors with the underlying `code` and a redacted message (no SQL, no parameter values).
- **Timeouts** — explicit `tool_timeout` error with the configured timeout value.
- **Result-too-large** — never throws; truncates per-cell at 64 KB with marker, returns up to `limit` rows.

## Testing

- **Unit**: `identifiers.js` (live-metadata lookup, escaping), `filters.js` (each op produces correct SQL + parameter binding, IN cap, LIKE-metachar escape), `safety.js` (transaction wrap, TRANCOUNT guard, per-cell truncation), tool input-schema validation.
- **Integration** (optional, gated on env vars): point at a local SQL Server (e.g., `mcr.microsoft.com/mssql/server` Docker image with `MSSQL_TRUST_SERVER_CERTIFICATE=true`), seed a tiny schema, exercise each tool end-to-end. Skipped in CI without credentials.

## Open Questions

- **v0.2: multi-profile config.** Real workflows compare prod/staging/dev, but v0.1 supports one connection per MCP instance. Candidate v0.2 design: `MSSQL_PROFILES_FILE` pointing at a JSON file with named profiles (`{ prod: {...}, staging: {...}, dev: {...} }`), and an optional `profile?` arg on every tool. Defer until the single-connection workflow proves limiting in practice.
