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
