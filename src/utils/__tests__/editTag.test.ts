import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { validateEditTagParams } from '../../tools/primitives/editTag.js';

/** A small fake of the OmniJS tag hierarchy, enough to run tag payloads. */
interface FakeTag {
  id: { primaryKey: string };
  name: string;
  parent: FakeTag | null;
  allowsNextAction: boolean;
  ending: { parent: FakeTag | null };
}

function buildTags() {
  const all: FakeTag[] = [];
  function mk(id: string, name: string, parent: FakeTag | null = null): FakeTag {
    const tag = { id: { primaryKey: id }, name, parent, allowsNextAction: true } as FakeTag;
    tag.ending = { parent: tag };
    all.push(tag);
    return tag;
  }
  const work = mk('w', 'Work');
  const calls = mk('c', 'Calls', work);
  const phone = mk('p', 'Phone', calls);
  const home = mk('h', 'Home');
  const homeCalls = mk('hc', 'Calls', home);
  return { all, work, calls, phone, home, homeCalls };
}

function runEditTag(world: ReturnType<typeof buildTags>, params: object) {
  const source = readFileSync(new URL('../omnifocusScripts/editTag.js', import.meta.url), 'utf8');
  const tags = { ending: { parent: null } };
  const moveTags = (moved: FakeTag[], to: { parent: FakeTag | null }) => {
    moved.forEach(t => { t.parent = to.parent; });
  };
  const run = new Function('argv', 'flattenedTags', 'tags', 'moveTags', `return ${source.replace(/^\/\/.*\n/gm, '')}`);
  return JSON.parse(run([JSON.stringify(params)], world.all, tags, moveTags));
}

describe('editTag payload', () => {
  it('renames a tag found by id', () => {
    const w = buildTags();
    const r = runEditTag(w, { id: 'p', newName: 'Mobile "work" \\ phone' });
    expect(r.success).toBe(true);
    expect(w.phone.name).toBe('Mobile "work" \\ phone');
  });

  it('refuses a name shared by several tags', () => {
    const w = buildTags();
    const r = runEditTag(w, { name: 'Calls', newName: 'X' });
    expect(r.success).toBe(false);
    expect(r.error).toContain('c, hc');
    expect(w.calls.name).toBe('Calls');
  });

  it('moves under another tag, and back to the top level with ""', () => {
    const w = buildTags();
    expect(runEditTag(w, { id: 'p', newParentTagName: 'Home' }).success).toBe(true);
    expect(w.phone.parent).toBe(w.home);
    expect(runEditTag(w, { id: 'p', newParentTagID: '' }).success).toBe(true);
    expect(w.phone.parent).toBeNull();
  });

  it('prefers newParentTagID over newParentTagName', () => {
    const w = buildTags();
    runEditTag(w, { id: 'p', newParentTagID: 'h', newParentTagName: 'Work' });
    expect(w.phone.parent).toBe(w.home);
  });

  it.each(['w', 'p'])('refuses to move a tag under itself or a descendant (%s)', parent => {
    const w = buildTags();
    const r = runEditTag(w, { id: 'w', newParentTagID: parent });
    expect(r.success).toBe(false);
    expect(w.work.parent).toBeNull();
  });

  it('writes nothing when the new parent does not exist', () => {
    const w = buildTags();
    const r = runEditTag(w, { id: 'p', newName: 'Renamed', newParentTagName: 'Nope' });
    expect(r.error).toContain('Parent tag not found: Nope');
    expect(w.phone.name).toBe('Phone');
  });

  it('sets allowsNextAction to false', () => {
    const w = buildTags();
    runEditTag(w, { id: 'h', allowsNextAction: false });
    expect(w.home.allowsNextAction).toBe(false);
  });
});

describe('validateEditTagParams', () => {
  it('needs an identifier, a change, and a non-empty name', () => {
    expect(validateEditTagParams({ newName: 'x' })).toContain('id or name');
    expect(validateEditTagParams({ id: 'a' })).toContain('Nothing to change');
    expect(validateEditTagParams({ id: 'a', newName: '  ' })).toContain('empty');
    expect(validateEditTagParams({ id: 'a', newParentTagID: '' })).toBeNull();
  });
});
