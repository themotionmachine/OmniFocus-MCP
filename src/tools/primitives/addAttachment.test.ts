import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync, truncateSync, rmSync, symlinkSync, realpathSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  generateAppleScript,
  checkAttachmentFile,
  MAX_ATTACHMENT_BYTES,
  AttachmentScriptParams,
} from './addAttachment.js';

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

function makeParams(overrides: Partial<AttachmentScriptParams> = {}): AttachmentScriptParams {
  return { id: 'T1', itemType: 'task', name: 'folio.pdf', size: 1234, dataFile: '/tmp/x.b64', ...overrides };
}

describe('addAttachment generateAppleScript', () => {
  it('attaches through Omni Automation and reads the size back', () => {
    const script = generateAppleScript(makeParams());
    expect(script).toContain('t.addAttachment(FileWrapper.withContents(name,Data.fromBase64(\'" & _b64 & "\')))');
    expect(script).toContain('last.contents.length!==1234');
    expect(script).toContain('set _b64 to read (POSIX file "/tmp/x.b64")');
  });

  it('resolves a task, refusing a project id passed as a task', () => {
    const script = generateAppleScript(makeParams());
    expect(script).toContain('var t=Task.byIdentifier(id)');
    expect(script).toContain('That id is a project; pass itemType: project');
  });

  it("resolves a project by its root task's id first (#77), then its own id", () => {
    const script = generateAppleScript(makeParams({ itemType: 'project' }));
    expect(script).toContain('var r=Task.byIdentifier(id);var p=(r&&r.project)||Project.byIdentifier(id);');
    expect(script).toContain("if(!p)throw new Error('Project not found: '+id);var t=p.task;");
    expect(script).not.toContain('That id is a project');
  });

  it('passes the id and file name only as base64, so they cannot break out of the JS string', () => {
    const hostileName = `it's "quoted" \\ and '); app.quit(); ('.pdf`;
    const hostileId = `x'); evil(); ('`;
    const script = generateAppleScript(makeParams({ id: hostileId, name: hostileName }));
    expect(script).toContain(`Data.fromBase64('${b64(hostileName)}')`);
    expect(script).toContain(`Data.fromBase64('${b64(hostileId)}')`);
    expect(script).not.toContain('evil()');
    expect(script).not.toContain('app.quit()');
  });

  it('uses no double quotes inside the JS, which sits in an AppleScript string', () => {
    const script = generateAppleScript(makeParams());
    const js = script.slice(script.indexOf('evaluate javascript "') + 'evaluate javascript "'.length, script.lastIndexOf('")'));
    // The only double quotes are the deliberate splice of the AppleScript variable.
    expect(js.replace('" & _b64 & "', '')).not.toContain('"');
  });

  it('does not read an empty file, which AppleScript treats as end of file', () => {
    const script = generateAppleScript(makeParams({ size: 0 }));
    expect(script).toContain('set _b64 to ""');
    expect(script).not.toContain('read (POSIX file');
  });

  it('routes error text through jsonEscape', () => {
    const script = generateAppleScript(makeParams());
    expect(script).toContain('on jsonEscape(theText)');
    expect(script).toContain('my jsonEscape(errorMessage)');
  });
});

