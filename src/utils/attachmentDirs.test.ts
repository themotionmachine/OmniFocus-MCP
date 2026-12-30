import { describe, it, expect, vi } from 'vitest';
import { resolveAttachmentDirs } from './attachmentDirs.js';

describe('resolveAttachmentDirs', () => {
  it('is empty when unset or blank, which keeps the tool off', () => {
    expect(resolveAttachmentDirs('')).toEqual([]);
    expect(resolveAttachmentDirs('  ')).toEqual([]);
    expect(resolveAttachmentDirs(' : :')).toEqual([]);
  });

  it('splits on the path delimiter and trims each entry', () => {
    expect(resolveAttachmentDirs('/a/one: /b/two words :')).toEqual(['/a/one', '/b/two words']);
  });

  it('expands a leading ~, since no shell does it for a client config', () => {
    expect(resolveAttachmentDirs('~/Documents:~', '/Users/me')).toEqual(['/Users/me/Documents', '/Users/me']);
  });

  it('drops a relative entry with a warning and keeps the rest', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(resolveAttachmentDirs('Documents:/a/one:~other/x', '/Users/me')).toEqual(['/a/one']);
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockRestore();
  });

  it('reads OMNIFOCUS_MCP_ATTACHMENT_DIRS by default', () => {
    vi.stubEnv('OMNIFOCUS_MCP_ATTACHMENT_DIRS', '/a/one');
    expect(resolveAttachmentDirs()).toEqual(['/a/one']);
    vi.unstubAllEnvs();
  });
});
