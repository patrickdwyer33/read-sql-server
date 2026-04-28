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