describe('checkAttachmentFile', () => {
  let base: string;
  let dir: string;     // the allowed folder
  let outside: string; // a sibling whose name starts with the allowed folder's

  beforeAll(() => {
    base = realpathSync.native(mkdtempSync(join(tmpdir(), 'attach-test-')));
    dir = join(base, 'allowed');
    outside = join(base, 'allowed-not');
    mkdirSync(join(dir, 'a folder'), { recursive: true });
    mkdirSync(outside);
    writeFileSync(join(dir, 'Folio – Résumé.pdf'), 'pdf bytes');
    writeFileSync(join(dir, 'a folder', 'nested.pdf'), 'nested');
    writeFileSync(join(dir, '..dots.pdf'), 'dots');
    writeFileSync(join(outside, 'id_ed25519'), 'secret');
    writeFileSync(join(dir, 'huge.bin'), '');
    truncateSync(join(dir, 'huge.bin'), MAX_ATTACHMENT_BYTES + 1); // sparse, so instant
    symlinkSync(join(outside, 'id_ed25519'), join(dir, 'link.pdf'));
    symlinkSync(outside, join(dir, 'linked folder'));
    symlinkSync(join(dir, 'a folder', 'nested.pdf'), join(dir, 'inner link.pdf'));
    symlinkSync(dir, join(base, 'alias'));
  });

  afterAll(() => {
    rmSync(base, { recursive: true, force: true });
  });

  it("returns the file's own name, size and resolved path", () => {
    const file = join(dir, 'Folio – Résumé.pdf');
    expect(checkAttachmentFile(file, [dir])).toEqual({ name: 'Folio – Résumé.pdf', size: 9, realPath: file });
  });

  it('accepts a file in a subfolder, or in any of several folders', () => {
    expect(checkAttachmentFile(join(dir, 'a folder', 'nested.pdf'), [dir]).size).toBe(6);
    expect(checkAttachmentFile(join(outside, 'id_ed25519'), [dir, outside]).size).toBe(6);
  });

  it('accepts a file whose name merely starts with two dots', () => {
    expect(checkAttachmentFile(join(dir, '..dots.pdf'), [dir]).name).toBe('..dots.pdf');
  });

  it('refuses everything when no folder is allowed', () => {
    expect(() => checkAttachmentFile(join(dir, 'Folio – Résumé.pdf'), [])).toThrow(/Attachments are off/);
  });

  it('refuses a file outside the folders, naming the setting', () => {
    expect(() => checkAttachmentFile(join(outside, 'id_ed25519'), [dir])).toThrow(
      /outside the folders allowed by OMNIFOCUS_MCP_ATTACHMENT_DIRS/
    );
  });

  it('refuses a path that climbs out with ..', () => {
    expect(() => checkAttachmentFile(`${dir}/../allowed-not/id_ed25519`, [dir])).toThrow(/outside the folders/);
  });

  it('refuses a symlink, to a file or through a folder, that leads outside', () => {
    expect(() => checkAttachmentFile(join(dir, 'link.pdf'), [dir])).toThrow(/outside the folders/);
    expect(() => checkAttachmentFile(join(dir, 'linked folder', 'id_ed25519'), [dir])).toThrow(/outside the folders/);
  });

  it('follows a symlink that stays inside, and returns the target to read', () => {
    expect(checkAttachmentFile(join(dir, 'inner link.pdf'), [dir])).toEqual({
      name: 'inner link.pdf',
      size: 6,
      realPath: join(dir, 'a folder', 'nested.pdf'),
    });
  });

  it('accepts an allowed folder that is itself a symlink', () => {
    expect(checkAttachmentFile(join(dir, 'a folder', 'nested.pdf'), [join(base, 'alias')]).size).toBe(6);
  });

  it('allows nothing through a folder that does not exist', () => {
    expect(() => checkAttachmentFile(join(dir, '..dots.pdf'), [join(base, 'gone')])).toThrow(/outside the folders/);
  });

  it('refuses a relative path', () => {
    expect(() => checkAttachmentFile('folio.pdf', [dir])).toThrow(/absolute path/);
  });

  it('refuses a missing file', () => {
    expect(() => checkAttachmentFile(join(dir, 'nope.pdf'), [dir])).toThrow(/File not found/);
  });

  it('refuses a directory', () => {
    expect(() => checkAttachmentFile(join(dir, 'a folder'), [dir])).toThrow(/Not a regular file/);
  });

  it('refuses a file over the size limit', () => {
    expect(() => checkAttachmentFile(join(dir, 'huge.bin'), [dir])).toThrow(/limited to 50 MB/);
  });
});
