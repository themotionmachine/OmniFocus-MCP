import { describe, it, expect } from 'vitest';
import { generateAppleScript, cleanScriptError, EditItemParams } from './editItem.js';

function makeParams(overrides: Partial<EditItemParams>): EditItemParams {
  return { itemType: 'task', name: 'Test Task', ...overrides };
}

describe('editItem generateAppleScript', () => {
  describe('newProjectName — move task between projects', () => {
    it('generates move to a named project', () => {
      const script = generateAppleScript(makeParams({
        newProjectName: 'Marketing',
      }));
      expect(script).toContain('move foundItem to end of tasks of destProject');
      expect(script).toContain('first flattened project whose name is "Marketing"');
      expect(script).toContain('project (moved to Marketing)');
    });

    it('generates move to inbox when newProjectName is empty string', () => {
      const script = generateAppleScript(makeParams({
        newProjectName: '',
      }));
      expect(script).toContain('set assigned container of foundItem to missing value');
      expect(script).toContain('project (moved to inbox)');
      expect(script).not.toContain('move foundItem to end of tasks of destProject');
    });

    it('generates move to inbox when newProjectName is "inbox"', () => {
      const script = generateAppleScript(makeParams({
        newProjectName: 'inbox',
      }));
      expect(script).toContain('set assigned container of foundItem to missing value');
      expect(script).toContain('project (moved to inbox)');
    });

    it('generates move to inbox case-insensitively', () => {
      const script = generateAppleScript(makeParams({
        newProjectName: 'Inbox',
      }));
      expect(script).toContain('set assigned container of foundItem to missing value');
    });

    it('escapes special characters in project name', () => {
      const script = generateAppleScript(makeParams({
        newProjectName: 'My "Project"',
      }));
      expect(script).toContain('My \\"Project\\"');
    });

    it('generates folder-qualified project lookup for path', () => {
      const script = generateAppleScript(makeParams({
        newProjectName: 'Work/Community Outreach',
      }));
      expect(script).toContain('move foundItem to end of tasks of destProject');
      expect(script).toContain('"Community Outreach"');
      expect(script).toContain('folderPath');
      expect(script).toContain('"Work"');
      expect(script).toContain('container of aProject');
    });

    it('generates nested folder-qualified project lookup', () => {
      const script = generateAppleScript(makeParams({
        newProjectName: 'Personal/Committees/Community Outreach',
      }));
      expect(script).toContain('"Personal"');
      expect(script).toContain('"Committees"');
      expect(script).toContain('"Community Outreach"');
      expect(script).toContain('folderPath');
    });

    it('does not generate project move for project itemType', () => {
      const script = generateAppleScript({
        itemType: 'project',
        name: 'Test Project',
        newProjectName: 'Other',
      });
      // newProjectName is task-specific, should not appear for projects
      expect(script).not.toContain('move foundItem to end of tasks of destProject');
    });
  });

  describe('newStatus — task status changes', () => {
    it('uses mark dropped for dropped status', () => {
      const script = generateAppleScript(makeParams({
        newStatus: 'dropped',
      }));
      expect(script).toContain('mark dropped foundItem');
      expect(script).not.toContain('set dropped of foundItem to true');
    });

    it('uses mark incomplete for incomplete status', () => {
      const script = generateAppleScript(makeParams({
        newStatus: 'incomplete',
      }));
      expect(script).toContain('mark incomplete foundItem');
      expect(script).not.toContain('set completed of foundItem to false');
      expect(script).not.toContain('set dropped of foundItem to false');
    });

    it('uses mark complete for completed status', () => {
      const script = generateAppleScript(makeParams({
        newStatus: 'completed',
      }));
      expect(script).toContain('mark complete foundItem');
    });

    it('generates skip logic for repeating tasks', () => {
      const script = generateAppleScript(makeParams({
        newStatus: 'skipped',
      }));
      // Should check for repetition rule first
      expect(script).toContain('repetition rule of foundItem is missing value');
      // Should error on non-repeating tasks
      expect(script).toContain('Cannot skip a non-repeating task');
      // Should complete the task to fire the next repeat
      expect(script).toContain('mark complete foundItem');
      // Should drop the completed instance
      expect(script).toContain('set dropped of');
    });
  });

  describe('newFolderName — project folder move with paths', () => {
    it('generates folder path lookup for nested path', () => {
      const script = generateAppleScript({
        itemType: 'project',
        name: 'Test Project',
        newFolderName: 'Work/Engineering',
      });
      expect(script).toContain('pathComponents');
      expect(script).toContain('"Work"');
      expect(script).toContain('"Engineering"');
      expect(script).toContain('move {foundItem} to end of projects of destFolder');
    });

    it('generates simple folder lookup for single name', () => {
      const script = generateAppleScript({
        itemType: 'project',
        name: 'Test Project',
        newFolderName: 'Work',
      });
      expect(script).toContain('first flattened folder where name = "Work"');
      expect(script).toContain('move {foundItem} to end of projects of destFolder');
    });
  });

  describe('tag operations', () => {
    it('generates tag add script', () => {
      const script = generateAppleScript(makeParams({
        addTags: ['urgent', 'review'],
      }));
      expect(script).toContain('"urgent"');
      expect(script).toContain('"review"');
      expect(script).toContain('add tagObj to tags of foundItem');
    });

    it('generates tag remove script', () => {
      const script = generateAppleScript(makeParams({
        removeTags: ['old-tag'],
      }));
      expect(script).toContain('"old-tag"');
      expect(script).toContain('remove tagObj from tags of foundItem');
    });

    it('generates tag replace script', () => {
      const script = generateAppleScript(makeParams({
        replaceTags: ['new-tag'],
      }));
      expect(script).toContain('"new-tag"');
      expect(script).toContain('remove existingTag from tags of foundItem');
      expect(script).toContain('add tagObj to tags of foundItem');
    });

    // Regression: #64 — addTags on a project was a silent no-op because tag
    // handling was nested inside the task-only block.
    it('generates tag add script for projects', () => {
      const script = generateAppleScript({
        itemType: 'project',
        name: 'Sample Project',
        addTags: ['zzTestTag'],
      });
      expect(script).toContain('"zzTestTag"');
      expect(script).toContain('add tagObj to tags of foundItem');
    });

    it('generates tag remove script for projects', () => {
      const script = generateAppleScript({
        itemType: 'project',
        name: 'Sample Project',
        removeTags: ['old-tag'],
      });
      expect(script).toContain('"old-tag"');
      expect(script).toContain('remove tagObj from tags of foundItem');
    });

    it('generates tag replace script for projects', () => {
      const script = generateAppleScript({
        itemType: 'project',
        name: 'Sample Project',
        replaceTags: ['new-tag'],
      });
      expect(script).toContain('"new-tag"');
      expect(script).toContain('remove existingTag from tags of foundItem');
    });
  });

  describe('item lookup', () => {
    it('returns error when neither id nor name provided', () => {
      const script = generateAppleScript({
        itemType: 'task',
      });
      expect(script).toContain('success');
      expect(script).toContain('false');
      expect(script).toContain('Either id or name must be provided');
    });

    it('searches by id when provided', () => {
      const script = generateAppleScript(makeParams({
        id: 'abc123',
      }));
      expect(script).toContain('first flattened task whose id is "abc123"');
    });

    it('searches by name when no id', () => {
      const script = generateAppleScript(makeParams({
        name: 'My Task',
      }));
      expect(script).toContain('first flattened task whose name is "My Task"');
    });

    it('uses whose clause for direct references', () => {
      const script = generateAppleScript(makeParams({
        id: 'test123',
      }));
      expect(script).toContain('first flattened task whose id is');
      expect(script).not.toContain('repeat with aTask');
    });
  });

  describe('common properties', () => {
    it('generates name update', () => {
      const script = generateAppleScript(makeParams({
        newName: 'Updated Name',
      }));
      expect(script).toContain('set name of foundItem to "Updated Name"');
    });

    it('generates note update', () => {
      const script = generateAppleScript(makeParams({
        newNote: 'A note',
      }));
      expect(script).toContain('set note of foundItem to "A note"');
    });

    it('preserves newlines in note via linefeed concatenation', () => {
      const script = generateAppleScript(makeParams({
        newNote: 'Line 1\nLine 2\nLine 3',
      }));
      expect(script).toContain(
        'set note of foundItem to "Line 1" & linefeed & "Line 2" & linefeed & "Line 3"'
      );
    });

    it('handles CRLF and bare CR line endings in note', () => {
      const script = generateAppleScript(makeParams({
        newNote: 'a\r\nb\rc',
      }));
      expect(script).toContain(
        'set note of foundItem to "a" & linefeed & "b" & linefeed & "c"'
      );
    });

    it('still escapes quotes alongside newlines in note', () => {
      const script = generateAppleScript(makeParams({
        newNote: 'He said "hi"\nthen left',
      }));
      expect(script).toContain(
        'set note of foundItem to "He said \\"hi\\"" & linefeed & "then left"'
      );
    });

    it('generates flagged update', () => {
      const script = generateAppleScript(makeParams({
        newFlagged: true,
      }));
      expect(script).toContain('set flagged of foundItem to true');
    });

    it('generates estimated minutes update', () => {
      const script = generateAppleScript(makeParams({
        newEstimatedMinutes: 30,
      }));
      expect(script).toContain('set estimated minutes of foundItem to 30');
    });
  });

  describe('project-specific fields', () => {
    it('generates sequential update', () => {
      const script = generateAppleScript({
        itemType: 'project',
        name: 'P',
        newSequential: true,
      });
      expect(script).toContain('set sequential of foundItem to true');
    });

    it('generates project status update for onHold', () => {
      const script = generateAppleScript({
        itemType: 'project',
        name: 'P',
        newProjectStatus: 'onHold',
      });
      expect(script).toContain('set status of foundItem to on hold status');
    });

    it('uses active status assignment for active project status', () => {
      const script = generateAppleScript({
        itemType: 'project',
        name: 'P',
        newProjectStatus: 'active',
      });
      expect(script).toContain('set status of foundItem to active status');
    });

    it('uses mark complete verb for completed project status', () => {
      const script = generateAppleScript({
        itemType: 'project',
        name: 'P',
        newProjectStatus: 'completed',
      });
      expect(script).toContain('mark complete foundItem');
      expect(script).not.toContain('set status of foundItem to done status');
    });

    it('uses mark dropped verb for dropped project status', () => {
      const script = generateAppleScript({
        itemType: 'project',
        name: 'P',
        newProjectStatus: 'dropped',
      });
      expect(script).toContain('mark dropped foundItem');
      expect(script).not.toContain('set status of foundItem to dropped status');
    });

    it('generates markReviewed script for projects', () => {
      const script = generateAppleScript({
        itemType: 'project',
        name: 'P',
        markReviewed: true,
      });
      expect(script).toContain('set last review date of foundItem to current date');
      expect(script).toContain('set next review date of foundItem to missing value');
      expect(script).toContain('marked reviewed');
    });

    it('does not generate markReviewed when false', () => {
      const script = generateAppleScript({
        itemType: 'project',
        name: 'P',
        markReviewed: false,
      });
      expect(script).not.toContain('last review date');
      expect(script).not.toContain('marked reviewed');
    });

    it('does not generate markReviewed for tasks', () => {
      const script = generateAppleScript({
        itemType: 'task',
        name: 'T',
        markReviewed: true,
      });
      expect(script).not.toContain('last review date');
      expect(script).not.toContain('marked reviewed');
    });
  });
});

