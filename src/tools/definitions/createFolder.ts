import { z } from 'zod';
import { createFolder } from '../primitives/createFolder.js';
import { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';

export const schema = z.object({
  name: z.string().describe("Folder name"),
  parentFolderName: z.string().optional().describe("Parent folder name or path ('Work/Clients'); top level if omitted"),
  parentFolderID: z.string().optional().describe("Parent folder id (wins over parentFolderName)"),
  ifExists: z.enum(['reuse', 'error']).optional().describe("Same-named active sibling: 'reuse' (default) or 'error'")
});

export async function handler(args: z.infer<typeof schema>, extra: RequestHandlerExtra) {
  try {
    const result = await createFolder({
      name: args.name,
      parentFolderName: args.parentFolderName,
      parentFolderID: args.parentFolderID,
      ifExists: args.ifExists
    });

    if (result.success) {
      const parent = args.parentFolderID ?? args.parentFolderName;
      const location = parent ? ` under "${parent}"` : ' at the top level';
      const text = result.existed
        ? `Folder "${args.name}" already exists${location}; reused it (id: ${result.folderId})`
        : `Created folder "${args.name}"${location} (id: ${result.folderId})`;
      return {
        content: [{
          type: "text" as const,
          text
        }]
      };
    } else {
      return {
        content: [{
          type: "text" as const,
          text: `Failed to create folder: ${result.error}`
        }],
        isError: true
      };
    }
  } catch (err: unknown) {
    const error = err as Error;
    console.error(`Error creating folder: ${error.message}`);
    return {
      content: [{
        type: "text" as const,
        text: `Error creating folder: ${error.message}`
      }],
      isError: true
    };
  }
}
