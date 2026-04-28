import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import sql from "mssql";
import { wrapBatch } from "../src/safety.js";
import { listTables, describeTable } from "../src/tools/discovery.js";
import { sampleRows, countRows } from "../src/tools/data.js";

const haveCreds =
  process.env.MSSQL_HOST &&
  process.env.MSSQL_USER &&
  process.env.MSSQL_PASSWORD &&
  process.env.MSSQL_DATABASE;

describe("integration (gated on MSSQL_* env)", { skip: !haveCreds }, () => {
  let pool;

  before(async () => {
    pool = new sql.ConnectionPool({
      server: process.env.MSSQL_HOST,
      port: parseInt(process.env.MSSQL_PORT || "1433"),
      user: process.env.MSSQL_USER,
      password: process.env.MSSQL_PASSWORD,
      database: process.env.MSSQL_DATABASE,
      options: {
        encrypt: process.env.MSSQL_ENCRYPT !== "false",
        trustServerCertificate: process.env.MSSQL_TRUST_SERVER_CERTIFICATE === "true",
      },
    });
    await pool.connect();
    await pool.request().query(`
      IF OBJECT_ID('dbo.RsstUsers', 'U') IS NULL
        CREATE TABLE dbo.RsstUsers (Id INT PRIMARY KEY, Email NVARCHAR(200), Status NVARCHAR(20));
      DELETE FROM dbo.RsstUsers;
      INSERT INTO dbo.RsstUsers (Id, Email, Status) VALUES (1, 'a@b.com', 'Active'), (2, 'c@d.com', 'Inactive');
    `);
  });

  after(async () => {
    await pool.request().query("DROP TABLE IF EXISTS dbo.RsstUsers;");
    await pool.close();
  });

  const exec = async (s, params = {}) => {
    const req = pool.request();
    for (const [k, v] of Object.entries(params)) req.input(k, v);
    return req.query(wrapBatch(s));
  };

  test("listTables finds RsstUsers", async () => {
    const r = await listTables(exec, { schema: "dbo", name_like: "RsstUsers" });
    assert.ok(r.find((t) => t.name === "RsstUsers"));
  });

  test("describeTable returns columns and PK", async () => {
    const r = await describeTable(exec, { schema: "dbo", table: "RsstUsers" });
    assert.deepEqual(
      r.columns.map((c) => c.name).sort(),
      ["Email", "Id", "Status"]
    );
    assert.deepEqual(r.pk_columns, ["Id"]);
  });

  test("sampleRows + countRows round-trip", async () => {
    const rows = await sampleRows(exec, { schema: "dbo", table: "RsstUsers", limit: 10 });
    assert.equal(rows.length, 2);
    const cnt = await countRows(exec, {
      schema: "dbo",
      table: "RsstUsers",
      filters: [{ column: "Status", op: "=", value: "Active" }],
    });
    assert.equal(cnt.count, 1);
  });

  test("ROLLBACK wrap prevents writes", async () => {
    // Try to use the executor to issue an UPDATE — should error or be rolled back
    try {
      await exec("UPDATE dbo.RsstUsers SET Status = 'Hacked' WHERE Id = 1");
    } catch {
      /* may error; that's fine */
    }
    const cnt = await pool
      .request()
      .query("SELECT COUNT(*) AS c FROM dbo.RsstUsers WHERE Status = 'Hacked'");
    assert.equal(cnt.recordset[0].c, 0, "rollback wrap must prevent UPDATE from persisting");
  });
});
