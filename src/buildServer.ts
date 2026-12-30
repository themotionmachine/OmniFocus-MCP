import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { SetLevelRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { Logger } from './utils/logger.js';
import { setScriptLogger } from './utils/scriptExecution.js';
import { registerResources } from './resources/index.js';
import { withUpgradeNudge } from './daemon/upgradeNudge.js';
import { resolveAttachmentDirs } from './utils/attachmentDirs.js';

// Import tool definitions
import * as dumpDatabaseTool from './tools/definitions/dumpDatabase.js';
import * as addOmniFocusTaskTool from './tools/definitions/addOmniFocusTask.js';
import * as addProjectTool from './tools/definitions/addProject.js';
import * as removeItemTool from './tools/definitions/removeItem.js';
import * as editItemTool from './tools/definitions/editItem.js';
import * as addAttachmentTool from './tools/definitions/addAttachment.js';
import * as batchAddItemsTool from './tools/definitions/batchAddItems.js';
import * as batchRemoveItemsTool from './tools/definitions/batchRemoveItems.js';
import * as queryOmniFocusTool from './tools/definitions/queryOmnifocus.js';
import * as listPerspectivesTool from './tools/definitions/listPerspectives.js';
import * as getPerspectiveViewTool from './tools/definitions/getPerspectiveView.js';
import * as listTagsTool from './tools/definitions/listTags.js';
import * as createTagTool from './tools/definitions/createTag.js';

/**
 * Server construction, factored out of `server.ts` (issue #80).
 *
 * The stdio entrypoint needs exactly one server for the life of the process, but
 * the daemon needs a fresh one **per client connection**: an MCP session is
 * stateful (initialize handshake, negotiated capabilities, per-client log level),
 * so two clients cannot share one `McpServer`. What they *do* share — and the
 * reason the daemon is worth having — is the module-level osascript semaphore in
 * `scriptExecution.ts`. That bound is per-process, so N stdio servers allow N×4
 * concurrent osascript children against the single-threaded OmniFocus.app; one
 * daemon hosting N sessions holds it to 4 globally.
 */

// Single-source the version from package.json — the hardcoded string here
// drifted out of sync with the published version more than once. Re-exported
// from version.ts, which the daemon socket path also depends on (#99).
export { SERVER_VERSION } from "./version.js";
import { SERVER_VERSION } from "./version.js";

const INSTRUCTIONS = `OmniFocus MCP server for macOS task management.

TOOL GUIDANCE:
- Prefer query_omnifocus over dump_database for targeted lookups (85-95% context savings)
- Use the "fields" parameter to request only needed fields
- Use "summary: true" for quick counts without full data
- For batch operations, prefer batch_add_items/batch_remove_items over repeated single calls

RESOURCES:
- omnifocus://inbox — current inbox items
- omnifocus://today — today's agenda (due, planned, overdue)
- omnifocus://flagged — all flagged items
- omnifocus://stats — quick database statistics
- omnifocus://project/{name} — tasks in a specific project
- omnifocus://perspective/{name} — items in a named perspective

QUERY FILTER TIPS:
- Tags filter is case-sensitive and exact match
- projectName filter is case-insensitive partial match
- Status values for tasks: Next, Available, Blocked, DueSoon, Overdue
- Status values for projects: Active, OnHold, Done, Dropped
- Use reviewDue: true filter on projects to find projects needing review
- Use edit_item with markReviewed: true to mark a project as reviewed
- Combine filters with AND logic; within arrays, OR logic applies`;

export interface BuiltServer {
  server: McpServer;
  logger: Logger;
}

/**
 * Build a fully-registered OmniFocus MCP server (tools + resources + logging).
 *
 * Caller owns the transport. Note the logger side-effect below.
 */
export function createOmniFocusServer(): BuiltServer {
  const server = new McpServer(
    { name: "OmniFocus MCP", version: SERVER_VERSION },
    { instructions: INSTRUCTIONS }
  );

  const logger = new Logger(server.server);

  // `setScriptLogger` is process-global, so with multiple concurrent daemon
  // sessions the last connection wins and script-level logs are routed to that
  // client. Acceptable: these are debug/error traces, not protocol data, and the
  // alternative (threading a logger through every script call) is a large change
  // for little gain. Per-session tool output is unaffected — it flows back
  // through each session's own transport.
  setScriptLogger(logger);

  server.server.registerCapabilities({ logging: {} });

  server.server.setRequestHandler(SetLevelRequestSchema, async (request) => {
    logger.setLevel(request.params.level);
    logger.info("server", `Log level set to ${request.params.level}`);
    return {};
  });

  registerResources(server, logger);

  server.tool(
    "dump_database",
    "Gets the current state of your OmniFocus database",
    dumpDatabaseTool.schema.shape,
    withUpgradeNudge(dumpDatabaseTool.handler)
  );

  server.tool(
    "add_omnifocus_task",
    "Create a NEW task. If a matching task already exists (e.g. in the Inbox), do NOT create a duplicate — MOVE it with edit_item + newProjectName. When unsure, check with query_omnifocus first.",
    addOmniFocusTaskTool.schema.shape,
    withUpgradeNudge(addOmniFocusTaskTool.handler)
  );

  server.tool(
    "add_project",
    "Add a new project to OmniFocus",
    addProjectTool.schema.shape,
    withUpgradeNudge(addProjectTool.handler)
  );

  server.tool(
    "remove_item",
    "Remove a task or project from OmniFocus",
    removeItemTool.schema.shape,
    withUpgradeNudge(removeItemTool.handler)
  );

  server.tool(
    "edit_item",
    "Edit an existing task or project. Also how you MOVE a task: set newProjectName (or \"\" / \"inbox\"). Prefer moving an existing task over re-creating it — never make duplicates.",
    editItemTool.schema.shape,
    withUpgradeNudge(editItemTool.handler)
  );

  // Off unless the user names folders files may come from: an attachment syncs
  // to every device, and `filePath` is chosen by the agent.
  if (resolveAttachmentDirs().length > 0) {
    server.tool(
      "add_attachment",
      "Attach a file from this Mac to a task or project",
      addAttachmentTool.schema.shape,
      withUpgradeNudge(addAttachmentTool.handler)
    );
  }

  server.tool(
    "batch_add_items",
    "Add multiple tasks or projects to OmniFocus in a single operation",
    batchAddItemsTool.schema.shape,
    withUpgradeNudge(batchAddItemsTool.handler)
  );

  server.tool(
    "batch_remove_items",
    "Remove multiple tasks or projects from OmniFocus in a single operation",
    batchRemoveItemsTool.schema.shape,
    withUpgradeNudge(batchRemoveItemsTool.handler)
  );

  server.tool(
    "query_omnifocus",
    "Query tasks, projects, or folders with filters (project, folder, tags, status, dates). Much faster and lighter than dump_database for targeted lookups.",
    queryOmniFocusTool.schema.shape,
    withUpgradeNudge(queryOmniFocusTool.handler)
  );

  server.tool(
    "list_perspectives",
    "List built-in and custom perspectives (custom is a Pro feature)",
    listPerspectivesTool.schema.shape,
    withUpgradeNudge(listPerspectivesTool.handler)
  );

  server.tool(
    "get_perspective_view",
    "Get the items visible in a named OmniFocus perspective",
    getPerspectiveViewTool.schema.shape,
    withUpgradeNudge(getPerspectiveViewTool.handler)
  );

  server.tool(
    "list_tags",
    "List all tags with their hierarchy",
    listTagsTool.schema.shape,
    withUpgradeNudge(listTagsTool.handler)
  );

  server.tool(
    "create_tag",
    "Create a new tag in OmniFocus, optionally nested under an existing parent tag",
    createTagTool.schema.shape,
    withUpgradeNudge(createTagTool.handler)
  );

  rejectUnknownArguments(server);

  return { server, logger };
}

/**
 * Make every registered tool refuse unrecognized argument keys.
 *
 * `server.tool()` wraps each shape in a plain `z.object`, which silently strips
 * unknown keys before the handler runs. That is how `edit_item` called with
 * `note` instead of `newNote` reported "updated successfully" for a write that
 * never happened: the typo was dropped and the handler saw nothing to change.
 * A wrong field name should fail loudly, with the key named in the error, on
 * every tool — not only on the one that happened to bite.
 *
 * The SDK offers no public way to pass a strict object to `tool()`, so this
 * reaches into `_registeredTools` and swaps each `inputSchema` for its
 * `.strict()` form. `buildServer.test.ts` drives a real client through the
 * result; an SDK bump that renames the field turns the test red rather than
 * quietly restoring the silent-strip behavior.
 */
export function rejectUnknownArguments(server: McpServer): void {
  const registered = (server as unknown as { _registeredTools?: Record<string, { inputSchema?: unknown }> })._registeredTools;
  if (!registered) return;
  for (const tool of Object.values(registered)) {
    if (tool.inputSchema instanceof z.ZodObject) {
      tool.inputSchema = deepStrict(tool.inputSchema);
    }
  }
}

/**
 * `.strict()` does not recurse. A typo inside a nested object — `filters:
 * {inInbox: true}` where the filter is named `inbox` — was still stripped
 * after the top-level patch, and the query ran unfiltered and reported the
 * whole database as the answer. Rebuild the schema so every object at any
 * depth (through optional/nullable/default wrappers, arrays, and unions) is
 * strict.
 */
export function deepStrict<T extends z.ZodTypeAny>(schema: T): T {
  // Each branch rebuilds from the existing `_def` so descriptions, defaults and
  // constraints (array min/max, etc.) ride along unchanged; only the shape or
  // inner type is replaced.
  if (schema instanceof z.ZodObject) {
    const shape: Record<string, z.ZodTypeAny> = {};
    for (const [key, value] of Object.entries(schema.shape as Record<string, z.ZodTypeAny>)) {
      shape[key] = deepStrict(value);
    }
    return new z.ZodObject({ ...schema._def, shape: () => shape, unknownKeys: 'strict' }) as unknown as T;
  }
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable || schema instanceof z.ZodDefault) {
    const Ctor = schema.constructor as new (def: any) => T;
    return new Ctor({ ...schema._def, innerType: deepStrict(schema._def.innerType) });
  }
  if (schema instanceof z.ZodArray) {
    return new z.ZodArray({ ...schema._def, type: deepStrict(schema._def.type) }) as unknown as T;
  }
  if (schema instanceof z.ZodUnion) {
    const options = (schema._def.options as z.ZodTypeAny[]).map(deepStrict);
    return new z.ZodUnion({ ...schema._def, options }) as unknown as T;
  }
  return schema;
}
