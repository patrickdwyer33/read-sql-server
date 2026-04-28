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
