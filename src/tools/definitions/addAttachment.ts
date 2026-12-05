import { z } from 'zod';
import { addAttachment } from '../primitives/addAttachment.js';
import { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';

export const schema = z.object({
  id: z.string().describe("Task or project id"),
  itemType: z.enum(['task', 'project']).describe("What kind of item"),
  filePath: z.string().describe("Absolute path of a file on this Mac (50 MB max)")
});

/** Human-readable size for the success line. */
function formatSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} bytes`;
  if (bytes < 1e6) return `${(bytes / 1e3).toFixed(0)} KB`;
  return `${(bytes / 1e6).toFixed(1)} MB`;
}

export async function handler(args: z.infer<typeof schema>, extra: RequestHandlerExtra) {
  try {
    const result = await addAttachment({
      id: args.id,
      itemType: args.itemType,
      filePath: args.filePath
    });

    if (result.success) {
      const count = result.count === 1 ? '1 attachment' : `${result.count} attachments`;
      return {
        content: [{
          type: "text" as const,
          text: `Attached "${result.name}" (${formatSize(result.size ?? 0)}) to ${args.itemType} ${args.id}; it now has ${count}.`
        }]
      };
    } else {
      return {
        content: [{
          type: "text" as const,
          text: `Failed to attach file: ${result.error}`
        }],
        isError: true
      };
    }
  } catch (err: unknown) {
    const error = err as Error;
    console.error(`Error attaching file: ${error.message}`);
    return {
      content: [{
        type: "text" as const,
        text: `Error attaching file: ${error.message}`
      }],
      isError: true
    };
  }
}
