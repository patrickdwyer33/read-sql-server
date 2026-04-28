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
