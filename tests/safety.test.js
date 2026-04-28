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