describe('newParentTaskId / position (#138)', () => {
  it('emits the Omni Automation move after the #124 occurrence guard', () => {
    const script = generateAppleScript(makeParams({ id: 'T1', newParentTaskId: 'P9' }));
    const guard = script.indexOf('This is a completed occurrence');
    const move = script.indexOf('set _moveId to id of foundItem');
    expect(guard).toBeGreaterThan(-1);
    expect(move).toBeGreaterThan(guard);
    expect(script).toContain("Task.byIdentifier('P9')");
    expect(script).toContain('moveTasks([t],L)');
    expect(script).toContain('set end of changedProperties to _moveLabel');
  });

  it('keeps the guard unless allowPastOccurrence is passed', () => {
    const script = generateAppleScript(makeParams({ id: 'T1', position: 'end', allowPastOccurrence: true }));
    expect(script).not.toContain('This is a completed occurrence');
    expect(script).toContain('moveTasks([t],L)');
  });

  it('places a position-only reorder after a newProjectName move', () => {
    const script = generateAppleScript(makeParams({ id: 'T1', newProjectName: 'Work', position: 'beginning' }));
    expect(script.indexOf('set _moveId')).toBeGreaterThan(script.indexOf('move foundItem to end of tasks of destProject'));
  });

  it('refuses newParentTaskId together with newProjectName', () => {
    expect(() =>
      generateAppleScript(makeParams({ id: 'T1', newParentTaskId: 'P9', newProjectName: 'Work' }))
    ).toThrow(/not both/);
  });

  it.each([
    [{ newParentTaskId: 'P9' }],
    [{ newParentTaskId: '' }],
    [{ position: 'beginning' as const }],
  ])('refuses %o on a project', fields => {
    expect(() => generateAppleScript({ itemType: 'project', id: 'X', ...fields })).toThrow(/tasks only/);
  });

  it('strips the JS error class and source offset from an Omni Automation error', () => {
    // Observed live: a throw inside evaluate javascript arrives like this.
    expect(
      cleanScriptError('Error: move: cannot nest a task under itself or one of its own subtasks undefined:1:436')
    ).toBe('move: cannot nest a task under itself or one of its own subtasks');
    expect(cleanScriptError('Item not found')).toBe('Item not found');
  });

  it('emits no move when neither field is present', () => {
    expect(generateAppleScript(makeParams({ newName: 'x' }))).not.toContain('moveTasks');
  });
});

