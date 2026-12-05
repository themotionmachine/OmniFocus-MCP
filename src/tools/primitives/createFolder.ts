import { writeFileSync, unlinkSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  escapeAppleScriptString,
  escapeForJsonInAppleScript,
  generateFolderLookupScript,
  JSON_ESCAPE_HANDLER,
} from '../../utils/appleScriptHelpers.js';
import { runOsascriptFile } from '../../utils/scriptExecution.js';

export interface CreateFolderParams {
  name: string;
  parentFolderName?: string; // Name or path (e.g. "Work/Clients") of an existing folder to nest the new folder under
  parentFolderID?: string;   // ID of an existing folder to nest the new folder under (takes precedence over parentFolderName)
  ifExists?: 'reuse' | 'error'; // When the parent already holds an active folder of this name. Default 'reuse'
}

export class CreateFolderParamError extends Error {}

/**
 * Generate pure AppleScript for folder creation (#149).
 *
 * Reuses an existing same-named sibling by default, so a retry, or a second
 * client repeating the request, doesn't leave two identically named folders
 * that path lookups (`Work/Clients`) can no longer tell apart. A dropped
 * (hidden) folder doesn't count: reusing it would file new projects somewhere
 * the user no longer sees.
 */
export function generateAppleScript(params: CreateFolderParams): string {
  if (params.name.trim() === '') {
    throw new CreateFolderParamError('Folder name must not be empty.');
  }
  // Folder paths split on "/", so a folder with one in its name could never be
  // found by path afterwards.
  if (params.name.includes('/')) {
    throw new CreateFolderParamError('Folder names cannot contain "/": folder paths use it as the separator.');
  }

  const name = escapeAppleScriptString(params.name);

  let parentLookup = '';
  let siblings = 'folders';
  let creationTarget = `make new folder with properties {name:"${name}"}`;

  if (params.parentFolderID) {
    const parentId = escapeAppleScriptString(params.parentFolderID);
    // escapeForJsonInAppleScript for the JSON payload — an AppleScript-escaped
    // quote would re-materialize raw inside the JSON and corrupt it (#103).
    const errorJson = `{\\\"success\\\":false,\\\"error\\\":\\\"Parent folder not found: ${escapeForJsonInAppleScript(params.parentFolderID)}\\\"}`;
    parentLookup = `
        set parentFolder to missing value
        try
          set parentFolder to first flattened folder whose id is "${parentId}"
        end try
        if parentFolder is missing value then
          return "${errorJson}"
        end if`;
  } else if (params.parentFolderName) {
    const errorJson = `{\\\"success\\\":false,\\\"error\\\":\\\"Parent folder not found: ${escapeForJsonInAppleScript(params.parentFolderName)}\\\"}`;
    parentLookup = `
        ${generateFolderLookupScript(params.parentFolderName, 'parentFolder', errorJson)}`;
  }

  if (parentLookup) {
    siblings = 'folders of parentFolder';
    creationTarget += ' at end of folders of parentFolder';
  }

  const onExisting = params.ifExists === 'error'
    ? `return "{\\\"success\\\":false,\\\"error\\\":\\\"A folder with this name already exists there (id: " & existingId & ")\\\"}"`
    : `return "{\\\"success\\\":true,\\\"folderId\\\":\\"" & existingId & "\\",\\\"existed\\\":true}"`;

  const script = JSON_ESCAPE_HANDLER + `
  try
    tell application "OmniFocus"
      tell front document
        ${parentLookup}
        set existingFolder to missing value
        try
          set existingFolder to first item of (${siblings} whose name is "${name}" and hidden is false)
        end try
        if existingFolder is not missing value then
          set existingId to id of existingFolder as string
          ${onExisting}
        end if
        set newFolder to ${creationTarget}
        set folderId to id of newFolder as string
        -- The name is not echoed: the caller already knows it, and splicing it
        -- into hand-built JSON is how quotes corrupted payloads (#103).
        return "{\\\"success\\\":true,\\\"folderId\\\":\\"" & folderId & "\\",\\\"existed\\\":false}"
      end tell
    end tell
  on error errorMessage
    return "{\\\"success\\\":false,\\\"error\\\":\\"" & my jsonEscape(errorMessage) & "\\"}"
  end try
  `;

  return script;
}

/**
 * Create a folder in OmniFocus, or reuse an existing same-named sibling
 */
export async function createFolder(params: CreateFolderParams): Promise<{
  success: boolean,
  folderId?: string,
  existed?: boolean,
  error?: string
}> {
  let tempFile: string | undefined;

  try {
    const script = generateAppleScript(params);

    tempFile = join(tmpdir(), `create_folder_${crypto.randomUUID()}.applescript`);
    writeFileSync(tempFile, script, { encoding: 'utf8' });

    const { stdout, stderr } = await runOsascriptFile(tempFile);

    try { unlinkSync(tempFile); } catch {}

    if (stderr) {
      console.error("AppleScript stderr:", stderr);
    }

    try {
      const result = JSON.parse(stdout);
      return {
        success: result.success,
        folderId: result.folderId,
        existed: result.existed,
        error: result.error
      };
    } catch (parseError) {
      console.error("Error parsing AppleScript result:", parseError);
      return {
        success: false,
        error: `Failed to parse result: ${stdout}`
      };
    }
  } catch (error: any) {
    if (tempFile) {
      try { unlinkSync(tempFile); } catch {}
    }

    console.error("Error in createFolder:", error);
    return {
      success: false,
      error: error?.message || "Unknown error in createFolder"
    };
  }
}
