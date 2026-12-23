import { describe, it, expect } from 'vitest';
import { generateAppleScript } from './createFolder.js';

describe('createFolder generateAppleScript', () => {
  it('creates a top-level folder', () => {
    const script = generateAppleScript({ name: 'Clients' });
    expect(script).toContain('make new folder with properties {name:"Clients"}');
    expect(script).not.toContain('at end of folders of parentFolder');
    expect(script).not.toContain('Parent folder not found');
  });

  it('nests under a parent folder by name', () => {
    const script = generateAppleScript({ name: 'Acme', parentFolderName: 'Clients' });
    expect(script).toContain('first flattened folder where name = "Clients"');
    expect(script).toContain('make new folder with properties {name:"Acme"} at end of folders of parentFolder');
    expect(script).toContain('Parent folder not found: Clients');
  });

  it('nests under a parent folder by path', () => {
    const script = generateAppleScript({ name: 'Acme', parentFolderName: 'Work/Clients' });
    expect(script).toContain('set pathComponents to {"Work", "Clients"}');
    expect(script).toContain('at end of folders of parentFolder');
  });

  it('nests under a parent folder by id, preferring it over the name', () => {
    const script = generateAppleScript({ name: 'Acme', parentFolderID: 'f99', parentFolderName: 'ByName' });
    expect(script).toContain('first flattened folder whose id is "f99"');
    expect(script).not.toContain('"ByName"');
    expect(script).toContain('Parent folder not found: f99');
  });

  it('looks for an active same-named sibling before creating', () => {
    const top = generateAppleScript({ name: 'Clients' });
    expect(top).toContain('(folders whose name is "Clients" and hidden is false)');
    const nested = generateAppleScript({ name: 'Acme', parentFolderName: 'Clients' });
    expect(nested).toContain('(folders of parentFolder whose name is "Acme" and hidden is false)');
    expect(nested.indexOf('set existingFolder')).toBeLessThan(nested.indexOf('make new folder'));
  });

  it('reuses an existing folder by default', () => {
    const script = generateAppleScript({ name: 'Clients' });
    expect(script).toContain('\\"existed\\":true');
    expect(script).not.toContain('already exists there');
  });

  it('refuses an existing folder with ifExists: error', () => {
    const script = generateAppleScript({ name: 'Clients', ifExists: 'error' });
    expect(script).toContain('A folder with this name already exists there (id: " & existingId & ")');
    expect(script).not.toContain('\\"existed\\":true');
  });

  it('escapes special characters in the folder and parent names', () => {
    const script = generateAppleScript({ name: 'My "Area"', parentFolderName: 'Pa "rent"' });
    expect(script).toContain('My \\"Area\\"');
    expect(script).toContain('Pa \\"rent\\"');
  });

  it('refuses an empty name', () => {
    expect(() => generateAppleScript({ name: '  ' })).toThrow(/must not be empty/);
  });

  it('refuses a name containing the path separator', () => {
    expect(() => generateAppleScript({ name: 'Work/Clients' })).toThrow(/cannot contain "\/"/);
  });
});
