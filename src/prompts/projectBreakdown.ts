import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { userMessage, toolCall } from './shared.js';

export function registerProjectBreakdown(server: McpServer): void {
  server.prompt(
    'project_breakdown',
    'Break a goal into an OmniFocus project with actionable tasks',
    {
      goal: z.string().describe('The goal to break down'),
      folderName: z.string().optional().describe('Folder to put the project in'),
      sequential: z.string().optional().describe("'true' for a sequential project"),
      dueDate: z.string().optional().describe('Target completion date (YYYY-MM-DD)')
    },
    async (args) => {
      const settings = [
        args.folderName ? `Folder: ${JSON.stringify(args.folderName)}` : '',
        args.sequential === 'true' ? 'Make it a sequential project.' : '',
        args.dueDate ? `Target completion date: ${args.dueDate}` : '',
      ].filter(Boolean).join('\n');

      return userMessage(`Help me turn this goal into an OmniFocus project: ${JSON.stringify(args.goal)}
${settings}

1. Check my existing tags with ${toolCall('list_tags', {})} and avoid duplicating a project I already have: ${toolCall('query_omnifocus', { entity: 'projects', fields: ['id', 'name', 'folderName', 'status'] })}
2. Propose a project name and concrete next actions in a sensible order, each with an estimate, tags I already use, and defer or due dates only where they matter. Most tasks should take 15 to 60 minutes.
3. Let me revise the proposal. Do not create anything yet.
4. After I approve, create it in one call with batch_add_items: one item of type "project" with a tempId, and each task with parentTempId pointing to it (subtasks point to their parent task's tempId).`);
    }
  );
}
