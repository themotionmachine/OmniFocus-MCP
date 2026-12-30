import { realpathSync } from 'fs';
import { homedir } from 'os';
import { delimiter, isAbsolute, join, relative, sep } from 'path';

/**
 * Which folders `add_attachment` may read from.
 *
 * An attachment syncs to every device, and the agent choosing the path can be
 * steered by text it reads, such as an instruction hidden in a task note. So
 * the user names the folders files may come from, and with none named the tool
 * is not registered at all.
 */

export const ATTACHMENT_DIRS_ENV = 'OMNIFOCUS_MCP_ATTACHMENT_DIRS';

/**
 * Parse the env value: absolute folders separated by the platform's path
 * delimiter (`:` on macOS). A leading `~` is expanded here because MCP clients
 * pass `env` from a config file, with no shell to do it. A relative entry is
 * dropped with a warning, since it would depend on where the server was started.
 */
export function resolveAttachmentDirs(
  raw: string | undefined = process.env[ATTACHMENT_DIRS_ENV],
  home: string = homedir()
): string[] {
  const dirs: string[] = [];
  for (const entry of (raw ?? '').split(delimiter)) {
    const trimmed = entry.trim();
    if (trimmed === '') continue;
    const dir = trimmed === '~' || trimmed.startsWith('~/') ? join(home, trimmed.slice(1)) : trimmed;
    if (!isAbsolute(dir)) {
      console.error(`[omnifocus-mcp] ignoring "${trimmed}" in ${ATTACHMENT_DIRS_ENV}: not an absolute path.`);
      continue;
    }
    dirs.push(dir);
  }
  return dirs;
}

/**
 * Is `realPath` inside one of `dirs`, at any depth? `realPath` must already be
 * resolved. Each folder is resolved here, on every call, so one that is itself
 * a symlink works; one that doesn't exist allows nothing.
 *
 * Compares path segments rather than string prefixes: `/a/ok-other` is not
 * inside `/a/ok`, while a file named `..notes` inside it is.
 */
export function isInsideDirs(realPath: string, dirs: string[]): boolean {
  return dirs.some((dir) => {
    let realDir: string;
    try {
      realDir = realpathSync.native(dir);
    } catch {
      return false;
    }
    const rel = relative(realDir, realPath);
    return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  });
}
