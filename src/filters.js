import { quoteIdent } from "./identifiers.js";

const SIMPLE_OPS = new Set(["=", "!=", "<", "<=", ">", ">=", "LIKE"]);
const NULL_OPS = new Set(["IS NULL", "IS NOT NULL"]);
const LIST_OPS = new Set(["IN", "NOT IN"]);
const MAX_IN_LIST = 500;

export function buildWhere(filters, validColumns) {
  if (!filters || filters.length === 0) {
    return { whereSql: "", params: {} };
  }
  const validSet = new Set(validColumns);
  const clauses = [];
  const params = {};
  let i = 0;

  for (const f of filters) {
    if (!validSet.has(f.column)) {
      throw { code: "unknown_identifier", message: `Unknown column: ${f.column}` };
    }
    const col = quoteIdent(f.column);

    if (SIMPLE_OPS.has(f.op)) {
      const pname = `p${i++}`;
      params[pname] = f.value;
      clauses.push(`${col} ${f.op} @${pname}`);
    } else if (NULL_OPS.has(f.op)) {
      clauses.push(`${col} ${f.op}`);
    } else if (LIST_OPS.has(f.op)) {
      if (!Array.isArray(f.values) || f.values.length === 0) {
        throw { code: "invalid_filter", message: `${f.op} requires non-empty values array` };
      }
      if (f.values.length > MAX_IN_LIST) {
        throw {
          code: "in_list_too_large",
          message: `${f.op} list has ${f.values.length} entries; max is ${MAX_IN_LIST}`,
        };
      }
      const placeholders = f.values.map((v) => {
        const pname = `p${i++}`;
        params[pname] = v;
        return `@${pname}`;
      });
      clauses.push(`${col} ${f.op} (${placeholders.join(", ")})`);
    } else {
      throw { code: "invalid_filter", message: `Unsupported op: ${f.op}` };
    }
  }

  return { whereSql: `WHERE ${clauses.join(" AND ")}`, params };
}

export function buildLikePattern(input) {
  if (typeof input !== "string") {
    throw { code: "invalid_filter", message: "name_like must be a string" };
  }
  const escaped = input
    .replaceAll("\\", "\\\\")
    .replaceAll("%", "\\%")
    .replaceAll("_", "\\_")
    .replaceAll("[", "\\[")
    .replaceAll("]", "\\]");
  return `%${escaped}%`;
}
