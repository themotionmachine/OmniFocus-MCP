import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { userMessage, toolCall, positiveInt } from './shared.js';

export function registerFocusSession(server: McpServer): void {
  server.prompt(
    'focus_session',
    'A guided session that picks one task at a time and keeps you moving',
    {
      mode: z.string().optional().describe("'work' (do tasks), 'organize' (clear the inbox and stale tasks), or 'auto' (default)"),
      availableMinutes: z.string().optional().describe('Minutes available (default: 30)'),
      energy: z.string().optional().describe("'high', 'medium' (default), or 'low'")
    },
    async (args) => {
      const mode = args.mode === 'work' || args.mode === 'organize' ? args.mode : 'auto';
      const minutes = positiveInt(args.availableMinutes, 30);
      const energy = args.energy === 'high' || args.energy === 'low' ? args.energy : 'medium';
      const stepSize = { high: '10-20', medium: '5-15', low: '3-8' }[energy];
      const fields = ['id', 'name', 'dueDate', 'projectName', 'flagged', 'estimatedMinutes'];
      const inbox = toolCall('query_omnifocus', { entity: 'tasks', filters: { inbox: true }, fields: ['id', 'name', 'creationDate'] });

      const auto = `## Pick a mode
Look at the inbox: ${inbox}
With 5 or more items, use organize mode; otherwise work mode. Tell me which and why.
`;

      const work = `## Work mode
Find candidates:
- ${toolCall('query_omnifocus', { entity: 'tasks', filters: { dueWithin: 3 }, fields, sortBy: 'dueDate' })}
- ${toolCall('query_omnifocus', { entity: 'tasks', filters: { flagged: true, status: ['Next', 'Available', 'DueSoon', 'Overdue'] }, fields })}

Then:
1. Offer exactly one task that fits my energy and remaining time, with a one-line reason.
2. If it needs more than 15 minutes, propose steps of ${stepSize} minutes, each a concrete action. If I agree, add them with add_omnifocus_task, setting parentTaskId and estimatedMinutes.
3. Show me only the next step.
4. When I say it is done, mark it with edit_item and newStatus "completed", note the time used and left, and offer the next one. Warn me when about 5 minutes remain.
`;

      const organize = `## Organize mode
Start with the inbox: ${inbox}
Take one item at a time and suggest a project, tags, and dates, or dropping it. Apply my choice with edit_item (newProjectName, addTags, newDueDate, or newStatus "dropped").
When the inbox is clear, look at the oldest available tasks: ${toolCall('query_omnifocus', { entity: 'tasks', filters: { status: ['Available', 'Next'] }, fields: ['id', 'name', 'creationDate', 'projectName'], sortBy: 'creationDate', limit: 20 } )}
For each, ask whether to do it this week, defer it, drop it, or break it down.
`;

      return userMessage(`Run a focus session with me.

Mode: ${mode}
Time available: ${minutes} minutes
Energy: ${energy}

## Ground rules
- One thing at a time. Never show me a long task list.
- Be encouraging and never guilt me about overdue work.
- Change OmniFocus only after I confirm. Prefer dropping a task to removing it.

${mode === 'auto' ? auto : ''}
${mode !== 'organize' ? work : ''}
${mode !== 'work' ? organize : ''}
Start now.`);
    }
  );
}
