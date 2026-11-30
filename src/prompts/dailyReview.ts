import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { userMessage, toolCall } from './shared.js';

export function registerDailyReview(server: McpServer): void {
  server.prompt(
    'daily_review',
    'Review what is overdue, due, planned, and waiting today, then pick a focus',
    {
      focusProject: z.string().optional().describe('Project to pay special attention to'),
      includeCompleted: z.string().optional().describe("'true' to include recently completed tasks for context")
    },
    async (args) => {
      const fields = ['id', 'name', 'taskStatus', 'dueDate', 'plannedDate', 'projectName', 'flagged', 'estimatedMinutes'];
      const extras: string[] = [];
      if (args.focusProject) {
        extras.push(`Pay special attention to this project: ${toolCall('query_omnifocus', { entity: 'tasks', filters: { projectName: args.focusProject }, fields })}`);
      }
      if (args.includeCompleted === 'true') {
        extras.push(`Show what I completed recently: ${toolCall('query_omnifocus', { entity: 'tasks', filters: { completedWithin: 1 }, includeCompleted: true, fields: ['name', 'completionDate', 'projectName'] })}`);
      }

      return userMessage(`Help me do my daily OmniFocus review.

Gather:
1. Overdue and due today: ${toolCall('query_omnifocus', { entity: 'tasks', filters: { dueWithin: 'today' }, fields, sortBy: 'dueDate' })}
2. Planned for today or earlier: ${toolCall('query_omnifocus', { entity: 'tasks', filters: { plannedWithin: 'today' }, fields })}
3. Flagged: ${toolCall('query_omnifocus', { entity: 'tasks', filters: { flagged: true }, fields })}
4. Inbox: ${toolCall('query_omnifocus', { entity: 'tasks', filters: { inbox: true }, fields: ['id', 'name', 'creationDate'] })}
5. Projects due for review: ${toolCall('query_omnifocus', { entity: 'projects', filters: { reviewDue: true }, fields: ['id', 'name', 'nextReviewDate'] })}
${extras.join('\n')}

Then give me:
- A short prioritized list of what to focus on today, listing each task once even if several queries returned it
- Anything that looks unrealistic for one day, and what could move
- Projects that look stalled

Do not change anything in OmniFocus unless I ask.`);
    }
  );
}
