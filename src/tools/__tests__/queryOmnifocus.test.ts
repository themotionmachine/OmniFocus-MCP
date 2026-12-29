import { describe, it, expect } from 'vitest';
import { _testExports as primitives, queryOmnifocus } from '../primitives/queryOmnifocus.js';
import { _testExports as definitions } from '../definitions/queryOmnifocus.js';

const { escapeJXA, generateFilterConditions, generateFieldMapping, validateFields } = primitives;
const { formatTasks, formatProjects, formatFolders, formatQueryResults } = definitions;

// ============================================================
// escapeJXA
// ============================================================
describe('escapeJXA', () => {
  it('returns plain string unchanged', () => {
    expect(escapeJXA('hello world')).toBe('hello world');
  });

  it('escapes double quotes', () => {
    expect(escapeJXA('test"inject')).toBe('test\\"inject');
  });

  it('escapes backslashes before quotes', () => {
    expect(escapeJXA('path\\to\\"file')).toBe('path\\\\to\\\\\\"file');
  });

  it('escapes newlines and carriage returns', () => {
    expect(escapeJXA('line1\nline2\rline3')).toBe('line1\\nline2\\rline3');
  });

  it('handles empty string', () => {
    expect(escapeJXA('')).toBe('');
  });

  it('handles combined special characters', () => {
    expect(escapeJXA('a"b\\c\nd')).toBe('a\\"b\\\\c\\nd');
  });
});

// ============================================================
// generateFilterConditions - taskName filter
// ============================================================
describe('generateFilterConditions - taskName', () => {
  it('generates case-insensitive includes check for taskName', () => {
    const result = generateFilterConditions('tasks', { taskName: 'Email' });
    expect(result).toContain('.toLowerCase()');
    expect(result).toContain('.includes("email")');
  });

  it('escapes special chars in taskName', () => {
    const result = generateFilterConditions('tasks', { taskName: 'test"value' });
    expect(result).toContain('test\\"value');
    expect(result).not.toContain('test"value"');
  });

  it('does not generate taskName filter for projects entity', () => {
    const result = generateFilterConditions('projects', { taskName: 'anything' });
    expect(result).not.toContain('taskName');
    expect(result).not.toContain('includes');
  });

  it('combines taskName and projectName filters', () => {
    const result = generateFilterConditions('tasks', {
      taskName: 'email',
      projectName: 'devices',
    });
    expect(result).toContain('email');
    expect(result).toContain('devices');
    const returnFalseCount = (result.match(/return false/g) || []).length;
    expect(returnFalseCount).toBeGreaterThanOrEqual(2);
  });
});

// ============================================================
// generateFilterConditions - injection safety (all filters)
// ============================================================
describe('generateFilterConditions - taskId', () => {
  it('is escaped in the lookup and the condition', () => {
    const src = primitives.generateTaskCandidates({ taskId: 'a"b' }, false);
    expect(src).toContain('Task.byIdentifier("a\\"b")');
    const condition = generateFilterConditions('tasks', { taskId: 'a"b' });
    expect(condition).toContain('item.id.primaryKey !== "a\\"b"');
    expect(condition).toContain('item.project.id.primaryKey === "a\\"b"');
  });

  // Runs the whole generated script against a one-task database.
  function lookup(taskId: string, taskStatus: string, params: any = {}) {
    const script = primitives.generateQueryScript({
      entity: 'tasks', fields: ['id'], ...params, filters: { taskId, ...params.filters },
    });
    const task = { id: { primaryKey: 'root1' }, name: 'T', flagged: false, taskStatus, project: { id: { primaryKey: 'proj1' } } };
    const Task = {
      Status: { Completed: 'Completed', Dropped: 'Dropped', Available: 'Available' },
      // Like OmniJS, accepts the project's own id as well as its root task's.
      byIdentifier: (id: string) => (id === 'root1' || id === 'proj1' ? task : null),
    };
    const result = JSON.parse(new Function('Task', 'Project', 'Folder', 'flattenedFolders', `return ${script}`)(
      Task, { Status: {} }, { Status: {} }, []
    ));
    expect(result.error).toBeNull();
    return result.items.map((i: any) => i.id);
  }

  it('returns the task whatever its status, without includeCompleted', () => {
    for (const status of ['Available', 'Completed', 'Dropped']) {
      expect(lookup('root1', status)).toEqual(['root1']);
      expect(lookup('root1', status, { includeCompleted: false })).toEqual(['root1']);
    }
  });

  it("finds the root task from a project's OmniJS id", () => {
    expect(lookup('proj1', 'Available')).toEqual(['root1']);
    expect(lookup('nope', 'Available')).toEqual([]);
  });

  it('still applies the other filters', () => {
    expect(lookup('root1', 'Completed', { filters: { flagged: true } })).toEqual([]);
  });

  it('leaves the completed/dropped skip on for every other task query', () => {
    expect(primitives.generateQueryScript({ entity: 'tasks', filters: { taskName: 'x' } })).toContain('if (!false)');
  });

  it('is refused for projects', () => {
    expect(primitives.validateFilters('projects', { taskId: 'x' })).toMatch(/taskId/);
  });
});

describe('generateFilterConditions - injection safety', () => {
  it('escapes projectName with quotes', () => {
    const result = generateFilterConditions('tasks', { projectName: 'a"b' });
    expect(result).toContain('a\\"b');
  });

  it('escapes projectId with quotes', () => {
    const result = generateFilterConditions('tasks', { projectId: 'id"bad' });
    expect(result).toContain('id\\"bad');
  });

  it('escapes tags with quotes', () => {
    const result = generateFilterConditions('tasks', { tags: ['tag"evil'] });
    expect(result).toContain('tag\\"evil');
  });

  it('escapes status with quotes', () => {
    const result = generateFilterConditions('tasks', { status: ['Next"bad'] });
    expect(result).toContain('Next\\"bad');
  });

  it('uses _folderIdSet for folderId filter (projects entity)', () => {
    const result = generateFilterConditions('projects', { folderId: 'f"id' });
    expect(result).toContain('_folderIdSet.has');
  });
});

