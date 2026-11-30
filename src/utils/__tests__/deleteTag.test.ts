import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { deleteTag } from '../../tools/primitives/deleteTag.js';

/** Run the OmniJS payload against a small fake of tags and tagged items. */
function buildWorld() {
  const deleted: string[] = [];
  const all: any[] = [];
  function tag(id: string, name: string, parent: any = null) {
    const t = { id: { primaryKey: id }, name, parent, children: [] as any[], tasks: [] as any[] };
    parent?.children.push(t);
    all.push(t);
    return t;
  }
  function item(id: string, ...tags: any[]) {
    const i = {
      id: { primaryKey: id },
      tags: [...tags],
      addTag(t: any) { if (!this.tags.includes(t)) this.tags.push(t); },
    };
    tags.forEach(t => t.tasks.push(i));
    return i;
  }
  const work = tag('w', 'Work');
  const calls = tag('c', 'Calls', work);
  const home = tag('h', 'Home');
  tag('hc', 'Calls', home);
  const a = item('a', work);
  const both = item('b', work, calls);

  function run(params: object) {
    const source = readFileSync(new URL('../omnifocusScripts/deleteTag.js', import.meta.url), 'utf8');
    const fn = new Function('argv', 'flattenedTags', 'deleteObject', `return ${source.replace(/^\/\/.*\n/gm, '')}`);
    return JSON.parse(fn([JSON.stringify(params)], all, (t: any) => deleted.push(t.id.primaryKey)));
  }
  return { run, deleted, home, a, both };
}

describe('deleteTag payload', () => {
  it('deletes a leaf tag', () => {
    const w = buildWorld();
    const r = w.run({ id: 'c' });
    expect(r).toMatchObject({ success: true, deletedTagCount: 1, taggedItemCount: 1, reassignedTo: null });
    expect(w.deleted).toEqual(['c']);
  });

  it('refuses a tag with children unless includeChildren is set', () => {
    const w = buildWorld();
    expect(w.run({ id: 'w' }).error).toContain('includeChildren');
    expect(w.deleted).toEqual([]);
    expect(w.run({ id: 'w', includeChildren: true })).toMatchObject({ deletedTagCount: 2, taggedItemCount: 2 });
    expect(w.deleted).toEqual(['w']);
  });

  it('retags every affected item once before deleting', () => {
    const w = buildWorld();
    const r = w.run({ id: 'w', includeChildren: true, reassignToTagName: 'Home' });
    expect(r).toMatchObject({ success: true, taggedItemCount: 2, reassignedTo: 'Home' });
    expect(w.a.tags).toContain(w.home);
    expect(w.both.tags.filter((t: any) => t === w.home)).toHaveLength(1);
  });

  it.each([
    [{ name: 'Calls' }, 'c, hc'],
    [{ name: 'Nope' }, 'Tag not found: Nope'],
    [{ id: 'c', reassignToTagName: 'Nope' }, 'Replacement tag not found: Nope'],
    [{ id: 'c', reassignToTagName: 'Calls' }, 'matches 2 tags'],
    [{ id: 'w', includeChildren: true, reassignToTagID: 'c' }, 'being deleted'],
    [{ id: 'c', reassignToTagID: 'c' }, 'being deleted'],
  ])('refuses %j without changing anything', (params, message) => {
    const w = buildWorld();
    const r = w.run(params);
    expect(r.success).toBe(false);
    expect(r.error).toContain(message);
    expect(w.deleted).toEqual([]);
    expect(w.both.tags).toHaveLength(2);
  });
});

describe('deleteTag validation', () => {
  it('needs an identifier', async () => {
    expect((await deleteTag({})).error).toContain('id or name');
  });

  it('rejects an empty replacement instead of deleting without one', async () => {
    expect((await deleteTag({ id: 'x', reassignToTagName: '' })).error).toContain('cannot be empty');
  });
});