describe('newReviewInterval (#139)', () => {
  it('writes through Omni Automation, labelled as query_omnifocus will read it back', () => {
    const script = generateAppleScript({ itemType: 'project', id: 'P1', newReviewInterval: { steps: 2, unit: 'week' } });
    expect(script).toContain('set _reviewId to id of foundItem as string');
    expect(script).toContain("r.unit='weeks';p.reviewInterval=r;");
    expect(script).toContain('review interval (every 2 weeks)');
  });

  it('sets the interval before markReviewed, so the next review uses it', () => {
    const script = generateAppleScript({
      itemType: 'project',
      id: 'P1',
      markReviewed: true,
      newReviewInterval: { steps: 1, unit: 'month' },
    });
    expect(script.indexOf('set _reviewId')).toBeLessThan(script.indexOf('set last review date'));
    expect(script).toContain('review interval (every 1 month)');
  });

  it('runs after the #124 guard', () => {
    const script = generateAppleScript({ itemType: 'project', id: 'P1', newReviewInterval: { steps: 1, unit: 'day' } });
    expect(script.indexOf('set _reviewId')).toBeGreaterThan(script.indexOf('This is a completed occurrence'));
  });

  it('refuses newReviewInterval on a task', () => {
    expect(() => generateAppleScript(makeParams({ newReviewInterval: { steps: 1, unit: 'week' } }))).toThrow(
      /projects only/
    );
  });
});