// ============================================================
// generateFieldMapping - hierarchy fields
// ============================================================
describe('generateFieldMapping - hierarchy fields', () => {
  it('includes parentId mapping when requested', () => {
    const result = generateFieldMapping('tasks', ['parentId']);
    expect(result).toContain('parentId');
    expect(result).toContain('item.parent');
  });

  it('includes childIds mapping when requested', () => {
    const result = generateFieldMapping('tasks', ['childIds']);
    expect(result).toContain('childIds');
    expect(result).toContain('item.children');
  });

  it('includes hasChildren mapping when requested', () => {
    const result = generateFieldMapping('tasks', ['hasChildren']);
    expect(result).toContain('hasChildren');
    expect(result).toContain('item.children');
  });

  it('default task fields do NOT include hierarchy (keeps response small)', () => {
    const result = generateFieldMapping('tasks');
    expect(result).not.toContain('parentId');
    expect(result).not.toContain('childIds');
    expect(result).not.toContain('hasChildren');
  });

  it('maps multiple fields correctly', () => {
    const result = generateFieldMapping('tasks', ['id', 'name', 'parentId', 'childIds']);
    expect(result).toContain('id: item.id.primaryKey');
    expect(result).toContain('name');
    expect(result).toContain('parentId');
    expect(result).toContain('childIds');
  });
});

// ============================================================
// formatTasks - hierarchy display
// ============================================================
describe('formatTasks - hierarchy fields display', () => {
  it('shows parentId when present', () => {
    const result = formatTasks([
      { name: 'Child Task', id: 'child1', parentId: 'parent1' },
    ]);
    expect(result).toContain('[parent: parent1]');
  });

  it('shows children when hasChildren is true', () => {
    const result = formatTasks([
      { name: 'Parent Task', id: 'p1', hasChildren: true, childIds: ['c1', 'c2'] },
    ]);
    expect(result).toContain('[children: c1, c2]');
  });

  it('does NOT show children section when hasChildren is false', () => {
    const result = formatTasks([
      { name: 'Leaf Task', id: 'l1', hasChildren: false, childIds: [] },
    ]);
    expect(result).not.toContain('[children');
  });

  it('does NOT show parent when parentId is null/undefined', () => {
    const result = formatTasks([
      { name: 'Root Task', id: 'r1', parentId: null },
    ]);
    expect(result).not.toContain('[parent');
  });

  it('does NOT show hierarchy fields when they are absent from data', () => {
    const result = formatTasks([
      { name: 'Simple Task', id: 's1' },
    ]);
    expect(result).not.toContain('[parent');
    expect(result).not.toContain('[children');
  });
});

// ============================================================
// formatProjects - id display (regression: #63)
// ============================================================
describe('formatProjects - id display', () => {
  it('shows the project id when present', () => {
    const result = formatProjects([
      { name: 'Sample Project', id: 'p1a2b3c', status: 'Active' },
    ]);
    expect(result).toContain('[p1a2b3c]');
  });

  it('does NOT show an id section when id is absent', () => {
    const result = formatProjects([
      { name: 'No ID Project', status: 'Active' },
    ]);
    expect(result).not.toContain('[undefined]');
    expect(result).not.toMatch(/\[\]/);
  });

  // Regression: #65 — project tags were never displayed even when present.
  it('shows project tags when present', () => {
    const result = formatProjects([
      { name: 'Tagged Project', id: 'p1a2b3c', status: 'Active', tagNames: ['Work', 'Home'] },
    ]);
    expect(result).toContain('<Work,Home>');
  });

  it('does NOT show a tag section when there are no tags', () => {
    const result = formatProjects([
      { name: 'Untagged Project', id: 'p1a2b3c', status: 'Active', tagNames: [] },
    ]);
    expect(result).not.toContain('<');
  });
});

// ============================================================
// generateFilterConditions - droppedOn / droppedWithin filters
// ============================================================
describe('generateFilterConditions - dropped date filters (tasks)', () => {
  it('generates dropDate check for droppedOn', () => {
    const result = generateFilterConditions('tasks', { droppedOn: 0 });
    expect(result).toContain('checkSameDay(item.dropDate, 0)');
  });

  it('generates dropDate check for droppedOn with negative values', () => {
    const result = generateFilterConditions('tasks', { droppedOn: -3 });
    expect(result).toContain('checkSameDay(item.dropDate, -3)');
  });

  it('generates dropDate check for droppedWithin', () => {
    const result = generateFilterConditions('tasks', { droppedWithin: 7 });
    expect(result).toContain('item.dropDate');
    expect(result).toContain('checkDateWithinPast(item.dropDate, 7)');
  });

  it('does NOT reference completionDate for dropped filters', () => {
    const result = generateFilterConditions('tasks', { droppedOn: 0, droppedWithin: 7 });
    expect(result).not.toContain('completionDate');
  });
});

describe('generateFilterConditions - dropped date filters (projects)', () => {
  it('generates dropDate check for droppedOn on projects', () => {
    const result = generateFilterConditions('projects', { droppedOn: 0 });
    expect(result).toContain('checkSameDay(item.dropDate, 0)');
  });

  it('generates dropDate check for droppedWithin on projects', () => {
    const result = generateFilterConditions('projects', { droppedWithin: 14 });
    expect(result).toContain('item.dropDate');
    expect(result).toContain('checkDateWithinPast(item.dropDate, 14)');
  });
});

