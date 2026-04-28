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
