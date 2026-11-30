import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { userMessage, toolCall, positiveInt } from './shared.js';

export function registerWeeklyPlanning(server: McpServer): void {
  server.prompt(
    'weekly_planning',
    'Plan the coming days from deadlines, planned work, and projects due for review',
    {
      daysAhead: z.string().optional().describe('Days to plan ahead (default: 7)')
    },
    async (args) => {
      const days = positiveInt(args.daysAhead, 7);
      const fields = ['id', 'name', 'dueDate', 'plannedDate', 'deferDate', 'projectName', 'flagged', 'estimatedMinutes'];

      return userMessage(`Help me plan the next ${days} days using OmniFocus.

Gather:
1. Due in this window, including overdue: ${toolCall('query_omnifocus', { entity: 'tasks', filters: { dueWithin: days }, fields, sortBy: 'dueDate' })}
2. Planned in this window or earlier: ${toolCall('query_omnifocus', { entity: 'tasks', filters: { plannedWithin: days }, fields, sortBy: 'plannedDate' })}
3. Deferred tasks that are or become available: ${toolCall('query_omnifocus', { entity: 'tasks', filters: { deferredUntil: days }, fields })}
4. Flagged: ${toolCall('query_omnifocus', { entity: 'tasks', filters: { flagged: true }, fields })}
5. Projects due for review: ${toolCall('query_omnifocus', { entity: 'projects', filters: { reviewDue: true }, fields: ['id', 'name', 'nextReviewDate', 'reviewInterval'] })}

Then give me:
- A day-by-day focus plan
- Overloaded days and how to rebalance them
- Flagged tasks with neither a due date nor a planned date
- Three to five most important outcomes for the period
- What could be deferred

Propose changes first. After I approve them, apply them with edit_item (newPlannedDate, newDueDate, newDeferDate; markReviewed: true for projects I have reviewed). Use planned dates for when I intend to do something, and due dates only for real deadlines.`);
    }
  );
}
