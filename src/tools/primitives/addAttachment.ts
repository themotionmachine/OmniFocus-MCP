import { readFileSync, realpathSync, statSync, writeFileSync, unlinkSync } from 'fs';
import { basename, isAbsolute, join } from 'path';
import { tmpdir } from 'os';
import { escapeAppleScriptString, JSON_ESCAPE_HANDLER } from '../../utils/appleScriptHelpers.js';
import { runOsascriptFile } from '../../utils/scriptExecution.js';
import { ATTACHMENT_DIRS_ENV, isInsideDirs, resolveAttachmentDirs } from '../../utils/attachmentDirs.js';
import { cleanScriptError } from './editItem.js';

export interface AddAttachmentParams {
  id: string;                    // ID of the task or project to attach to
  itemType: 'task' | 'project';
  filePath: string;              // Absolute path of the file, inside an allowed folder
}

/**
 * Attachments are embedded in the database and sync to every device. A file
 * past this size is far more likely a wrong path than a document someone means
 * to carry around in their task manager. (50 MB attached live in about a second.)
 */
export const MAX_ATTACHMENT_BYTES = 50 * 1000 * 1000;

export class AddAttachmentParamError extends Error {}

/** Base64 of a UTF-8 string, decoded on the OmniJS side with Data.fromBase64. */
function base64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64');
}

/**
 * Check that the path names a regular file inside one of the allowed folders
 * and within the size limit. Reads nothing but the file's metadata.
 *
 * Symlinks and `..` are resolved before the folder check, so a link inside an
 * allowed folder can't reach a file outside it. Callers must read `realPath`,
 * the path that was checked, not the one passed in.
 */
export function checkAttachmentFile(
  filePath: string,
  allowedDirs: string[]
): { name: string; size: number; realPath: string } {
  if (allowedDirs.length === 0) {
    throw new AddAttachmentParamError(`Attachments are off: ${ATTACHMENT_DIRS_ENV} names no folders.`);
  }
  if (!isAbsolute(filePath)) {
    throw new AddAttachmentParamError(`filePath must be an absolute path: ${filePath}`);
  }
  let realPath: string;
  try {
    realPath = realpathSync.native(filePath);
  } catch {
    throw new AddAttachmentParamError(`File not found: ${filePath}`);
  }
  if (!isInsideDirs(realPath, allowedDirs)) {
    throw new AddAttachmentParamError(
      `File is outside the folders allowed by ${ATTACHMENT_DIRS_ENV} (${allowedDirs.join(', ')}): ${filePath}`
    );
  }
  const stats = statSync(realPath);
  if (!stats.isFile()) {
    throw new AddAttachmentParamError(`Not a regular file: ${filePath}`);
  }
  if (stats.size > MAX_ATTACHMENT_BYTES) {
    const mb = (stats.size / 1e6).toFixed(1);
    throw new AddAttachmentParamError(`File is ${mb} MB; attachments are limited to ${MAX_ATTACHMENT_BYTES / 1e6} MB.`);
  }
  return { name: basename(filePath), size: stats.size, realPath };
}

export interface AttachmentScriptParams {
  id: string;
  itemType: 'task' | 'project';
  name: string;      // File name the attachment is stored under
  size: number;      // Byte count, checked on read-back
  dataFile: string;  // Temp file holding the contents as base64
}

/**
 * AppleScript that attaches a file through Omni Automation's addAttachment,
 * which AppleScript has no verb for, and reads it back.
 *
 * Every caller-supplied string (id and file name) reaches OmniJS as base64 and
 * is decoded there, so no quote or backslash in them can end the JS string
 * literal and run as code — the injection class fixed in get_perspective_view.
 * The contents are read from a temp file by AppleScript rather than compiled
 * into the script as a literal.
 */
export function generateAppleScript(params: AttachmentScriptParams): string {
  // The id the other tools hand out for a project is its root task's id (#77),
  // which Project.byIdentifier doesn't know; try that first, as
  // reviewIntervalScript does, then the project's own id.
  const resolve = params.itemType === 'project'
    ? `var r=Task.byIdentifier(id);var p=(r&&r.project)||Project.byIdentifier(id);` +
      `if(!p)throw new Error('Project not found: '+id);var t=p.task;`
    : `var t=Task.byIdentifier(id);if(!t)throw new Error('Task not found: '+id);` +
      `if(t.project)throw new Error('That id is a project; pass itemType: project');`;

  // Single-quoted JS only: it is spliced into a double-quoted AppleScript string.
  const js =
    `(function(){var id=Data.fromBase64('${base64(params.id)}').toString();${resolve}` +
    `var name=Data.fromBase64('${base64(params.name)}').toString();var before=t.attachments.length;` +
    `t.addAttachment(FileWrapper.withContents(name,Data.fromBase64('" & _b64 & "')));` +
    `var a=t.attachments;var last=a[a.length-1];` +
    `if(a.length!==before+1||!last.contents||last.contents.length!==${params.size})` +
    `throw new Error('attachment did not read back as written');` +
    `return JSON.stringify({success:true,name:last.preferredFilename,count:a.length});})()`;

  // `read` of an empty file is an end-of-file error, not an empty string.
  const readData = params.size === 0
    ? 'set _b64 to ""'
    : `set _b64 to read (POSIX file "${escapeAppleScriptString(params.dataFile)}")`;

  return JSON_ESCAPE_HANDLER + `
  try
    ${readData}
    tell application "OmniFocus" to set _attachResult to (evaluate javascript "${js}")
    return _attachResult
  on error errorMessage
    return "{\\\"success\\\":false,\\\"error\\\":\\"" & my jsonEscape(errorMessage) & "\\"}"
  end try
  `;
}

/**
 * Attach a local file to a task or project in OmniFocus
 */
export async function addAttachment(params: AddAttachmentParams): Promise<{
  success: boolean,
  name?: string,
  size?: number,
  count?: number,
  error?: string
}> {
  const dataFile = join(tmpdir(), `add_attachment_${crypto.randomUUID()}.b64`);
  const scriptFile = join(tmpdir(), `add_attachment_${crypto.randomUUID()}.applescript`);

  try {
    const { name, size, realPath } = checkAttachmentFile(params.filePath, resolveAttachmentDirs());
    writeFileSync(dataFile, readFileSync(realPath).toString('base64'));
    writeFileSync(scriptFile, generateAppleScript({ ...params, name, size, dataFile }), { encoding: 'utf8' });

    const { stdout, stderr } = await runOsascriptFile(scriptFile);

    if (stderr) {
      console.error("AppleScript stderr:", stderr);
    }

    try {
      const result = JSON.parse(stdout);
      return {
        success: result.success,
        name: result.name,
        size: result.success ? size : undefined,
        count: result.count,
        error: typeof result.error === 'string' ? cleanScriptError(result.error) : result.error
      };
    } catch (parseError) {
      console.error("Error parsing AppleScript result:", parseError);
      return {
        success: false,
        error: `Failed to parse result: ${stdout}`
      };
    }
  } catch (error: any) {
    console.error("Error in addAttachment:", error);
    return {
      success: false,
      error: error?.message || "Unknown error in addAttachment"
    };
  } finally {
    for (const file of [dataFile, scriptFile]) {
      try { unlinkSync(file); } catch {}
    }
  }
}
