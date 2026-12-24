import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Runs the real OmniJS script against a minimal stand-in for OmniFocus. Task
// statuses are given, not derived: taskStatus values are what the app reports.
const SOURCE = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'getPerspectiveView.js'), 'utf8');

const enumOf = (...names: string[]) => Object.fromEntries(names.map((n) => [n, `status:${n}`]));
const TaskStatus = enumOf('Available', 'Blocked', 'Completed', 'Dropped', 'DueSoon', 'Next', 'Overdue');
const ProjectStatus = enumOf('Active', 'Done', 'Dropped', 'OnHold');
const TagStatus = enumOf('Active', 'Dropped', 'OnHold');
const FolderStatus = enumOf('Active', 'Dropped');

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const from = (ms: number) => new Date(Date.now() + ms);

type Spec = {
  id: string; status?: string; due?: Date; defer?: Date; flagged?: boolean;
  sequential?: boolean; tags?: any[]; children?: Spec[];
};
type ProjectSpec = Spec & { projectStatus?: string; singleActions?: boolean };

const tag = (status: string, parent: any = null) => ({ id: { primaryKey: 'tag' }, name: 'tag', status: TagStatus[status], parent });

function world(items: { inbox?: Spec[]; projects?: ProjectSpec[] }) {
  const all: any[] = [];
  const build = (spec: Spec, parent: any, project: any): any => {
    const inherit = (key: 'effectiveDueDate' | 'effectiveDeferDate', own: Date | undefined, pick: (a: number, b: number) => number) => {
      const above = parent?.[key] ?? null;
      return own && above ? new Date(pick(+own, +above)) : own ?? above;
    };
    const task: any = {
      id: { primaryKey: spec.id }, name: spec.id, note: '', flagged: spec.flagged ?? false,
      taskStatus: TaskStatus[spec.status ?? 'Available'], completed: spec.status === 'Completed',
      dueDate: spec.due ?? null, deferDate: spec.defer ?? null, completionDate: null, estimatedMinutes: null,
      effectiveDueDate: inherit('effectiveDueDate', spec.due, Math.min),
      effectiveDeferDate: inherit('effectiveDeferDate', spec.defer, Math.max),
      sequential: spec.sequential ?? false, tags: spec.tags ?? [], repetitionRule: null, parent, containingProject: project,
    };
    all.push(task);
    task.children = (spec.children ?? []).map((c) => build(c, task, project));
    return task;
  };
  for (const s of items.inbox ?? []) build(s, null, null);
  for (const s of items.projects ?? []) {
    const project: any = {
      id: { primaryKey: s.id }, name: s.id, status: ProjectStatus[s.projectStatus ?? 'Active'],
      containsSingletonActions: s.singleActions ?? false, parentFolder: null, completed: s.projectStatus === 'Done',
      effectiveDeferDate: s.defer ?? null,
    };
    const start = all.length;
    project.task = build(s, null, project);
    project.flattenedTasks = all.slice(start + 1);
  }
  return all;
}

function run(tasks: any[], rules: unknown[], aggregation = 'all', settings: Record<string, unknown> = {}) {
  const custom = { name: 'Mine', archivedFilterRules: rules, archivedTopLevelFilterAggregation: aggregation };
  const globals: Record<string, unknown> = {
    perspectiveName: 'Mine', requestedLimit: 1000,
    Perspective: { BuiltIn: {}, Custom: { byName: () => custom } },
    Task: { Status: TaskStatus }, Project: { Status: ProjectStatus }, Tag: { Status: TagStatus }, Folder: { Status: FolderStatus },
    flattenedTasks: tasks, settings: { objectForKey: (k: string) => settings[k] ?? null },
    formatDate: (d: Date | null) => (d ? d.toISOString() : null),
  };
  // The script ends in an expression, `(() => {...})();`, whose value is the result.
  const entry = SOURCE.lastIndexOf('(() => {');
  const body = `${SOURCE.slice(0, entry)}\nreturn ${SOURCE.slice(entry)}`;
  const result = JSON.parse(new Function(...Object.keys(globals), body)(...Object.values(globals)));
  expect(result.success, result.error).toBe(true);
  return result.items as { id: string; isProject?: boolean }[];
}
const ids = (...args: Parameters<typeof run>) => run(...args).map((t) => t.id);