// ============================================================
// formatFolders - id display (regression: #63)
// ============================================================
describe('formatFolders - id display', () => {
  it('shows the folder id when present', () => {
    const result = formatFolders([
      { name: 'Sample Folder', id: 'f9z8y7', projectCount: 2 },
    ]);
    expect(result).toContain('[f9z8y7]');
  });

  it('does NOT show an id section when id is absent', () => {
    const result = formatFolders([
      { name: 'No ID Folder', projectCount: 0 },
    ]);
    expect(result).not.toContain('[undefined]');
  });
});

// ============================================================
// formatFolders - hierarchy rendering (#95)
// ============================================================
describe('formatFolders - hierarchy', () => {
  it('renders a nested path', () => {
    const result = formatFolders([
      { name: 'Dissertation', id: 'd1', path: 'PhD/Dissertation' },
    ]);
    expect(result).toContain('📍 PhD/Dissertation');
  });

  it('omits the path when it only echoes the name', () => {
    // A top-level folder's path IS its name. Printing "📍 Health" beside
    // "F: Health" looks like a located folder rather than an unlocated one, which
    // is part of why every folder reading as top-level went unnoticed.
    const result = formatFolders([{ name: 'Health', id: 'h1', path: 'Health' }]);
    expect(result).not.toContain('📍');
  });

  it('renders parentFolderID and subfolder count when present', () => {
    const result = formatFolders([
      { name: 'Attentional Health', id: 'a1', parentFolderID: 'h1', subfolders: ['x', 'y'] },
    ]);
    expect(result).toContain('⬆️ h1');
    expect(result).toContain('📁 2 subfolders');
  });

  it('omits hierarchy markers for a folder with no parent and no children', () => {
    const result = formatFolders([
      { name: 'Solo', id: 's1', parentFolderID: null, subfolders: [] },
    ]);
    expect(result).toBe('F: Solo [s1]');
  });
});

// ============================================================
// generateFieldMapping - dropDate field
// ============================================================
describe('generateFieldMapping - dropDate', () => {
  it('includes dropDate mapping when requested (tasks)', () => {
    const result = generateFieldMapping('tasks', ['dropDate']);
    expect(result).toContain('dropDate');
    expect(result).toContain('item.dropDate');
    expect(result).toContain('formatDate');
  });

  it('includes effectiveDropDate mapping when requested', () => {
    const result = generateFieldMapping('tasks', ['effectiveDropDate']);
    expect(result).toContain('effectiveDropDate');
    expect(result).toContain('item.effectiveDropDate');
  });

  it('returns null (not error) when dropDate is missing', () => {
    const result = generateFieldMapping('tasks', ['dropDate']);
    expect(result).toContain('item.dropDate ? formatDate(item.dropDate) : null');
  });

  it('includes dropDate mapping for projects', () => {
    const result = generateFieldMapping('projects', ['dropDate']);
    expect(result).toContain('dropDate');
    expect(result).toContain('item.dropDate');
  });
});

// ============================================================
// generateFilterConditions - reviewDue filter (projects)
// ============================================================
describe('generateFilterConditions - reviewDue', () => {
  it('generates review date check when reviewDue is true', () => {
    const result = generateFilterConditions('projects', { reviewDue: true });
    expect(result).toContain('nextReviewDate');
    expect(result).toContain('return false');
  });

  it('generates inverse review check when reviewDue is false', () => {
    const result = generateFilterConditions('projects', { reviewDue: false });
    expect(result).toContain('nextReviewDate');
    expect(result).toContain('return false');
  });

  it('does not generate reviewDue filter for tasks entity', () => {
    const result = generateFilterConditions('tasks', { reviewDue: true });
    expect(result).not.toContain('nextReviewDate');
    expect(result).not.toContain('reviewDate');
  });
});

// ============================================================
// generateFieldMapping - review fields
// ============================================================
describe('generateFieldMapping - review fields', () => {
  it('includes nextReviewDate mapping when requested', () => {
    const result = generateFieldMapping('projects', ['nextReviewDate']);
    expect(result).toContain('nextReviewDate');
    expect(result).toContain('item.nextReviewDate');
  });

  it('includes reviewInterval mapping when requested', () => {
    const result = generateFieldMapping('projects', ['reviewInterval']);
    expect(result).toContain('reviewInterval');
    expect(result).toContain('item.reviewInterval');
  });

  it('default project fields include review fields', () => {
    const result = generateFieldMapping('projects');
    expect(result).toContain('nextReviewDate');
    expect(result).toContain('reviewInterval');
  });

  // Regression: #65 — default project mapping omitted tagNames, so queries
  // without explicit fields returned undefined for project tags.
  it('default project fields include tagNames', () => {
    const result = generateFieldMapping('projects');
    expect(result).toContain('tagNames');
    expect(result).toContain('item.tags');
  });
});

