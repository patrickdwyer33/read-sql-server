const PREAMBLE = [
  "IF @@TRANCOUNT > 0 ROLLBACK",
  "SET TRANSACTION ISOLATION LEVEL READ COMMITTED",
  "SET LOCK_TIMEOUT 5000",
  "SET XACT_ABORT ON",
  "BEGIN TRAN",
].join("; ");

export function wrapBatch(querySql) {
  return `${PREAMBLE}; ${querySql}; ROLLBACK;`;
}

export function truncateRows(rows, maxBytes = 65536) {
  return rows.map((row) => {
    const out = {};
    for (const [k, v] of Object.entries(row)) {
      if (typeof v === "string") {
        const len = Buffer.byteLength(v, "utf8");
        if (len > maxBytes) {
          out[k] = `${v.slice(0, maxBytes)}...[truncated, ${len} bytes total]`;
          continue;
        }
      } else if (Buffer.isBuffer(v)) {
        if (v.length > maxBytes) {
          const prefix = v.subarray(0, maxBytes).toString("base64");
          out[k] = `${prefix}...[truncated, ${v.length} bytes total]`;
          continue;
        }
      }
      out[k] = v;
    }
    return out;
  });
}
