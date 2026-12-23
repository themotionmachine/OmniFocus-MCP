import { executeOmniFocusScript } from '../../utils/scriptExecution.js';

export interface EditTagParams {
  id?: string;               // ID of the tag to edit (takes precedence over name)
  name?: string;             // Current name of the tag
  newName?: string;
  newParentTagID?: string;   // "" moves to top level; takes precedence over newParentTagName
  newParentTagName?: string; // "" moves to top level
  allowsNextAction?: boolean;
}

export interface EditTagResult {
  success: boolean;
  tagId?: string;
  name?: string;
  changes?: string[];
  error?: string;
}

/** Return why a call can't be run, or null when it is well formed. */
export function validateEditTagParams(params: EditTagParams): string | null {
  if (!params.id && !params.name) {
    return 'Either id or name must be provided';
  }
  if (
    params.newName === undefined &&
    params.newParentTagID === undefined &&
    params.newParentTagName === undefined &&
    params.allowsNextAction === undefined
  ) {
    return 'Nothing to change: provide newName, newParentTagID, newParentTagName, or allowsNextAction';
  }
  if (params.newName !== undefined && params.newName.trim() === '') {
    return 'newName cannot be empty';
  }
  return null;
}

/**
 * Edit a tag in OmniFocus
 */
export async function editTag(params: EditTagParams): Promise<EditTagResult> {
  const invalid = validateEditTagParams(params);
  if (invalid) {
    return { success: false, error: invalid };
  }

  try {
    const result = await executeOmniFocusScript('@editTag.js', [JSON.stringify(params)], {
      retryOnTimeout: false,
    });
    if (typeof result?.success !== 'boolean') {
      return { success: false, error: result?.error || `Unexpected script output: ${JSON.stringify(result)}` };
    }
    return result;
  } catch (error: any) {
    console.error('Error in editTag:', error);
    return { success: false, error: error?.message || 'Unknown error in editTag' };
  }
}
