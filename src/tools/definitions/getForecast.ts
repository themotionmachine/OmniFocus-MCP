import { z } from 'zod';
import { getForecast, ForecastItem, GetForecastResult } from '../primitives/getForecast.js';
import { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';
import { localDatePart } from '../../utils/dateSerialization.js';

export const schema = z.object({
  days: z.number().int().min(1).max(90).optional().describe("Days to cover, counting today. Default: 7"),
  includeDeferred: z.boolean().optional().describe("Include tasks becoming available. Default: true"),
  includePlanned: z.boolean().optional().describe("Include planned tasks. Default: true")
});

export async function handler(args: z.infer<typeof schema>, extra: RequestHandlerExtra) {
  const result = await getForecast(args);

  if (result.success) {
    return {
      content: [{
        type: "text" as const,
        text: renderForecast(result)
      }]
    };
  }
  return {
    content: [{
      type: "text" as const,
      text: `Failed to get forecast: ${result.error}`
    }],
    isError: true
  };
}

export function renderForecast(result: GetForecastResult): string {
  const overdue = result.overdue ?? [];
  const days = result.days ?? [];
  let output = `## Forecast: ${result.from} to ${result.to}\n`;

  if (overdue.length === 0 && days.length === 0) {
    return output + '\nNothing overdue or scheduled in this range.';
  }

  if (overdue.length > 0) {
    output += `\n### Overdue (${overdue.length})\n`;
    for (const item of overdue) {
      output += formatItem(item, `, due ${localDatePart(item.dueDate!)}`);
    }
  }

  for (const day of days) {
    output += `\n### ${day.date}\n`;
    const sections: Array<[string, ForecastItem[]]> = [
      ['Due', day.due],
      ['Planned', day.planned],
      ['Becomes available', day.deferred],
    ];
    for (const [title, items] of sections) {
      if (items.length === 0) continue;
      output += `${title}:\n`;
      for (const item of items) output += formatItem(item);
    }
  }

  return output;
}

function formatItem(item: ForecastItem, detail = ''): string {
  const flag = item.flagged ? '🚩 ' : '';
  const context = item.isProject ? ' (project)' : item.projectName ? ` [${item.projectName}]` : '';
  return `- ${flag}${item.name}${context}${detail} (id: ${item.id})\n`;
}
