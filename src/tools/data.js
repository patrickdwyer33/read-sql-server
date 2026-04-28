import { quoteIdent, loadTableMetadata } from "../identifiers.js";
import { buildWhere } from "../filters.js";

const MIN_LIMIT = 1;
const MAX_LIMIT = 1000;

function clampLimit(limit, fallback) {
  const n = Number.isFinite(limit) ? Math.floor(limit) : fallback;
  return Math.max(MIN_LIMIT, Math.min(MAX_LIMIT, n));
}

function buildOrderBy(orderBy, validCols) {
  if (!orderBy || orderBy.length === 0) return "";
  const validSet = new Set(validCols);
  const parts = orderBy.map((o) => {
    if (!validSet.has(o.column)) {
      throw { code: "unknown_identifier", message: `Unknown column in order_by: ${o.column}` };
    }
    const dir = (o.dir || "ASC").toUpperCase();
    if (dir !== "ASC" && dir !== "DESC") {
      throw { code: "invalid_filter", message: `order_by dir must be ASC or DESC, got: ${o.dir}` };
    }
    return `${quoteIdent(o.column)} ${dir}`;
  });
  return `ORDER BY ${parts.join(", ")}`;
}

async function requireTableMeta(exec, schema, table) {
  const meta = await loadTableMetadata(exec, schema, table);
  if (!meta) {
    throw { code: "unknown_identifier", message: `Unknown table: ${schema}.${table}` };
  }
  return meta;
}

export async function sampleRows(exec, { schema, table, columns, filters, order_by, limit }) {
  const meta = await requireTableMeta(exec, schema, table);
  let colsSql;
  if (!columns || columns.length === 0) {
    colsSql = "*";
  } else {
    const validSet = new Set(meta.columns);
    for (const c of columns) {
      if (!validSet.has(c)) {
        throw { code: "unknown_identifier", message: `Unknown column: ${c}` };
      }
    }
    colsSql = columns.map(quoteIdent).join(", ");
  }
  const { whereSql, params } = buildWhere(filters, meta.columns);
  const orderSql = buildOrderBy(order_by, meta.columns);
  const n = clampLimit(limit, 50);
  const sql = `SELECT TOP (${n}) ${colsSql} FROM ${quoteIdent(schema)}.${quoteIdent(table)} ${whereSql} ${orderSql}`.trim();
  const r = await exec(sql, params);
  return r.recordset;
}

export async function countRows(exec, { schema, table, filters }) {
  const meta = await requireTableMeta(exec, schema, table);
  const { whereSql, params } = buildWhere(filters, meta.columns);
  const sql = `SELECT COUNT(*) AS [count] FROM ${quoteIdent(schema)}.${quoteIdent(table)} ${whereSql}`.trim();
  const r = await exec(sql, params);
  return { count: r.recordset[0].count };
}

export async function distinctValues(exec, { schema, table, column, filters, limit }) {
  const meta = await requireTableMeta(exec, schema, table);
  if (!meta.columns.includes(column)) {
    throw { code: "unknown_identifier", message: `Unknown column: ${column}` };
  }
  const { whereSql, params } = buildWhere(filters, meta.columns);
  const n = clampLimit(limit, 100);
  const col = quoteIdent(column);
  const sql = `SELECT TOP (${n}) ${col} AS [value], COUNT(*) AS [count] FROM ${quoteIdent(schema)}.${quoteIdent(table)} ${whereSql} GROUP BY ${col} ORDER BY [count] DESC`.trim();
  const r = await exec(sql, params);
  return r.recordset;
}