// ============================================================
// generateFilterConditions - projectId filter (projects entity)
// ============================================================
describe('generateFilterConditions - projectId (projects)', () => {
  it('narrows projects by their own id when projectId is set', () => {
    const result = generateFilterConditions('projects', { projectId: 'kBqqJE3sKPU' });
    // Must compare the project's OWN primary key, not a containing project.
    expect(result).toContain('item.id.primaryKey');
    expect(result).toContain('kBqqJE3sKPU');
    expect(result).toContain('return false');
  });

  it('accepts both AppleScript (root task) and OmniJS project ids (issue #77)', () => {
    const result = generateFilterConditions('projects', { projectId: 'kBqqJE3sKPU' });
    expect(result).toContain('item.task.id.primaryKey !== "kBqqJE3sKPU"');
    expect(result).toContain('item.id.primaryKey !== "kBqqJE3sKPU"');
  });

  it('escapes projectId with quotes for projects entity', () => {
    const result = generateFilterConditions('projects', { projectId: 'id"bad' });
    expect(result).toContain('id\\"bad');
  });

  it('still filters tasks by containing project id', () => {
    const result = generateFilterConditions('tasks', { projectId: 'kBqqJE3sKPU' });
    expect(result).toContain('item.containingProject');
    expect(result).toContain('kBqqJE3sKPU');
  });

  it('task filter accepts both id namespaces for the containing project (issue #77)', () => {
    const result = generateFilterConditions('tasks', { projectId: 'kBqqJE3sKPU' });
    expect(result).toContain('item.containingProject.task.id.primaryKey !== "kBqqJE3sKPU"');
    expect(result).toContain('item.containingProject.id.primaryKey !== "kBqqJE3sKPU"');
  });
});

// ============================================================
// generateFieldMapping - project ids use AppleScript namespace (issue #77)
// ============================================================
describe('generateFieldMapping - project id namespace', () => {
  it('default project fields emit the root task id', () => {
    const result = generateFieldMapping('projects');
    expect(result).toContain('id: item.task.id.primaryKey');
    expect(result).not.toContain('id: item.id.primaryKey');
  });

  it('explicit id field for projects emits the root task id', () => {
    const result = generateFieldMapping('projects', ['id']);
    expect(result).toContain('id: item.task.id.primaryKey');
  });

  it('explicit id field for tasks is unchanged', () => {
    const result = generateFieldMapping('tasks', ['id']);
    expect(result).toContain('id: item.id.primaryKey');
    expect(result).not.toContain('item.task.id.primaryKey');
  });

  it('explicit id field for folders is unchanged', () => {
    const result = generateFieldMapping('folders', ['id']);
    expect(result).toContain('id: item.id.primaryKey');
  });

  it('projectId field on tasks emits the containing project root task id', () => {
    const result = generateFieldMapping('tasks', ['projectId']);
    expect(result).toContain('item.containingProject.task.id.primaryKey');
  });

  it('projects field on folders emits root task ids', () => {
    const result = generateFieldMapping('folders', ['projects']);
    expect(result).toContain('item.projects.map(p => p.task.id.primaryKey)');
  });
});

// ============================================================
// generateFilterConditions - projectName filter (projects entity)
// ============================================================
describe('generateFilterConditions - projectName (projects)', () => {
  it('narrows projects by their own name when projectName is set', () => {
    const result = generateFilterConditions('projects', { projectName: 'Review' });
    // Must match the project's OWN name (case-insensitive partial), not a containing project.
    expect(result).toContain('item.name.toLowerCase()');
    expect(result).toContain('.includes("review")');
    expect(result).toContain('return false');
  });

  it('does not reference containingProject for projects entity', () => {
    const result = generateFilterConditions('projects', { projectName: 'Review' });
    expect(result).not.toContain('containingProject');
  });

  it('escapes projectName with quotes for projects entity', () => {
    const result = generateFilterConditions('projects', { projectName: 'a"b' });
    expect(result).toContain('a\\"b');
  });

  it('still filters tasks by containing project name', () => {
    const result = generateFilterConditions('tasks', { projectName: 'devices' });
    expect(result).toContain('item.containingProject');
    expect(result).toContain('devices');
  });
});

// ============================================================
// generateFieldMapping - sequential field
// ============================================================
describe('generateFieldMapping - sequential field', () => {
  it('includes sequential mapping for projects when requested', () => {
    const result = generateFieldMapping('projects', ['id', 'name', 'sequential']);
    expect(result).toContain('sequential:');
    expect(result).toContain('item.sequential');
    // Coerced to a real boolean so undefined never leaks through.
    expect(result).toContain('Boolean(item.sequential)');
  });

  it('includes sequential mapping for tasks when requested', () => {
    const result = generateFieldMapping('tasks', ['id', 'name', 'sequential']);
    expect(result).toContain('sequential:');
    expect(result).toContain('Boolean(item.sequential)');
  });
});

// ============================================================
// formatProjects - sequential display
// ============================================================
describe('formatProjects - sequential display', () => {
  it('shows [sequential] when sequential is true', () => {
    const result = formatProjects([
      { name: 'Seq Project', status: 'Active', sequential: true },
    ]);
    expect(result).toContain('[sequential]');
  });

  it('shows [parallel] when sequential is false', () => {
    const result = formatProjects([
      { name: 'Par Project', status: 'Active', sequential: false },
    ]);
    expect(result).toContain('[parallel]');
  });

  it('omits sequencing marker when sequential is absent', () => {
    const result = formatProjects([
      { name: 'Plain Project', status: 'Active' },
    ]);
    expect(result).not.toContain('[sequential]');
    expect(result).not.toContain('[parallel]');
  });
});

// ============================================================
// formatTasks - sequential display
// ============================================================
describe('formatTasks - sequential display', () => {
  it('shows [sequential] for an action group that is sequential', () => {
    const result = formatTasks([
      { name: 'Seq Group', id: 'g1', hasChildren: true, childIds: ['c1'], sequential: true },
    ]);
    expect(result).toContain('[sequential]');
  });

  it('does NOT show sequencing marker for a leaf task without children', () => {
    const result = formatTasks([
      { name: 'Leaf', id: 'l1', hasChildren: false, sequential: false },
    ]);
    expect(result).not.toContain('[sequential]');
    expect(result).not.toContain('[parallel]');
  });
});

