import { z } from 'zod';
import { deleteTag } from '../primitives/deleteTag.js';
import { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';

export const schema = z.object({
  id: z.string().optional().describe("Tag id; takes precedence over name"),
  name: z.string().optional().describe("Tag name; must match exactly one tag"),
  includeChildren: z.boolean().optional().describe("Required to delete a tag that has child tags"),
  reassignToTagID: z.string().optional().describe("Existing tag to add to affected items first"),
  reassignToTagName: z.string().optional().describe("Same, by name")
});

export async function handler(args: z.infer<typeof schema>, extra: RequestHandlerExtra) {
  const result = await deleteTag(args);

  if (result.success) {
    const children = (result.deletedTagCount ?? 1) - 1;
    const nested = children > 0 ? ` and ${children} child tag(s)` : '';
    const items = result.reassignedTo
      ? `${result.taggedItemCount} item(s) tagged "${result.reassignedTo}"`
      : `${result.taggedItemCount} item(s) lost the tag`;
    return {
      content: [{
        type: "text" as const,
        text: `Deleted tag "${result.name}" (id: ${result.tagId})${nested}; ${items}`
      }]
    };
  }
  return {
    content: [{
      type: "text" as const,
      text: `Failed to delete tag: ${result.error}`
    }],
    isError: true
  };
}
