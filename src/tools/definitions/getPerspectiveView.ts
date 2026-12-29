import { z } from 'zod';
import { getPerspectiveView, ForecastOrderInfo } from '../primitives/getPerspectiveView.js';
import { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';
import { localDatePart } from '../../utils/dateSerialization.js';

/** "2026-11-11T08:00:00-06:00" → "11/11", without a UTC round-trip. */
function shortDate(iso: string): string {
  const [, m, d] = localDatePart(iso).split('-');
  return `${Number(m)}/${Number(d)}`;
}

/** Say how a Forecast list was ordered, so a time-sorted fallback isn't mistaken for the user's order. */
export function forecastOrderLine(info: ForecastOrderInfo): string {
  let line: string;
  if (info.orderSource === 'custom') {
    const rest = info.totalCount - info.customOrderedCount;
    line = 'Today, in your Forecast order' + (rest > 0 ? ` (${rest} not yet ordered, by time at the end)` : '') + '.';
  } else {
    line = 'Today, sorted by time (no custom Forecast order for today).';
  }
  if (info.overdueNotShownCount > 0) {
    line += ` ${info.overdueNotShownCount} overdue, not shown.`;
  }
  if (info.settingErrors && Object.keys(info.settingErrors).length > 0) {
    line += ` ⚠️ Could not read settings: ${Object.keys(info.settingErrors).join(', ')}; defaults used.`;
  }
  return line;
}

export const schema = z.object({
  perspectiveName: z.string().describe("Perspective name, built-in ('Inbox', 'Flagged', …) or custom"),

  limit: z.number().optional().describe("Max items to return (default: 100)"),

  includeMetadata: z.boolean().optional().describe("Include project names, tags, dates (default: true)"),

  fields: z.array(z.string()).optional().describe("Only return the listed fields: id, name, note, flagged, dueDate, deferDate, plannedDate, completionDate, taskStatus, projectName, tagNames, estimatedMinutes")
});

export async function handler(args: z.infer<typeof schema>, extra: RequestHandlerExtra) {
  try {
    const result = await getPerspectiveView({
      perspectiveName: args.perspectiveName,
      limit: args.limit ?? 100,
      includeMetadata: args.includeMetadata ?? true,
      fields: args.fields
    });
    
    if (result.success) {
      const items = result.items || [];
      
      // Format the output
      let output = `## ${args.perspectiveName} Perspective (${items.length} items)\n\n`;
      if (result.forecast) {
        output += forecastOrderLine(result.forecast) + '\n\n';
      }
      
      if (items.length === 0) {
        output += "No items visible in this perspective.";
      } else {
        // Format each item
        items.forEach(item => {
          const parts = [];
          
          // Core display
          const flag = item.flagged ? '🚩 ' : '';
          const checkbox = item.completed ? '☑' : '☐';
          parts.push(`${checkbox} ${flag}${item.name || 'Unnamed'}`);
          
          // Project context
          if (item.projectName) {
            parts.push(`(${item.projectName})`);
          }
          
          // Due date
          if (item.dueDate) {
            const date = new Date(item.dueDate);
            const dateStr = `${date.getMonth() + 1}/${date.getDate()}`;
            parts.push(`[due: ${dateStr}]`);
          }
          
          // Planned date
          if (item.plannedDate) {
            parts.push(`[planned: ${shortDate(item.plannedDate)}]`);
          }

          // Defer date
          if (item.deferDate) {
            const date = new Date(item.deferDate);
            const dateStr = `${date.getMonth() + 1}/${date.getDate()}`;
            parts.push(`[defer: ${dateStr}]`);
          }
          
          // Time estimate
          if (item.estimatedMinutes) {
            const hours = item.estimatedMinutes >= 60 
              ? `${Math.floor(item.estimatedMinutes / 60)}h${item.estimatedMinutes % 60 > 0 ? (item.estimatedMinutes % 60) + 'm' : ''}`
              : `${item.estimatedMinutes}m`;
            parts.push(`(${hours})`);
          }
          
          // Tags
          if (item.tagNames && item.tagNames.length > 0) {
            parts.push(`<${item.tagNames.join(',')}>`);
          }
          
          // Status
          if (item.taskStatus && item.taskStatus !== 'Available') {
            parts.push(`#${item.taskStatus.toLowerCase()}`);
          }
          
          // ID for reference
          if (item.id) {
            parts.push(`[${item.id}]`);
          }
          
          output += `• ${parts.join(' ')}\n`;
          
          // Add note preview if present and not too long
          if (item.note && item.note.trim()) {
            const notePreview = item.note.trim().split('\n')[0].substring(0, 80);
            const ellipsis = item.note.length > 80 || item.note.includes('\n') ? '...' : '';
            output += `  └─ ${notePreview}${ellipsis}\n`;
          }
        });
      }
      
      if (items.length === args.limit) {
        output += `\n⚠️ Results limited to ${args.limit} items. More may be available in this perspective.`;
      }
      
      return {
        content: [{
          type: "text" as const,
          text: output
        }]
      };
    } else {
      return {
        content: [{
          type: "text" as const,
          text: `Failed to get perspective view: ${result.error}`
        }],
        isError: true
      };
    }
  } catch (err: unknown) {
    const error = err as Error;
    console.error(`Error getting perspective view: ${error.message}`);
    return {
      content: [{
        type: "text" as const,
        text: `Error getting perspective view: ${error.message}`
      }],
      isError: true
    };
  }
}