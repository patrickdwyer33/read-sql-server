import { test } from "node:test";
import assert from "node:assert/strict";
import {
  listDatabases,
  listSchemas,
  listTables,
  describeTable,
  listRoutines,
  getObjectDefinition,
  dumpSchema,
} from "../src/tools/discovery.js";

function fakeExecutor(responses) {
  // responses is a function (sql, params) => recordset for that call
  const calls = [];
  const exec = async (sql, params) => {
    calls.push({ sql, params });
    return { recordset: responses(sql, params) ?? [] };
  };
  return { exec, calls };
}

test("listDatabases returns name/create_date/state/recovery_model", async () => {
  const { exec, calls } = fakeExecutor(() => [
    { name: "master", create_date: "x", state: "ONLINE", recovery_model: "SIMPLE" },
  ]);
  const r = await listDatabases(exec);
  assert.match(calls[0].sql, /sys\.databases/);
  assert.equal(r[0].name, "master");
});

test("listSchemas filters by database when provided", async () => {
  const { exec, calls } = fakeExecutor(() => [{ schema_name: "dbo", owner: "dbo" }]);
  await listSchemas(exec);
  assert.match(calls[0].sql, /INFORMATION_SCHEMA\.SCHEMATA/);
});

test("listTables filters by schema and name_like with escaped wildcards", async () => {
  const { exec, calls } = fakeExecutor(() => []);
  await listTables(exec, { schema: "dbo", name_like: "User%" });
  assert.match(calls[0].sql, /TABLE_SCHEMA = @schema/);
  assert.match(calls[0].sql, /TABLE_NAME LIKE @name_like ESCAPE '\\\\'/);
  assert.equal(calls[0].params.schema, "dbo");
  assert.equal(calls[0].params.name_like, "%User\\%%");
});

test("describeTable assembles columns + pk + fks_out + fks_in + indexes", async () => {
  const responses = (sql) => {
    if (/INFORMATION_SCHEMA\.COLUMNS/.test(sql)) {
      return [
        { COLUMN_NAME: "Id", DATA_TYPE: "int", IS_NULLABLE: "NO", COLUMN_DEFAULT: null,
          CHARACTER_MAXIMUM_LENGTH: null, NUMERIC_PRECISION: 10, NUMERIC_SCALE: 0 },
      ];
    }
    if (/INFORMATION_SCHEMA\.KEY_COLUMN_USAGE/.test(sql) && /PRIMARY KEY/.test(sql)) {
      return [{ COLUMN_NAME: "Id" }];
    }
    if (/foreign_keys/.test(sql) && /parent_object_id/.test(sql)) {
      return []; // fks_out
    }
    if (/foreign_keys/.test(sql) && /referenced_object_id/.test(sql)) {
      return []; // fks_in
    }
    if (/sys\.indexes/.test(sql)) {
      return [{ index_name: "PK_Users", type: "CLUSTERED", is_unique: true, is_primary_key: true, columns: "Id" }];
    }
    return [];
  };
  const { exec } = fakeExecutor(responses);
  const r = await describeTable(exec, { schema: "dbo", table: "Users" });
  assert.equal(r.columns.length, 1);
  assert.equal(r.columns[0].name, "Id");
  assert.deepEqual(r.pk_columns, ["Id"]);
  assert.deepEqual(r.fks_out, []);
  assert.deepEqual(r.fks_in, []);
  assert.equal(r.indexes.length, 1);
});

test("listRoutines filters by schema and kind", async () => {
  const { exec, calls } = fakeExecutor(() => []);
  await listRoutines(exec, { schema: "dbo", kind: "PROCEDURE" });
  assert.match(calls[0].sql, /sys\.objects/);
  assert.match(calls[0].sql, /SCHEMA_NAME\(schema_id\) = @schema/);
  assert.equal(calls[0].params.kind, "P"); // procs are type 'P'
});

test("getObjectDefinition returns sys.sql_modules definition", async () => {
  const { exec, calls } = fakeExecutor(() => [{ definition: "CREATE PROC ... AS BEGIN SELECT 1 END" }]);
  const r = await getObjectDefinition(exec, { schema: "dbo", name: "MyProc" });
  assert.match(calls[0].sql, /sys\.sql_modules/);
  assert.match(calls[0].sql, /OBJECT_ID\(@qname\)/);
  assert.equal(calls[0].params.qname, "[dbo].[MyProc]");
  assert.match(r.definition, /CREATE PROC/);
});

test("getObjectDefinition returns null for unknown object", async () => {
  const { exec } = fakeExecutor(() => []);
  const r = await getObjectDefinition(exec, { schema: "dbo", name: "Bogus" });
  assert.equal(r, null);
});

test("dumpSchema issues separate queries for tables, views, routines", async () => {
  const responses = (sql) => {
    if (/TABLE_TYPE = 'BASE TABLE'/.test(sql)) return [{ TABLE_SCHEMA: "dbo", TABLE_NAME: "Users" }];
    if (/TABLE_TYPE = 'VIEW'/.test(sql)) return [];
    if (/sys\.objects/.test(sql)) return [];
    if (/INFORMATION_SCHEMA\.COLUMNS/.test(sql)) return [];
    return [];
  };
  const { exec, calls } = fakeExecutor(responses);
  const r = await dumpSchema(exec, {});
  assert.ok(calls.length >= 3);
  assert.ok(Array.isArray(r.tables));
  assert.ok(Array.isArray(r.views));
  assert.ok(Array.isArray(r.routines));
});
