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
