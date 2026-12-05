import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync, truncateSync, rmSync } from 'fs';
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
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'attach-test-'));
    writeFileSync(join(dir, 'Folio – Résumé.pdf'), 'pdf bytes');
    mkdirSync(join(dir, 'a folder'));
    writeFileSync(join(dir, 'huge.bin'), '');
    truncateSync(join(dir, 'huge.bin'), MAX_ATTACHMENT_BYTES + 1); // sparse, so instant
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("returns the file's own name and size", () => {
    expect(checkAttachmentFile(join(dir, 'Folio – Résumé.pdf'))).toEqual({ name: 'Folio – Résumé.pdf', size: 9 });
  });

  it('refuses a relative path', () => {
    expect(() => checkAttachmentFile('folio.pdf')).toThrow(/absolute path/);
  });

  it('refuses a missing file', () => {
    expect(() => checkAttachmentFile(join(dir, 'nope.pdf'))).toThrow(/File not found/);
  });

  it('refuses a directory', () => {
    expect(() => checkAttachmentFile(join(dir, 'a folder'))).toThrow(/Not a regular file/);
  });

  it('refuses a file over the size limit', () => {
    expect(() => checkAttachmentFile(join(dir, 'huge.bin'))).toThrow(/limited to 50 MB/);
  });
});
