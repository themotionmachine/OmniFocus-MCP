import { describe, it, expect, vi } from 'vitest';
import { generateAppleScript, verifyPersistedWithRetries } from './addOmniFocusTask.js';

describe('addOmniFocusTask generateAppleScript', () => {
  it('creates inbox task when no project specified', () => {
    const script = generateAppleScript({ name: 'Buy milk' });
    expect(script).toContain('make new inbox task with properties {name:"Buy milk"}');
  });

  it('creates task in project when bare projectName specified', () => {
    const script = generateAppleScript({
      name: 'Write tests',
      projectName: 'Development',
    });
    // generateProjectLookupScript renders single-component lookups via `whose name is`
    expect(script).toContain('first flattened project whose name is "Development"');
    expect(script).toContain('make new task with properties {name:"Write tests"}');
    expect(script).toContain('at end of tasks of targetProject');
  });

  it('resolves folder-path projectName via folder ancestry walk', () => {
    const script = generateAppleScript({
      name: 'Task in nested project',
      projectName: 'Work/Engineering/Backend',
    });
    // generateProjectLookupScript splits on '/', iterates flattened projects,
    // and verifies folder ancestry walks up matching each path component
    expect(script).toContain('set folderPath to {"Work", "Engineering"}');
    expect(script).toContain('if (name of aProject as string) = "Backend" then');
    expect(script).toContain('repeat with i from (count of folderPath) to 1 by -1');
    expect(script).toContain('at end of tasks of targetProject');
  });

  it('escapes quotes in folder-path components', () => {
    const script = generateAppleScript({
      name: 'Quoted',
      projectName: 'Quotes "are" hard/My Project',
    });
    // AppleScript escapes embedded quotes by doubling — verify both components
    // are escaped via the same helper editItem uses
    expect(script).toContain('set folderPath to');
    expect(script).toContain('Quotes \\"are\\" hard');
  });

  it('preserves newlines in note via linefeed concatenation', () => {
    const script = generateAppleScript({
      name: 'A task',
      note: 'Line 1\nLine 2\nLine 3',
    });
    expect(script).toContain(
      'set note of newTask to "Line 1" & linefeed & "Line 2" & linefeed & "Line 3"'
    );
  });

  it('resolves project by id when projectId specified', () => {
    const script = generateAppleScript({
      name: 'Task by id',
      projectId: 'abc123',
    });
    expect(script).toContain('first flattened project where id = "abc123"');
    expect(script).toContain('at end of tasks of targetProject');
    expect(script).toContain('Project not found: id abc123');
  });

  it('prefers projectId over projectName when both are supplied', () => {
    const script = generateAppleScript({
      name: 'Disambiguated task',
      projectId: 'xyz789',
      projectName: 'Ambiguous Name',
    });
    // The runtime guard is what enforces precedence: the projectId check sits in the
    // if-branch and runs first; the projectName check sits in the else-if and is
    // unreachable when projectId is non-empty. Both branches render in the script text
    // (one would be unused), so the test asserts structure + ordering rather than absence.
    expect(script).toContain('if "xyz789" is not "" then');
    expect(script).toContain('else if "Ambiguous Name" is not "" then');
    expect(script.indexOf('if "xyz789" is not "" then'))
      .toBeLessThan(script.indexOf('else if "Ambiguous Name" is not "" then'));
    expect(script.indexOf('first flattened project where id = "xyz789"'))
      .toBeLessThan(script.indexOf('first flattened project whose name is "Ambiguous Name"'));
  });

  it('parent-within-project constraint compares by id of containing project', () => {
    const script = generateAppleScript({
      name: 'Child task',
      projectId: 'proj-1',
      parentTaskId: 'task-99',
    });
    // The constraint compares container-project id against the resolved targetProject id,
    // not against the projectName text (which may be unset when only projectId is given).
    expect(script).toContain('(id of pproj as string) is not equal to (id of targetProject as string)');
  });
});

describe('verifyPersistedWithRetries (issue #57 persistence guard)', () => {
  const noSleep = () => Promise.resolve();

  it('returns true on the first successful probe without sleeping', async () => {
    const probe = vi.fn().mockResolvedValue(true);
    const sleepFn = vi.fn(noSleep);
    const ok = await verifyPersistedWithRetries(probe, { sleepFn });
    expect(ok).toBe(true);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(sleepFn).not.toHaveBeenCalled();
  });

  it('retries until a later probe succeeds, then stops', async () => {
    const probe = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const ok = await verifyPersistedWithRetries(probe, {
      delaysMs: [0, 10, 20, 40],
      sleepFn: noSleep,
    });
    expect(ok).toBe(true);
    expect(probe).toHaveBeenCalledTimes(3);
  });

  it('returns false when the task never becomes resolvable', async () => {
    const probe = vi.fn().mockResolvedValue(false);
    const ok = await verifyPersistedWithRetries(probe, {
      delaysMs: [0, 10, 20],
      sleepFn: noSleep,
    });
    expect(ok).toBe(false);
    expect(probe).toHaveBeenCalledTimes(3);
  });
});

describe('addOmniFocusTask placement under an inbox parent', () => {
  it('counts a container of class "inbox task" as a parent, like "task"', () => {
    const script = generateAppleScript({ name: 'Child', parentTaskId: 'inboxParent1' });
    expect(script).toContain('else if cclass is "task" or cclass is "inbox task" then');
    // The container must still be the requested parent to count as one.
    expect(script).toContain('if ctrId is equal to parentId then');
  });
});
