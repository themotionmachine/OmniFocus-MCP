import { executeOmniFocusScript } from '../../utils/scriptExecution.js';

export interface DeleteTagParams {
  id?: string;                // ID of the tag to delete (takes precedence over name)
  name?: string;              // Name of the tag to delete
  includeChildren?: boolean;  // Required when the tag has child tags
  reassignToTagID?: string;   // Add this tag to affected items first; takes precedence over reassignToTagName
  reassignToTagName?: string;
}

export interface DeleteTagResult {
  success: boolean;
  tagId?: string;
  name?: string;
  deletedTagCount?: number;
  taggedItemCount?: number;
  reassignedTo?: string | null;
  error?: string;
}

/**
 * Delete a tag from OmniFocus
 */
export async function deleteTag(params: DeleteTagParams): Promise<DeleteTagResult> {
  if (!params.id && !params.name) {
    return { success: false, error: 'Either id or name must be provided' };
  }
  // An empty replacement means the caller tried to name one. Don't fall through
  // to deleting without reassigning.
  if (params.reassignToTagID === '' || params.reassignToTagName === '') {
    return { success: false, error: 'reassignToTagID / reassignToTagName cannot be empty' };
  }

  try {
    const result = await executeOmniFocusScript('@deleteTag.js', [JSON.stringify(params)], {
      retryOnTimeout: false,
    });
    if (typeof result?.success !== 'boolean') {
      return { success: false, error: result?.error || `Unexpected script output: ${JSON.stringify(result)}` };
    }
    return result;
  } catch (error: any) {
    console.error('Error in deleteTag:', error);
    return { success: false, error: error?.message || 'Unknown error in deleteTag' };
  }
}