describe('formatTasks - group settings when hasChildren is not requested (#95)', () => {
  it('shows sequencing when hasChildren was not requested', () => {
    expect(formatTasks([{ name: 'Group', id: 'g1', sequential: true }])).toContain('[sequential]');
    expect(formatTasks([{ name: 'Group', id: 'g1', sequential: false }])).toContain('[parallel]');
  });

  it('shows "Complete with last action" either way for a possible group', () => {
    expect(formatTasks([{ name: 'G', id: 'g1', completedByChildren: true }])).toContain('[complete with last action]');
    expect(formatTasks([{ name: 'G', id: 'g1', hasChildren: true, completedByChildren: false }]))
      .toContain('[not complete with last action]');
  });

  it('hides both for a task known to have no children', () => {
    const result = formatTasks([{ name: 'Leaf', id: 'l1', hasChildren: false, sequential: true, completedByChildren: true }]);
    expect(result).not.toContain('[sequential]');
    expect(result).not.toContain('complete with last action');
  });

  it('renders nothing for "Complete with last action" when it was not requested', () => {
    expect(formatTasks([{ name: 'Plain', id: 't1' }])).not.toContain('complete with last action');
  });
});

describe('formatProjects - single-action lists and "Complete with last action"', () => {
  it('names a single-action list in place of its sequencing', () => {
    const result = formatProjects([{ name: 'Errands', containsSingletonActions: true, sequential: false }]);
    expect(result).toContain('[single-action list]');
    expect(result).not.toContain('[parallel]');
  });

  it('keeps sequencing for an ordinary project', () => {
    const result = formatProjects([{ name: 'Launch', containsSingletonActions: false, sequential: true }]);
    expect(result).toContain('[sequential]');
    expect(result).not.toContain('single-action list');
  });

  it('renders a requested false even without sequential', () => {
    expect(formatProjects([{ name: 'Launch', containsSingletonActions: false }])).toContain('[not a single-action list]');
  });

  it('shows "Complete with last action" for an ordinary project', () => {
    expect(formatProjects([{ name: 'Launch', completedByChildren: true }])).toContain('[complete with last action]');
    expect(formatProjects([{ name: 'Launch', completedByChildren: false }])).toContain('[not complete with last action]');
  });

  it('leaves "Complete with last action" out for a single-action list, where it never applies', () => {
    const result = formatProjects([{ name: 'Errands', containsSingletonActions: true, completedByChildren: true }]);
    expect(result).toContain('[single-action list]');
    expect(result).not.toContain('complete with last action');
  });

  it('renders neither when they were not requested', () => {
    const result = formatProjects([{ name: 'Plain' }]);
    expect(result).not.toContain('single-action list');
    expect(result).not.toContain('complete with last action');
  });
});

describe('formatTasks - dropDate display', () => {
  it('shows dropDate when present', () => {
    const result = formatTasks([
      { name: 'Abandoned task', id: 't1', dropDate: '2026-04-20T12:00:00.000Z' },
    ]);
    expect(result).toContain('[dropped: 2026-04-20]');
  });

  it('does NOT show dropped section when dropDate is absent', () => {
    const result = formatTasks([
      { name: 'Plain task', id: 't1' },
    ]);
    expect(result).not.toContain('[dropped');
  });
});

// ============================================================
// Result-format overhead fixes (#106)
// ============================================================
describe('formatProjects - status guard (#106)', () => {
  it('renders nothing for status when the field was not requested', () => {
    // Without the guard, `undefined !== 'Active'` rendered a literal
    // "[undefined]" on every row — 49 times in one live 49-project query.
    const result = formatProjects([{ name: 'Barochory', id: 'p1' }]);
    expect(result).not.toContain('undefined');
    expect(result).toBe('P: Barochory [p1]');
  });

  it('still renders a real non-Active status', () => {
    const result = formatProjects([{ name: 'Paused', id: 'p2', status: 'OnHold' }]);
    expect(result).toContain('[OnHold]');
  });

  it('still suppresses the default Active status', () => {
    const result = formatProjects([{ name: 'Running', id: 'p3', status: 'Active' }]);
    expect(result).not.toContain('[Active]');
  });
});

describe('generateQueryScript - container-dropped projects', () => {
  const { generateQueryScript } = primitives;

  it('rejects projects whose containing folder is dropped or under a dropped folder', () => {
    const script = generateQueryScript({ entity: 'projects', filters: {} });
    // Set seeded by walking DOWN from every folder whose OWN status is Dropped.
    expect(script).toContain('Folder.Status.Dropped');
    expect(script).toContain('collectDescendantFolderIds(flattenedFolders');
    expect(script).toMatch(/_droppedFolderIds\.has\(\s*project\.parentFolder\.id\.primaryKey\s*\)/);
    expect(script).toContain('isInDroppedFolder(item)');
  });

  it('does NOT rely on an upward folder.parentFolder walk (unreliable when flattened)', () => {
    const script = generateQueryScript({ entity: 'projects', filters: {} });
    expect(script).not.toContain('isAncestorFolderDropped');
    expect(script).not.toMatch(/folder\s*=\s*folder\.parentFolder/);
  });

  it('applies the same exclusion to a folders query', () => {
    const script = generateQueryScript({ entity: 'folders', filters: {} });
    expect(script).toMatch(/_droppedFolderIds\.has\(item\.id\.primaryKey\)/);
  });
});

