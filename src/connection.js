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
