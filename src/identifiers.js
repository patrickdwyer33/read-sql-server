export function quoteIdent(name) {
  if (typeof name !== "string" || name.length === 0) {
    throw { code: "invalid_identifier", message: "Identifier must be a non-empty string" };
  }
  return `[${name.replaceAll("]", "]]")}]`;
}

export async function loadTableMetadata(executor, schema, table) {
  const result = await executor(
    `SELECT COLUMN_NAME
     FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = @schema AND TABLE_NAME = @table
     ORDER BY ORDINAL_POSITION`,
    { schema, table }
  );
  if (result.recordset.length === 0) return null;
  return {
    schema,
    table,
    columns: result.recordset.map((r) => r.COLUMN_NAME),
  };
}
