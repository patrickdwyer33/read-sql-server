import { quoteIdent } from "../identifiers.js";
import { buildLikePattern } from "../filters.js";

export async function listDatabases(exec) {
  const r = await exec(
    `SELECT name, create_date, state_desc AS state, recovery_model_desc AS recovery_model
     FROM sys.databases
     ORDER BY name`,
    {}
  );
  return r.recordset;
}

export async function listSchemas(exec, { database } = {}) {
  // Note: cross-DB not supported per spec; database arg is informational only
  const r = await exec(
    `SELECT SCHEMA_NAME AS schema_name, SCHEMA_OWNER AS owner
     FROM INFORMATION_SCHEMA.SCHEMATA
     ORDER BY SCHEMA_NAME`,
    {}
  );
  return r.recordset;
}

export async function listTables(exec, { schema, name_like } = {}) {
  const where = [];
  const params = {};
  if (schema) {
    where.push("TABLE_SCHEMA = @schema");
    params.schema = schema;
  }
  if (name_like) {
    where.push("TABLE_NAME LIKE @name_like ESCAPE '\\\\'");
    params.name_like = buildLikePattern(name_like);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const r = await exec(
    `SELECT t.TABLE_SCHEMA AS [schema], t.TABLE_NAME AS name, t.TABLE_TYPE AS type,
            CAST(p.rows AS bigint) AS row_count_estimate
     FROM INFORMATION_SCHEMA.TABLES t
     LEFT JOIN sys.partitions p
       ON p.object_id = OBJECT_ID(QUOTENAME(t.TABLE_SCHEMA) + '.' + QUOTENAME(t.TABLE_NAME))
       AND p.index_id IN (0, 1)
     ${whereSql}
     ORDER BY t.TABLE_SCHEMA, t.TABLE_NAME`,
    params
  );
  return r.recordset.map((row) => ({
    ...row,
    type: row.type === "BASE TABLE" ? "TABLE" : row.type,
  }));
}

export async function describeTable(exec, { schema, table }) {
  const cols = await exec(
    `SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE, COLUMN_DEFAULT,
            CHARACTER_MAXIMUM_LENGTH, NUMERIC_PRECISION, NUMERIC_SCALE
     FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = @schema AND TABLE_NAME = @table
     ORDER BY ORDINAL_POSITION`,
    { schema, table }
  );
  if (cols.recordset.length === 0) {
    throw { code: "unknown_identifier", message: `Unknown table: ${schema}.${table}` };
  }

  const pk = await exec(
    `SELECT kcu.COLUMN_NAME
     FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
     JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE kcu
       ON tc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
      AND tc.TABLE_SCHEMA = kcu.TABLE_SCHEMA
     WHERE tc.CONSTRAINT_TYPE = 'PRIMARY KEY'
       AND tc.TABLE_SCHEMA = @schema AND tc.TABLE_NAME = @table
     ORDER BY kcu.ORDINAL_POSITION`,
    { schema, table }
  );

  const fkOut = await exec(
    `SELECT fk.name AS fk_name,
            SCHEMA_NAME(tp.schema_id) + '.' + tp.name + '.' + cp.name AS parent,
            SCHEMA_NAME(tr.schema_id) + '.' + tr.name + '.' + cr.name AS referenced,
            fk.delete_referential_action_desc AS delete_action,
            fk.update_referential_action_desc AS update_action
     FROM sys.foreign_keys fk
     JOIN sys.tables tp ON tp.object_id = fk.parent_object_id
     JOIN sys.tables tr ON tr.object_id = fk.referenced_object_id
     JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
     JOIN sys.columns cp ON cp.object_id = fk.parent_object_id AND cp.column_id = fkc.parent_column_id
     JOIN sys.columns cr ON cr.object_id = fk.referenced_object_id AND cr.column_id = fkc.referenced_column_id
     WHERE SCHEMA_NAME(tp.schema_id) = @schema AND tp.name = @table`,
    { schema, table }
  );

  const fkIn = await exec(
    `SELECT fk.name AS fk_name,
            SCHEMA_NAME(tp.schema_id) + '.' + tp.name + '.' + cp.name AS parent,
            SCHEMA_NAME(tr.schema_id) + '.' + tr.name + '.' + cr.name AS referenced,
            fk.delete_referential_action_desc AS delete_action,
            fk.update_referential_action_desc AS update_action
     FROM sys.foreign_keys fk
     JOIN sys.tables tp ON tp.object_id = fk.parent_object_id
     JOIN sys.tables tr ON tr.object_id = fk.referenced_object_id
     JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
     JOIN sys.columns cp ON cp.object_id = fk.parent_object_id AND cp.column_id = fkc.parent_column_id
     JOIN sys.columns cr ON cr.object_id = fk.referenced_object_id AND cr.column_id = fkc.referenced_column_id
     WHERE SCHEMA_NAME(tr.schema_id) = @schema AND tr.name = @table`,
    { schema, table }
  );

  const idx = await exec(
    `SELECT i.name AS index_name, i.type_desc AS type, i.is_unique, i.is_primary_key,
            STRING_AGG(c.name, ',') WITHIN GROUP (ORDER BY ic.key_ordinal) AS columns
     FROM sys.indexes i
     JOIN sys.tables t ON t.object_id = i.object_id
     JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
     JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
     WHERE SCHEMA_NAME(t.schema_id) = @schema AND t.name = @table
       AND i.index_id > 0
     GROUP BY i.name, i.type_desc, i.is_unique, i.is_primary_key`,
    { schema, table }
  );

  return {
    schema,
    table,
    columns: cols.recordset.map((c) => ({
      name: c.COLUMN_NAME,
      type: c.DATA_TYPE,
      nullable: c.IS_NULLABLE === "YES",
      default: c.COLUMN_DEFAULT,
      max_len: c.CHARACTER_MAXIMUM_LENGTH,
      precision: c.NUMERIC_PRECISION,
      scale: c.NUMERIC_SCALE,
    })),
    pk_columns: pk.recordset.map((r) => r.COLUMN_NAME),
    fks_out: fkOut.recordset,
    fks_in: fkIn.recordset,
    indexes: idx.recordset.map((i) => ({
      ...i,
      columns: i.columns ? i.columns.split(",") : [],
    })),
  };
}

const ROUTINE_KIND_MAP = { PROCEDURE: "P", FUNCTION: "FN", TRIGGER: "TR" };

export async function listRoutines(exec, { schema, kind } = {}) {
  const where = ["o.type IN ('P', 'FN', 'IF', 'TF', 'TR')"];
  const params = {};
  if (schema) {
    where.push("SCHEMA_NAME(schema_id) = @schema");
    params.schema = schema;
  }
  if (kind) {
    if (!ROUTINE_KIND_MAP[kind]) {
      throw { code: "invalid_filter", message: `Unsupported routine kind: ${kind}` };
    }
    if (kind === "FUNCTION") {
      where.push("o.type IN ('FN', 'IF', 'TF')");
    } else {
      where.push("o.type = @kind");
      params.kind = ROUTINE_KIND_MAP[kind];
    }
  }
  const r = await exec(
    `SELECT SCHEMA_NAME(schema_id) AS [schema], o.name,
            CASE o.type
              WHEN 'P' THEN 'PROCEDURE'
              WHEN 'FN' THEN 'FUNCTION'
              WHEN 'IF' THEN 'FUNCTION'
              WHEN 'TF' THEN 'FUNCTION'
              WHEN 'TR' THEN 'TRIGGER'
            END AS kind,
            o.create_date AS created, o.modify_date AS modified
     FROM sys.objects o
     WHERE ${where.join(" AND ")}
     ORDER BY [schema], name`,
    params
  );
  return r.recordset;
}

export async function getObjectDefinition(exec, { schema, name }) {
  const qname = `${quoteIdent(schema)}.${quoteIdent(name)}`;
  const r = await exec(
    `SELECT sys.sql_modules.definition
     FROM sys.sql_modules
     WHERE object_id = OBJECT_ID(@qname)`,
    { qname }
  );
  if (!r.recordset[0] || r.recordset[0].definition == null) return null;
  return { definition: r.recordset[0].definition };
}

export async function dumpSchema(exec, { schemas } = {}) {
  const schemaFilter = schemas && schemas.length
    ? `AND TABLE_SCHEMA IN (${schemas.map((_, i) => `@s${i}`).join(", ")})`
    : "";
  const params = {};
  if (schemas) schemas.forEach((s, i) => (params[`s${i}`] = s));

  const tables = await exec(
    `SELECT TABLE_SCHEMA AS [schema], TABLE_NAME AS name
     FROM INFORMATION_SCHEMA.TABLES
     WHERE TABLE_TYPE = 'BASE TABLE' ${schemaFilter}
     ORDER BY TABLE_SCHEMA, TABLE_NAME`,
    params
  );
  const views = await exec(
    `SELECT TABLE_SCHEMA AS [schema], TABLE_NAME AS name
     FROM INFORMATION_SCHEMA.TABLES
     WHERE TABLE_TYPE = 'VIEW' ${schemaFilter}
     ORDER BY TABLE_SCHEMA, TABLE_NAME`,
    params
  );

  const tableDetails = [];
  for (const t of tables.recordset) {
    try {
      tableDetails.push(await describeTable(exec, { schema: t.schema ?? t.TABLE_SCHEMA, table: t.name ?? t.TABLE_NAME }));
    } catch (_) {
      // skip tables that cannot be described (e.g. permission denied)
    }
  }

  const routines = await listRoutines(exec, {});
  return {
    tables: tableDetails,
    views: views.recordset,
    routines,
  };
}
