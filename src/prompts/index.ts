import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerDailyReview } from './dailyReview.js';
import { registerWeeklyPlanning } from './weeklyPlanning.js';
import { registerProjectBreakdown } from './projectBreakdown.js';
import { registerFocusSession } from './focusSession.js';
import { registerCodeTodoSync } from './codeTodoSync.js';

export function registerPrompts(server: McpServer): void {
  registerDailyReview(server);
  registerWeeklyPlanning(server);
  registerProjectBreakdown(server);
  registerFocusSession(server);
  registerCodeTodoSync(server);
  acceptMissingArguments(server);
}

/**
 * Let a prompt whose arguments are all optional be fetched with none.
 *
 * `arguments` is optional in `prompts/get`, but the SDK validates the missing
 * value against the argument object and rejects it ("expected object, received
 * undefined"). There is no public hook, so this wraps each registered schema's
 * parser. `prompts.test.ts` drives a real client through it, so an SDK change
 * that breaks the patch turns the test red.
 */
function acceptMissingArguments(server: McpServer): void {
  const registered = (server as unknown as {
    _registeredPrompts?: Record<string, { argsSchema?: { safeParseAsync: (value: unknown) => unknown } }>;
  })._registeredPrompts;
  for (const prompt of Object.values(registered ?? {})) {
    const schema = prompt.argsSchema;
    if (!schema) continue;
    const parse = schema.safeParseAsync.bind(schema);
    schema.safeParseAsync = (value: unknown) => parse(value ?? {});
  }
}