describe('availability: available', () => {
  const available = [{ actionAvailability: 'available' }];

  it('includes overdue and due-soon tasks that can be done now', () => {
    expect(ids(world({ inbox: [{ id: 'late', status: 'Overdue', due: from(-DAY) }, { id: 'soon', status: 'DueSoon', due: from(HOUR) }] }), available))
      .toEqual(['late', 'soon']);
  });

  // OmniFocus reports Overdue even for a blocked task, so the status alone can't tell.
  it('excludes overdue tasks that are blocked', () => {
    const late = { status: 'Overdue', due: from(-DAY) };
    expect(ids(world({
      inbox: [
        { id: 'deferred', ...late, defer: from(DAY) },
        { id: 'held-tag', ...late, tags: [tag('OnHold')] },
        { id: 'under-held-tag', ...late, tags: [tag('Active', tag('OnHold'))] },
        { id: 'group', ...late, children: [{ id: 'child', ...late }] },
      ],
      projects: [
        { id: 'seq', status: 'Blocked', sequential: true, children: [{ id: 'done', status: 'Completed' }, { id: 'first', status: 'Next' }, { id: 'waiting', ...late }] },
        { id: 'deferred-project', status: 'Blocked', defer: from(DAY), children: [{ id: 'inherits', ...late }] },
        { id: 'on-hold', status: 'Blocked', projectStatus: 'OnHold', children: [{ id: 'held', ...late }] },
      ],
    }), available)).toEqual(['child', 'first']);
  });
});

describe('status: due', () => {
  const due = [{ actionStatus: 'due' }];

  it('includes blocked tasks that are due soon, which report Blocked', () => {
    expect(ids(world({ inbox: [
      { id: 'late', status: 'Overdue', due: from(-DAY) },
      { id: 'blocked-soon', status: 'Blocked', due: from(2 * HOUR), defer: from(HOUR) },
      { id: 'blocked-later', status: 'Blocked', due: from(30 * DAY), defer: from(HOUR) },
      { id: 'blocked-undated', status: 'Blocked' },
      { id: 'done', status: 'Completed', due: from(HOUR) },
    ] }), due)).toEqual(['late', 'blocked-soon']);
  });

  it('uses the due-soon preference', () => {
    const tasks = world({ inbox: [{ id: 'a', status: 'Blocked', due: from(3 * DAY + HOUR) }] });
    expect(ids(tasks, due, 'all', { DueSoonInterval: 7 * 86400, DueSoonGranularity: 1 })).toEqual(['a']);
    expect(ids(tasks, due, 'all', { DueSoonInterval: 86400, DueSoonGranularity: 0 })).toEqual([]);
    expect(ids(tasks, due, 'all', { DueSoonInterval: 4 * 86400, DueSoonGranularity: 0 })).toEqual(['a']);
  });
});

describe('projects', () => {
  const projects: ProjectSpec[] = [
    { id: 'busy', status: 'Blocked', children: [{ id: 'todo', status: 'Next' }] },
    { id: 'waiting', status: 'Blocked', children: [{ id: 'later', status: 'Blocked', defer: from(DAY) }] },
    { id: 'empty' },
    { id: 'finished', children: [{ id: 'done', status: 'Completed' }] },
    { id: 'list', singleActions: true },
  ];

  it('stalled means an active project with nothing left to do; the project itself is the match', () => {
    const stalled = { actionHasProjectWithStatus: 'stalled' }, remaining = { actionAvailability: 'remaining' };
    expect(ids(world({ projects }), [remaining, stalled])).toEqual(['empty', 'finished']);
    expect(ids(world({ projects: [{ ...projects[2]!, projectStatus: 'OnHold' }] }), [stalled])).toEqual([]);
  });

  it('a matching project is listed and marked, a single-action list is not', () => {
    const items = run(world({ projects }), [{ actionAvailability: 'available' }]);
    expect(items.map((t) => [t.id, t.isProject])).toEqual([['todo', false], ['empty', true], ['finished', true]]);
  });

  it('project, group and leaf rules tell projects from groups', () => {
    const tasks = world({ projects: [{ id: 'p', children: [{ id: 'g', children: [{ id: 'leaf' }] }] }, { id: 'l', singleActions: true }] });
    expect(ids(tasks, [{ actionIsProject: true }])).toEqual(['p', 'l']);
    expect(ids(tasks, [{ actionIsGroup: true }])).toEqual(['g']);
    expect(ids(tasks, [{ actionIsProjectOrGroup: true }])).toEqual(['p', 'g', 'l']);
    expect(ids(tasks, [{ actionIsLeaf: true }])).toEqual(['leaf']);
  });
});

describe('disabled rules', () => {
  const off = { disabledRule: { actionRepeats: true } };
  const flagged = { actionStatus: 'flagged' };
  const tasks = () => world({ inbox: [{ id: 'f', flagged: true }, { id: 'n' }] });

  it.each([
    ['all', ['f']], ['any', ['f']], ['none', ['n']],
  ])('a nested group with only disabled rules drops out of "%s"', (how, expected) => {
    for (const group of [{ aggregateType: 'any', aggregateRules: [off] }, { aggregateType: 'none', aggregateRules: [{ aggregateType: 'all', aggregateRules: [off] }] }]) {
      expect(ids(tasks(), [flagged, group], how)).toEqual(expected);
    }
  });

  it('no active rules at all means no constraint', () => expect(ids(tasks(), [off], 'none')).toEqual(['f', 'n']));
});