describe('formatQueryResults - no argument echo (#106)', () => {
  it('opens with a bare count line, not a markdown header', () => {
    const output = formatQueryResults([{ name: 'Task', id: 't1' }], 'tasks');
    expect(output.startsWith('1 tasks:\n')).toBe(true);
    expect(output).not.toContain('## Query Results');
  });

  it('never restates the caller filters', () => {
    const output = formatQueryResults([{ name: 'Task', id: 't1' }], 'tasks');
    expect(output).not.toContain('Filters applied');
  });

  it('keeps the empty-result message', () => {
    expect(formatQueryResults([], 'projects')).toBe(
      'No projects found matching the specified criteria.'
    );
  });
});

// ============================================================
// validateFields - allowlist per entity
// ============================================================
describe('validateFields', () => {
  it('returns no invalid fields when fields is undefined', () => {
    expect(validateFields('tasks', undefined)).toEqual([]);
  });

  it('returns no invalid fields when all requested task fields are known', () => {
    expect(validateFields('tasks', ['id', 'name', 'dueDate', 'tagNames', 'repetitionMethod', 'isPastOccurrence'])).toEqual([]);
  });

  it('flags a single unknown field', () => {
    expect(validateFields('tasks', ['id', 'bogusField'])).toEqual(['bogusField']);
  });

  it('flags multiple unknown fields', () => {
    expect(validateFields('tasks', ['nope', 'alsoNope'])).toEqual(['nope', 'alsoNope']);
  });

  it('accepts the modified/added date aliases', () => {
    expect(validateFields('tasks', ['modified', 'added'])).toEqual([]);
  });

  it('validates against the projects field set', () => {
    expect(validateFields('projects', ['folderName', 'reviewInterval', 'tagNames', 'flagged', 'isPastOccurrence'])).toEqual([]);
  });

  it('flags a task-only field when queried against projects', () => {
    expect(validateFields('projects', ['plannedDate'])).toEqual(['plannedDate']);
  });

  it('validates against the folders field set', () => {
    expect(validateFields('folders', ['path', 'projectCount', 'parentFolderID', 'status'])).toEqual([]);
  });
});

// ============================================================
// queryOmnifocus (primitive) - fields validation applies to every caller,
// not just the query_omnifocus tool handler. Resources (project.ts, flagged.ts,
// inbox.ts, today.ts) call this primitive directly with their own hardcoded
// `fields` arrays, bypassing any check that lived only in the tool handler.
// ============================================================
describe('queryOmnifocus - fields validation applies to direct callers', () => {
  it('rejects an invalid field before generating or running any script', async () => {
    // No OmniFocus/osascript involved: an invalid field must short-circuit
    // before generateQueryScript / executeOmniFocusScript are ever reached,
    // which is what makes this safely testable without a live OmniFocus.
    const result = await queryOmnifocus({ entity: 'tasks', fields: ['bogusField'] });
    expect(result.success).toBe(false);
    expect(result.error).toContain('bogusField');
  });

  it('names the valid fields for the entity in the error', async () => {
    const result = await queryOmnifocus({ entity: 'projects', fields: ['nope'] });
    expect(result.success).toBe(false);
    expect(result.error).toContain('folderName');
  });
});

describe('past-occurrence marking (#124)', () => {
  it('labels a completed repeat occurrence so it does not read as a duplicate', () => {
    const out = formatTasks([
      { name: 'Morning routine', id: 'abc.0', taskStatus: 'Completed', isPastOccurrence: true },
      { name: 'Morning routine', id: 'abc', taskStatus: 'DueSoon', isPastOccurrence: false },
    ]);
    const [hist, live] = out.split('\n');
    expect(hist).toContain('past occurrence');
    expect(live).not.toContain('past occurrence');
  });

  it('labels past project occurrences too', () => {
    const out = formatProjects([{ name: 'Daily review', id: 'p.116.43', isPastOccurrence: true }]);
    expect(out).toContain('past occurrence');
  });

  it('says nothing when the field was not requested', () => {
    expect(formatTasks([{ name: 'x', id: 'y' }])).not.toContain('past occurrence');
  });
});

describe('sortBy is a closed set (script injection)', () => {
  const { generateQueryScript } = primitives;

  it('rejects anything but a known key at the schema', async () => {
    const { schema } = await import('../definitions/queryOmnifocus.js');
    const attack = 'name; URL.fetch("https://example.invalid"); a.name';
    expect(schema.safeParse({ entity: 'tasks', sortBy: attack }).success).toBe(false);
    expect(schema.safeParse({ entity: 'tasks', sortBy: 'nam' }).success).toBe(false);
    expect(schema.safeParse({ entity: 'tasks', sortBy: 'modificationDate' }).success).toBe(true);
  });

  it('refuses an unknown key from a direct caller instead of splicing it into the script', () => {
    expect(() =>
      generateQueryScript({ entity: 'tasks', sortBy: 'name; URL.fetch("x")' } as any)
    ).toThrow(/Invalid sortBy/);
  });

  it('sorts on the real OmniJS property, not the output field name', () => {
    expect(generateQueryScript({ entity: 'tasks', sortBy: 'modificationDate' })).toContain('item.modified');
    expect(generateQueryScript({ entity: 'tasks', sortBy: 'creationDate' })).toContain('item.added');
    const proj = generateQueryScript({ entity: 'projects', sortBy: 'modificationDate' });
    expect(proj).toContain('item.task ? item.task.modified');
    expect(proj).not.toMatch(/a\.modificationDate/);
  });

  it('ranks taskStatus by urgency rather than comparing enum objects', () => {
    const script = generateQueryScript({ entity: 'tasks', sortBy: 'taskStatus' });
    expect(script).toContain('[Task.Status.Overdue]: 0');
    expect(script).toContain('[Task.Status.Dropped]: 6');
  });
});

