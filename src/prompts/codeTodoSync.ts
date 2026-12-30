import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { userMessage, toolCall } from './shared.js';

export function registerCodeTodoSync(server: McpServer): void {
  server.prompt(
    'code_todo_sync',
    'Turn TODO and FIXME comments in a codebase into OmniFocus tasks',
    {
      projectName: z.string().optional().describe("OmniFocus project for the tasks (default: 'Code TODOs')"),
      directory: z.string().optional().describe('Directory to scan (default: current directory)'),
      tagName: z.string().optional().describe("Tag for created tasks (default: 'Code')")
    },
    async (args) => {
      const project = args.projectName || 'Code TODOs';
      const tag = args.tagName || 'Code';
      const directory = args.directory ? JSON.stringify(args.directory) : 'the current working directory';

      return userMessage(`Sync code TODO comments into OmniFocus.

1. Scan ${directory} for TODO, FIXME, HACK, XXX, BUG, and OPTIMIZE comments, recording text, file path, and line number. If you cannot read files, ask me to paste them.
2. Find tasks already tracking them, including finished ones, so nothing is duplicated: ${toolCall('query_omnifocus', { entity: 'tasks', filters: { projectName: project }, includeCompleted: true, fields: ['id', 'name', 'note', 'taskStatus'] })}
3. Show me the new findings grouped by file, with a suggested priority (FIXME and BUG high, TODO medium, HACK and OPTIMIZE low).
4. After I approve: if no project named ${JSON.stringify(project)} exists, create it. Add the tasks with batch_add_items, tagged ${JSON.stringify(tag)}, with file path and line in each note, flagging only high priority ones.`);
    }
  );
}
