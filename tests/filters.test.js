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