describe('limit validation', () => {
  it('rejects negative and fractional limits (a negative limit silently dropped results)', async () => {
    const { schema } = await import('../definitions/queryOmnifocus.js');
    expect(schema.safeParse({ entity: 'tasks', limit: -3 }).success).toBe(false);
    expect(schema.safeParse({ entity: 'tasks', limit: 2.5 }).success).toBe(false);
    expect(schema.safeParse({ entity: 'tasks', limit: 0 }).success).toBe(true);
  });
});

describe('forward *Within filters cut off at the end of the day', () => {
  // Execute the embedded helper rather than string-match it: the bug was a
  // cutoff of "now", which made dueWithin: 0 ("today") miss tasks due later today.
  const script = primitives.generateQueryScript({ entity: 'tasks', filters: { dueWithin: 0 } });
  const src = script.match(/function checkDateFilter\(itemDate, daysFromNow\) \{[\s\S]*?\n      \}/)![0];
  const checkDateFilter = new Function(`${src}; return checkDateFilter;`)() as (d: Date, n: number) => boolean;
  const at = (dayOffset: number, h: number, m = 0) => {
    const d = new Date();
    d.setDate(d.getDate() + dayOffset);
    d.setHours(h, m, 0, 0);
    return d;
  };

  it('includes something due late tonight for dueWithin: 0', () => {
    expect(checkDateFilter(at(0, 23, 59), 0)).toBe(true);
  });

  it('excludes tomorrow for dueWithin: 0, includes all of tomorrow for 1', () => {
    expect(checkDateFilter(at(1, 0, 1), 0)).toBe(false);
    expect(checkDateFilter(at(1, 23, 59), 1)).toBe(true);
    expect(checkDateFilter(at(2, 0, 1), 1)).toBe(false);
  });

  it('still includes overdue items (no lower bound)', () => {
    expect(checkDateFilter(at(-10, 9), 0)).toBe(true);
  });
});

describe('filters that do not apply to the entity are refused, not ignored', () => {
  const { validateFilters, generateQueryScript } = primitives;

  it.each([
    ['projects', { isRepeating: true }, null],
    ['projects', { taskName: 'x' }, /taskName/],
    ['projects', { plannedOn: 0 }, /plannedOn/],
    ['projects', { inbox: true }, /inbox/],
    ['tasks', { reviewDue: true }, /reviewDue/],
    ['folders', { flagged: true }, /flagged/],
    ['folders', { folderName: 'Work', status: ['Active'] }, null],
  ] as const)('%s with %j', (entity, filters, expected) => {
    const err = validateFilters(entity, filters as any);
    if (expected === null) expect(err).toBeNull();
    else {
      expect(err).toMatch(expected);
      expect(err).toContain(`Filters for ${entity}:`);
    }
  });

  it('checks status values against the entity', () => {
    expect(validateFilters('tasks', { status: ['Active'] })).toMatch(/not valid for tasks: Active/);
    expect(validateFilters('projects', { status: ['Next'] })).toMatch(/not valid for projects: Next/);
    expect(validateFilters('folders', { status: ['OnHold'] })).toMatch(/not valid for folders: OnHold/);
    expect(validateFilters('projects', { status: ['OnHold'] })).toBeNull();
  });

  it('ignores filter keys whose value is undefined', () => {
    expect(validateFilters('folders', { flagged: undefined, status: ['Active'] })).toBeNull();
  });

  it('refuses before running any script', async () => {
    const r = await queryOmnifocus({ entity: 'projects', filters: { taskName: 'x' } });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/not applicable to projects: taskName/);
  });

  it('applies isRepeating to projects', () => {
    const script = generateQueryScript({ entity: 'projects', filters: { isRepeating: true } });
    expect(script).toContain('if (item.repetitionRule === null) return false;');
  });

  it('applies folder filters to folders', () => {
    const script = generateQueryScript({ entity: 'folders', filters: { folderName: 'Work', status: ['Dropped'] } });
    expect(script).toContain('if (!_folderIdSet.has(item.id.primaryKey)) return false;');
    expect(script).toContain('folderStatusMap[item.status] === "Dropped"');
  });
});

