import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Issue #162: when a step after `make new …` failed, the result was
 * success:false with no id, although the item existed. A caller that retried
 * created a duplicate.
 */
const run = vi.hoisted(() => vi.fn());
vi.mock('../../utils/scriptExecution.js', async importOriginal => ({
  ...(await importOriginal<object>()),
  runOsascriptFile: run,
}));

import { addOmniFocusTask, generateAppleScript as taskScript } from './addOmniFocusTask.js';
import { addProject, generateAppleScript as projectScript } from './addProject.js';
import { handler as addTaskHandler } from '../definitions/addOmniFocusTask.js';
import { handler as addProjectHandler } from '../definitions/addProject.js';
import { handler as batchHandler } from '../definitions/batchAddItems.js';

const repeat = { method: 'fixed', unit: 'week' } as const;
const NEEDS_47 = 'Error: repetition: setting a repeat requires OmniFocus 4.7 or later undefined:1:90';
const extra = {} as any;

/** The create script returns `payload`; every later probe finds the task. */
function scriptReturns(payload: object) {
  run.mockResolvedValue({ stdout: 'found', stderr: '' });
  run.mockResolvedValueOnce({ stdout: JSON.stringify(payload), stderr: '' });
}

beforeEach(() => run.mockReset());

describe.each([
  ['task', taskScript, 'taskId', 'newTask'],
  ['project', projectScript, 'projectId', 'newProject'],
])('%s script', (_kind, generate, idVar, itemVar) => {
  const script = generate({ name: 'X', note: 'n', dueDate: '2027-01-04', flagged: true, tags: ['t'], repeat });

  it('takes the id before any step that can fail', () => {
    const id = script.indexOf(`set ${idVar} to id of ${itemVar} as string`);
    expect(id).toBeGreaterThan(script.lastIndexOf(`set ${itemVar} to make new`));
    for (const later of [`set note of ${itemVar}`, `set due date of ${itemVar}`, `set flagged of ${itemVar}`, 'RepetitionRule']) {
      expect(script.indexOf(later), later).toBeGreaterThan(id);
    }
  });

  it('keeps going after a failed repeat, so tags are still added', () => {
    const caught = script.indexOf('set repeatError to repeatMessage');
    expect(caught).toBeGreaterThan(script.indexOf('RepetitionRule'));
    expect(script.indexOf('set theTag')).toBeGreaterThan(caught);
  });

  it('returns the id from the outer error handler', () => {
    const handler = script.slice(script.indexOf('on error errorMessage'));
    expect(handler).toContain(`if ${idVar} is not "" then`);
    expect(handler).toContain(`& ${idVar} &`);
    // Defined before the try, so the handler can read it when nothing was made.
    expect(script.indexOf(`set ${idVar} to ""`)).toBeLessThan(script.indexOf('tell application "OmniFocus"'));
  });
});

describe('results', () => {
  it('reports a created task whose repeat failed as created, with the warning first', async () => {
    scriptReturns({ success: true, taskId: 'abc', placement: 'inbox', repeatError: NEEDS_47 });
    const result = await addTaskHandler({ name: 'Water plants', repeat } as any, extra);
    const text = result.content[0].text;
    expect((result as any).isError).toBeUndefined();
    expect(text.split('\n')[0]).toContain('The repeat was not set: repetition: setting a repeat requires OmniFocus 4.7 or later.');
    expect(text.split('\n')[0]).toContain("don't create it again");
    expect(text).toContain('(id: abc)');
  });

  it('does the same for a project', async () => {
    scriptReturns({ success: true, projectId: 'prj', repeatError: NEEDS_47 });
    const text = (await addProjectHandler({ name: 'Close books', repeat } as any, extra)).content[0].text;
    expect(text.split('\n')[0]).toContain('The repeat was not set');
    expect(text).toContain('(id: prj)');
  });

  it('says nothing about the repeat when it was set', async () => {
    scriptReturns({ success: true, taskId: 'abc', placement: 'inbox', repeatError: '' });
    const text = (await addTaskHandler({ name: 'Water plants', repeat } as any, extra)).content[0].text;
    expect(text).not.toContain('⚠️');
  });

  it('gives the id when a later step fails', async () => {
    scriptReturns({ success: false, taskId: 'abc', error: 'boom' });
    expect(await addOmniFocusTask({ name: 'X' })).toMatchObject({
      success: false,
      taskId: 'abc',
      error: expect.stringMatching(/was created \(id: abc\).*boom.*Don't create it again/),
    });
    scriptReturns({ success: false, projectId: 'prj', error: 'boom' });
    expect(await addProject({ name: 'X' })).toMatchObject({
      success: false,
      projectId: 'prj',
      error: expect.stringContaining('was created (id: prj)'),
    });
  });

  it('does not claim a create that never happened', async () => {
    scriptReturns({ success: false, error: 'Project not found: Nope' });
    const result = await addTaskHandler({ name: 'X', projectName: 'Nope' } as any, extra);
    expect((result as any).isError).toBe(true);
    expect(result.content[0].text).toBe('Failed to create task: Project not found: Nope');
  });

  it('counts missing repeats in the batch summary and still attaches children', async () => {
    run.mockResolvedValue({ stdout: 'found', stderr: '' });
    run.mockResolvedValueOnce({ stdout: JSON.stringify({ success: true, projectId: 'prj', repeatError: NEEDS_47 }), stderr: '' });
    run.mockResolvedValueOnce({ stdout: JSON.stringify({ success: true, taskId: 'kid', placement: 'project', repeatError: '' }), stderr: '' });
    const text = (await batchHandler({ items: [
      { type: 'project', name: 'P', tempId: 'p', repeat },
      { type: 'task', name: 'T', parentTempId: 'p' },
    ] } as any, extra)).content[0].text;
    expect(text.split('\n')[0]).toContain('1 created without the requested repeat');
    expect(text).toContain('"P" (id: prj) ⚠️ repeat not set: repetition:');
    expect(text).toContain('"T" (id: kid)');
  });
});
