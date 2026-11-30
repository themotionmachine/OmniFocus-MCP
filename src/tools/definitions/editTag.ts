import { z } from 'zod';
import { editTag } from '../primitives/editTag.js';
import { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';

export const schema = z.object({
  id: z.string().optional().describe("Tag id; takes precedence over name"),
  name: z.string().optional().describe("Current tag name; must match exactly one tag"),
  newName: z.string().optional().describe("New tag name"),
  newParentTagID: z.string().optional().describe("Move under this tag; \"\" = top level"),
  newParentTagName: z.string().optional().describe("Same, by name"),
  allowsNextAction: z.boolean().optional().describe("false = tasks with this tag are never next actions")
});

export async function handler(args: z.infer<typeof schema>, extra: RequestHandlerExtra) {
  const result = await editTag(args);

  if (result.success) {
    return {
      content: [{
        type: "text" as const,
        text: `Updated tag "${result.name}" (id: ${result.tagId}): ${(result.changes ?? []).join(', ')}`
      }]
    };
  }
  return {
    content: [{
      type: "text" as const,
      text: `Failed to edit tag: ${result.error}`
    }],
    isError: true
  };
}