describe('newCompletedByChildren ("Complete with last action")', () => {
  it('sets it on a task, an action group', () => {
    const script = generateAppleScript(makeParams({ id: 'T1', newCompletedByChildren: true }));
    expect(script).toContain('set completed by children of foundItem to true');
    expect(script).toContain('complete with last action (on)');
    expect(script).not.toContain('singleton action holder');
  });

  it('sets it on a project after checking it is not a single-action list', () => {
    const script = generateAppleScript({ itemType: 'project', id: 'P1', newCompletedByChildren: false });
    expect(script).toContain('set completed by children of foundItem to false');
    expect(script).toContain('complete with last action (off)');
    expect(script).toContain('if singleton action holder of foundItem then');
    expect(script).toContain('Complete with last action does not apply to a single-action list.');
  });

  it('refuses on a single-action list before any other change lands', () => {
    const script = generateAppleScript({ itemType: 'project', id: 'P1', newName: 'Renamed', newCompletedByChildren: true });
    const guard = script.indexOf('if singleton action holder of foundItem then');
    expect(guard).toBeGreaterThan(script.indexOf('This is a completed occurrence'));
    expect(guard).toBeLessThan(script.indexOf('set name of foundItem'));
  });

  it('emits nothing when not given', () => {
    const script = generateAppleScript({ itemType: 'project', id: 'P1', newName: 'x' });
    expect(script).not.toContain('completed by children');
    expect(script).not.toContain('singleton action holder');
  });
});
