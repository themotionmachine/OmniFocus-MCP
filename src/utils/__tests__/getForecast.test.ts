import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'fs';
import { formatDateLocal } from '../dateSerialization.js';
import { renderForecast, schema } from '../../tools/definitions/getForecast.js';

const Status = { Available: 'a', Completed: 'c', Dropped: 'd' };
/** Local time on a day in October 2026. */
const oct = (day: number, hour = 17) => new Date(2026, 9, day, hour);

function task(id: string, fields: object = {}) {
  return {
    id: { primaryKey: id },
    name: id,
    flagged: false,
    taskStatus: Status.Available,
    project: null,
    containingProject: { name: 'P' },
    effectiveDueDate: null,
    effectivePlannedDate: null,
    effectiveDeferDate: null,
    ...fields,
  };
}

function run(tasks: object[], params: object = {}) {
  const source = readFileSync(new URL('../omnifocusScripts/getForecast.js', import.meta.url), 'utf8');
  const fn = new Function('argv', 'flattenedTasks', 'Task', 'formatDate',
    `return ${source.replace(/^\/\/.*\n/gm, '')}`);
  const args = { days: 3, includeDeferred: true, includePlanned: true, ...params };
  return JSON.parse(fn([JSON.stringify(args)], tasks, { Status }, formatDateLocal));
}

describe('getForecast payload', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(oct(10, 12)); });
  afterEach(() => { vi.useRealTimers(); });

  it('splits overdue from the days in range, oldest overdue first', () => {
    const r = run([
      task('yesterday', { effectiveDueDate: oct(9) }),
      task('older', { effectiveDueDate: oct(1) }),
      task('earlierToday', { effectiveDueDate: oct(10, 8) }),
      task('lastDay', { effectiveDueDate: oct(12, 23) }),
      task('outside', { effectiveDueDate: oct(13, 0) }),
    ]);
    expect(r.overdue.map((t: any) => t.id)).toEqual(['older', 'yesterday']);
    expect(r.days.map((d: any) => [d.date, d.due.map((t: any) => t.id)])).toEqual([
      ['2026-10-10', ['earlierToday']],
      ['2026-10-12', ['lastDay']],
    ]);
    expect([r.from, r.to]).toEqual(['2026-10-10', '2026-10-12']);
  });

  it('lists planned and deferred dates, and omits past ones', () => {
    const r = run([
      task('t', { effectivePlannedDate: oct(11), effectiveDeferDate: oct(12) }),
      task('past', { effectivePlannedDate: oct(2), effectiveDeferDate: oct(3) }),
    ]);
    expect(r.days).toHaveLength(2);
    expect(r.days[0].planned[0].id).toBe('t');
    expect(r.days[1].deferred[0].id).toBe('t');
  });

  it('honors includePlanned and includeDeferred', () => {
    const r = run(
      [task('t', { effectivePlannedDate: oct(11), effectiveDeferDate: oct(12) })],
      { includePlanned: false, includeDeferred: false }
    );
    expect(r.days).toEqual([]);
  });

  it('skips completed and dropped tasks', () => {
    const r = run([
      task('c', { effectiveDueDate: oct(1), taskStatus: Status.Completed }),
      task('d', { effectiveDueDate: oct(10), taskStatus: Status.Dropped }),
    ]);
    expect(r.overdue).toEqual([]);
    expect(r.days).toEqual([]);
  });

  it('marks project rows instead of repeating the project name', () => {
    const r = run([task('proj', { effectiveDueDate: oct(1), project: {} })]);
    expect(r.overdue[0]).toMatchObject({ isProject: true, projectName: null });
    expect(renderForecast(r)).toContain('- proj (project), due 2026-10-01 (id: proj)');
  });
});

describe('get_forecast definition', () => {
  it('bounds days', () => {
    expect(schema.safeParse({ days: 0 }).success).toBe(false);
    expect(schema.safeParse({ days: 91 }).success).toBe(false);
    expect(schema.safeParse({ days: 1.5 }).success).toBe(false);
    expect(schema.safeParse({}).success).toBe(true);
  });

  it('says so when there is nothing to show', () => {
    expect(renderForecast({ success: true, from: 'a', to: 'b', overdue: [], days: [] }))
      .toContain('Nothing overdue');
  });
});
