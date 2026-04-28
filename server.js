import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import {
  loadEnv,
  validateRequiredEnv,
  createPool,
  tlsErrorMessage,
} from "./src/connection.js";
import { checkDependencies, formatStartupError } from "./src/startup.js";
import { wrapBatch, truncateRows } from "./src/safety.js";
import {
  listDatabases,
  listSchemas,
  listTables,
  describeTable,
  listRoutines,
  getObjectDefinition,
  dumpSchema,
} from "./src/tools/discovery.js";
import { sampleRows, countRows, distinctValues } from "./src/tools/data.js";

const PLUGIN_ROOT = dirname(fileURLToPath(import.meta.url));

// 1. Load .env from CWD with diagnostic
const envLoad = loadEnv();
process.stderr.write(
  envLoad.loaded
    ? `read-sql-server: loaded .env from ${envLoad.path}\n`
    : `read-sql-server: no .env at ${envLoad.path}; relying on environment / mcpServers config\n`
);

// 2. Combined startup check
const depCheck = checkDependencies(PLUGIN_ROOT);
const envCheck = validateRequiredEnv(process.env);
const startupError = formatStartupError({ depCheck, envCheck, pluginRoot: PLUGIN_ROOT });
if (startupError) {
  process.stderr.write(startupError);
  process.exit(1);
}

// 3. Construct pool (TLS errors caught and rewritten)
let pool;
try {
  pool = await createPool(process.env);
} catch (err) {
  if (/self signed certificate|certificate/i.test(err.message)) {
    process.stderr.write(tlsErrorMessage(err.message) + "\n");
  } else {
    process.stderr.write(`read-sql-server: connection failed: ${err.message}\n`);
  }
  process.exit(1);
}

// 4. Build executor closure: parameter binding + safety wrap + per-cell truncation
async function executor(sql, params = {}) {
  const wrapped = wrapBatch(sql);
  const request = pool.request();
  for (const [name, value] of Object.entries(params)) {
    request.input(name, value);
  }
  const t0 = Date.now();
  const result = await request.query(wrapped);
  const elapsed = Date.now() - t0;
  process.stderr.write(
    `read-sql-server: query elapsed=${elapsed}ms params=${Object.keys(params).length} rows=${result.recordset?.length ?? 0}\n`
  );
  if (result.recordset) {
    result.recordset = truncateRows(result.recordset);
  }
  return result;
}

// 5. Register tools
const server = new McpServer({ name: "read-sql-server", version: "0.1.0" });

const handler = (fn) => async (args) => {
  try {
    const result = await fn(executor, args);
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    };
  } catch (err) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({ code: err.code || "error", message: err.message || String(err) }),
        },
      ],
    };
  }
};

server.tool("list_databases", {}, handler(async (exec) => listDatabases(exec)));

server.tool(
  "list_schemas",
  { database: z.string().optional() },
  handler(async (exec, args) => listSchemas(exec, args))
);

server.tool(
  "list_tables",
  { schema: z.string().optional(), name_like: z.string().optional() },
  handler(async (exec, args) => listTables(exec, args))
);

server.tool(
  "describe_table",
  { schema: z.string(), table: z.string() },
  handler(async (exec, args) => describeTable(exec, args))
);

server.tool(
  "list_routines",
  {
    schema: z.string().optional(),
    kind: z.enum(["PROCEDURE", "FUNCTION", "TRIGGER"]).optional(),
  },
  handler(async (exec, args) => listRoutines(exec, args))
);

server.tool(
  "get_object_definition",
  { schema: z.string(), name: z.string() },
  handler(async (exec, args) => getObjectDefinition(exec, args))
);

server.tool(
  "dump_schema",
  { schemas: z.array(z.string()).optional() },
  handler(async (exec, args) => dumpSchema(exec, args))
);

const FilterShape = z.object({
  column: z.string(),
  op: z.enum(["=", "!=", "<", "<=", ">", ">=", "IN", "NOT IN", "LIKE", "IS NULL", "IS NOT NULL"]),
  value: z.unknown().optional(),
  values: z.array(z.unknown()).optional(),
});

server.tool(
  "sample_rows",
  {
    schema: z.string(),
    table: z.string(),
    columns: z.array(z.string()).optional(),
    filters: z.array(FilterShape).optional(),
    order_by: z.array(z.object({ column: z.string(), dir: z.enum(["ASC", "DESC"]).optional() })).optional(),
    limit: z.number().int().min(1).max(1000).optional(),
  },
  handler(async (exec, args) => sampleRows(exec, args))
);

server.tool(
  "count_rows",
  {
    schema: z.string(),
    table: z.string(),
    filters: z.array(FilterShape).optional(),
  },
  handler(async (exec, args) => countRows(exec, args))
);

server.tool(
  "distinct_values",
  {
    schema: z.string(),
    table: z.string(),
    column: z.string(),
    filters: z.array(FilterShape).optional(),
    limit: z.number().int().min(1).max(1000).optional(),
  },
  handler(async (exec, args) => distinctValues(exec, args))
);

// 6. Connect
const transport = new StdioServerTransport();
await server.connect(transport);