// ============================================================
// generateTaskCandidates - where a task query starts
// ============================================================
describe('generateTaskCandidates', () => {
  const { generateTaskCandidates, generateQueryScript } = primitives;

  // OmniJS collections are array-like but not Arrays — concat on one appends
  // the whole collection as a single element — so the fakes aren't either.
  const collection = <T,>(items: T[]) => ({
    length: items.length,
    forEach: (fn: (x: T) => void) => items.forEach(fn),
  });

  type FakeTask = { id: { primaryKey: string }; name: string; flattenedTasks: ReturnType<typeof collection> };
  const task = (id: string, children: FakeTask[] = []): FakeTask => {
    const flattened: FakeTask[] = [];
    const walk = (cs: FakeTask[]) => cs.forEach(c => { flattened.push(c); walk(c.children); });
    walk(children);
    return Object.assign({ id: { primaryKey: id }, name: id, flattenedTasks: collection(flattened) }, { children });
  };

  // A small database: two projects (each a root task plus children), an inbox
  // with a subtask, and tags — two of them sharing a name, as nested tags can.
  const sub = task('a1-sub');
  const work = { id: { primaryKey: 'pWork' }, name: 'Work Stuff', parentFolder: { id: { primaryKey: 'fWork' } }, task: task('rWork'), flattenedTasks: collection([task('a1', [sub]), sub, task('a2')]) };
  const inboxZero = { id: { primaryKey: 'pZero' }, name: 'Inbox Zero', parentFolder: null, task: task('rZero'), flattenedTasks: collection([task('z1')]) };
  const projects = [work, inboxZero];
  const inboxSub = task('i1-sub');
  const inboxTop = [task('i1', [inboxSub]), task('i2')];
  const [t1, t2, t3] = [task('t1'), task('t2'), task('t3')];
  const tags = [
    { name: 'Waiting', remainingTasks: collection([t1, t2]) },
    { name: 'Waiting', remainingTasks: collection([t2]) },
    { name: 'Started', remainingTasks: collection([t2, t3]) },
    { name: 'Other "quoted"', remainingTasks: collection([t3]) },
  ];
  const everything = collection([t1, t2, t3]);

  function candidates(filters: any, includeCompleted = false): string[] | 'flattenedTasks' {
    const src = generateTaskCandidates(filters, includeCompleted);
    const globals = {
      Project: { byIdentifier: (id: string) => projects.find(p => p.id.primaryKey === id) ?? null },
      Task: {
        byIdentifier: (id: string) => {
          const p = projects.find(p => p.task.id.primaryKey === id);
          if (p) return Object.assign({}, p.task, { project: p });
          const known = [t1, t2, t3, ...inboxTop, inboxSub];
          return known.find(t => t.id.primaryKey === id) ?? null;
        },
      },
      flattenedTags: collection(tags),
      flattenedProjects: collection(projects),
      inbox: collection(inboxTop),
      flattenedTasks: everything,
      // Built by generateQueryScript from folderId/folderName before the call.
      _folderIdSet: new Set(['fWork', 'fWorkChild']),
    };
    const run = new Function(...Object.keys(globals), `${src}; return _taskCandidates();`);
    const result = run(...Object.values(globals));
    if (result === everything) return 'flattenedTasks';
    return result.map((t: FakeTask) => t.id.primaryKey);
  }

  it('walks every task when no filter narrows the set', () => {
    expect(candidates({})).toBe('flattenedTasks');
    expect(candidates({ taskName: 'x', flagged: true, plannedOn: 0 })).toBe('flattenedTasks');
    expect(candidates({ inbox: false })).toBe('flattenedTasks');
  });

  it('looks up taskId directly, ahead of every other narrowing', () => {
    expect(candidates({ taskId: 'i1-sub' })).toEqual(['i1-sub']);
    expect(candidates({ taskId: 't2', tags: ['Waiting'], projectId: 'pWork' })).toEqual(['t2']);
    expect(candidates({ taskId: 'rWork' })).toEqual(['rWork']);
    expect(candidates({ taskId: 'nope' })).toEqual([]);
  });

  it('starts from the project for projectId, root task included', () => {
    expect(candidates({ projectId: 'pWork' })).toEqual(['rWork', 'a1', 'a1-sub', 'a2']);
  });

  it('resolves projectId given as the root task id', () => {
    expect(candidates({ projectId: 'rWork' })).toEqual(['rWork', 'a1', 'a1-sub', 'a2']);
  });

  it('returns nothing for an unknown projectId', () => {
    expect(candidates({ projectId: 'nope' })).toEqual([]);
  });

  it('starts from the inbox, subtasks included, for inbox: true', () => {
    expect(candidates({ inbox: true })).toEqual(['i1', 'i1-sub', 'i2']);
  });

  it('unions remaining tasks across every tag with a requested name, once each', () => {
    expect(candidates({ tags: ['Waiting'] })).toEqual(['t1', 't2']);
    expect(candidates({ tags: ['Waiting', 'Started'] })).toEqual(['t1', 't2', 't3']);
    expect(candidates({ tags: ['Missing'] })).toEqual([]);
  });

  it('escapes tag names', () => {
    expect(candidates({ tags: ['Other "quoted"'] })).toEqual(['t3']);
  });

  it('walks every task for tags when completed tasks are wanted', () => {
    // remainingTasks omits completed/dropped, so it would lose matches.
    expect(candidates({ tags: ['Waiting'] }, true)).toBe('flattenedTasks');
  });

  it('starts from the projects in the folder set for folderId/folderName', () => {
    expect(candidates({ folderId: 'fWork' })).toEqual(['rWork', 'a1', 'a1-sub', 'a2']);
    expect(candidates({ folderName: 'work' })).toEqual(['rWork', 'a1', 'a1-sub', 'a2']);
  });

  it('prefers tags over folder', () => {
    expect(candidates({ tags: ['Started'], folderId: 'fWork' })).toEqual(['t2', 't3']);
  });

  it('builds the folder set before choosing candidates', () => {
    const script = generateQueryScript({ entity: 'tasks', filters: { folderId: 'fWork' } });
    expect(script.indexOf('const _folderIdSet = new Set();')).toBeGreaterThan(-1);
    expect(script.indexOf('const _folderIdSet = new Set();')).toBeLessThan(script.indexOf('items = _taskCandidates();'));
  });

  it('starts from matching projects for projectName', () => {
    expect(candidates({ projectName: 'WORK' })).toEqual(['rWork', 'a1', 'a1-sub', 'a2']);
  });

  it('adds inbox tasks for projectName "inbox", alongside projects that match it', () => {
    expect(candidates({ projectName: 'inbox' })).toEqual(['rZero', 'z1', 'i1', 'i1-sub', 'i2']);
  });

  it('prefers projectId over the other narrowings', () => {
    expect(candidates({ projectId: 'pZero', tags: ['Waiting'], inbox: true })).toEqual(['rZero', 'z1']);
  });

  it('is used by task queries only', () => {
    expect(generateQueryScript({ entity: 'tasks', filters: { tags: ['Waiting'] } })).toContain('items = _taskCandidates();');
    expect(generateQueryScript({ entity: 'projects', filters: {} })).not.toContain('function _taskCandidates');
  });
});
