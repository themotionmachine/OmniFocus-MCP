import { describe, it, expect, vi, beforeEach } from 'vitest';

/** Issue #176: OmniFocus before 4.7 has no `planned date`, so the script fails to compile. */
const run = vi.hoisted(() => vi.fn());
vi.mock('../../utils/scriptExecution.js', async importOriginal => ({
  ...(await importOriginal<object>()),
  runOsascriptFile: run,
}));

import { addOmniFocusTask } from './addOmniFocusTask.js';
import { editItem } from './editItem.js';

const COMPILE_ERROR =
  "Command failed: osascript \"/tmp/x.applescript\"\nx.applescript:2798:2810: script error: A class name can't go after this identifier. (-2740)";

beforeEach(() => {
  run.mockReset();
  run.mockRejectedValue(new Error(COMPILE_ERROR));
});

describe('planned date on an OmniFocus without it (#176)', () => {
  it('names the version requirement when setting or clearing one', async () => {
    const results = [
      await addOmniFocusTask({ name: 'X', plannedDate: '2026-12-16' }),
      await editItem({ itemType: 'task', id: 'a', newPlannedDate: '2026-12-16' }),
      await editItem({ itemType: 'task', id: 'a', newPlannedDate: '' }),
    ];
    for (const result of results) {
      expect(result.success).toBe(false);
      expect(result.error).toContain('Planned dates require OmniFocus 4.7 or later');
    }
  });

  it('leaves other failures as they are', async () => {
    expect((await editItem({ itemType: 'task', id: 'a', newDueDate: '2026-12-16' })).error).toBe(COMPILE_ERROR);
    run.mockRejectedValue(new Error('AppleEvent timed out. (-1712)'));
    expect((await editItem({ itemType: 'task', id: 'a', newPlannedDate: '2026-12-16' })).error).toContain('-1712');
  });
});
