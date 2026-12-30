import { addOmniFocusTask, AddOmniFocusTaskParams } from './addOmniFocusTask.js';
import { addProject, AddProjectParams } from './addProject.js';
import type { RepetitionSpec } from '../../utils/repetitionRule.js';

// Define the parameters for the batch operation
export type BatchAddItemsParams = {
  type: 'task' | 'project';
  name: string;
  note?: string;
  dueDate?: string;
  deferDate?: string;
  plannedDate?: string; // For tasks
  flagged?: boolean;
  estimatedMinutes?: number;
  tags?: string[];
  projectId?: string; // For tasks; takes precedence over projectName
  projectName?: string; // For tasks
  // Hierarchy for tasks
  parentTaskId?: string;
  parentTaskName?: string;
  tempId?: string;
  parentTempId?: string;
  hierarchyLevel?: number;
  folderName?: string; // For projects
  sequential?: boolean; // For projects
  repeat?: RepetitionSpec; // Repetition rule, tasks and projects alike (#116)
};

// Define the result type for individual operations
type ItemResult = {
  success: boolean;
  id?: string;
  error?: string;
  /**
   * Where the task actually ended up. Forwarded from addOmniFocusTask rather
   * than discarded (#97): a dropped placement argument degrades to "inbox +
   * success", so without this the caller cannot tell a correct placement from
   * a silent fallthrough. Undefined for projects, which have no placement.
   */
  placement?: 'parent' | 'project' | 'inbox';
  /** The item was created, but its repeat was not set (#162). */
  repeatError?: string;
};

// Define the result type for the batch operation
type BatchResult = {
  success: boolean;
  results: ItemResult[];
  error?: string;
};

/**
 * Add multiple items (tasks or projects) to OmniFocus
 */
export async function batchAddItems(items: BatchAddItemsParams[]): Promise<BatchResult> {
  try {
    const results: ItemResult[] = new Array(items.length);
    const processed: boolean[] = new Array(items.length).fill(false);
    const tempResolved = new Map<string, { id: string; type: 'task' | 'project'; name: string }>();

    // Pre-validate cycles in tempId -> parentTempId references
    const tempIndex = new Map<string, number>();
    items.forEach((it, idx) => { if (it.tempId) tempIndex.set(it.tempId, idx); });

    // Detect cycles using DFS and capture cycle paths
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const inCycle = new Set<string>();
    const cycleMessageByTempId = new Map<string, string>();
    const stack: string[] = [];

    function dfs(tempId: string) {
      if (visited.has(tempId) || inCycle.has(tempId)) return;
      if (visiting.has(tempId)) return; // already on stack, handled by caller
      visiting.add(tempId);
      stack.push(tempId);
      const idx = tempIndex.get(tempId)!;
      const parentTemp = items[idx].parentTempId;
      if (parentTemp && tempIndex.has(parentTemp)) {
        if (visiting.has(parentTemp)) {
          // Found a cycle; construct path
          const startIdx = stack.indexOf(parentTemp);
          const cycleIds = stack.slice(startIdx).concat(parentTemp);
          const cycleNames = cycleIds.map(tid => {
            const i = tempIndex.get(tid)!;
            return items[i].name || tid;
          });
          const pathText = `${cycleNames.join(' -> ')}`;
          for (const tid of cycleIds) {
            inCycle.add(tid);
            cycleMessageByTempId.set(tid, `Cycle detected: ${pathText}`);
          }
        } else {
          dfs(parentTemp);
        }
      }
      stack.pop();
      visiting.delete(tempId);
      visited.add(tempId);
    }

    for (const tid of tempIndex.keys()) dfs(tid);

    // Mark items that participate in cycles as failed early
    for (const tid of inCycle) {
      const idx = tempIndex.get(tid)!;
      const msg = cycleMessageByTempId.get(tid) || `Cycle detected involving tempId: ${tid}`;
      results[idx] = { success: false, error: msg };
      processed[idx] = true;
    }

    // Mark items with unknown parentTempId (and no explicit parentTaskId) as invalid early
    items.forEach((it, idx) => {
      if (processed[idx]) return;
      if (it.parentTempId && !tempIndex.has(it.parentTempId) && !it.parentTaskId) {
        results[idx] = { success: false, error: `Unknown parentTempId: ${it.parentTempId}` };
        processed[idx] = true;
      }
    });

    // Stable order: sort by hierarchyLevel (undefined -> 0), then original index
    const indexed = items.map((it, idx) => ({ ...it, __index: idx }));
    indexed.sort((a, b) => (a.hierarchyLevel ?? 0) - (b.hierarchyLevel ?? 0) || a.__index - b.__index);

    let madeProgress = true;
    while (processed.some(p => !p) && madeProgress) {
      madeProgress = false;
      for (const item of indexed) {
        const i = item.__index;
        if (processed[i]) continue;
        try {
          if (item.type === 'project') {
            const projectParams: AddProjectParams = {
              name: item.name,
              note: item.note,
              dueDate: item.dueDate,
              deferDate: item.deferDate,
              flagged: item.flagged,
              estimatedMinutes: item.estimatedMinutes,
              tags: item.tags,
              folderName: item.folderName,
              sequential: item.sequential,
              repeat: item.repeat
            };

            const projectResult = await addProject(projectParams);
            results[i] = {
              success: projectResult.success,
              id: projectResult.projectId,
              error: projectResult.error,
              repeatError: projectResult.repeatError
            };
            if (item.tempId && projectResult.projectId && projectResult.success) {
              tempResolved.set(item.tempId, { id: projectResult.projectId, type: 'project', name: item.name });
            }
            processed[i] = true;
            madeProgress = true;
            continue;
          }

          // task
          let parentTaskId = item.parentTaskId;
          let projectId = item.projectId;
          let projectName = item.projectName;
          if (!parentTaskId && item.parentTempId) {
            const resolved = tempResolved.get(item.parentTempId);
            if (!resolved) {
              // Parent not created yet; skip this round
              continue;
            }
            if (resolved.type === 'project') {
              // Target the project we just created by id, not by name. Both ids
              // here are the AppleScript namespace (addProject returns `id of
              // project`, which is what addOmniFocusTask looks up), and a batch
              // that creates a project whose name already exists elsewhere would
              // otherwise attach children to the wrong one.
              projectId = resolved.id;
              projectName = undefined;
            } else {
              parentTaskId = resolved.id;
            }
          }

          const taskParams: AddOmniFocusTaskParams = {
            name: item.name,
            note: item.note,
            dueDate: item.dueDate,
            deferDate: item.deferDate,
            plannedDate: item.plannedDate,
            flagged: item.flagged,
            estimatedMinutes: item.estimatedMinutes,
            tags: item.tags,
            projectId,
            projectName,
            parentTaskId,
            parentTaskName: item.parentTaskName,
            hierarchyLevel: item.hierarchyLevel,
            repeat: item.repeat
          };

          const taskResult = await addOmniFocusTask(taskParams);
          results[i] = {
            success: taskResult.success,
            id: taskResult.taskId,
            error: taskResult.error,
            placement: taskResult.placement,
            repeatError: taskResult.repeatError
          };
          if (item.tempId && taskResult.taskId && taskResult.success) {
            tempResolved.set(item.tempId, { id: taskResult.taskId, type: 'task', name: item.name });
          }
          processed[i] = true;
          madeProgress = true;
        } catch (itemError: any) {
          results[i] = {
            success: false,
            error: itemError?.message || 'Unknown error processing item'
          };
          processed[i] = true; // avoid infinite loop on thrown errors
          madeProgress = true;
        }
      }
    }

    // Any unprocessed due to dependencies/cycles -> fail with message
    for (const item of indexed) {
      const i = item.__index;
      if (!processed[i]) {
        const reason = item.parentTempId && !tempResolved.has(item.parentTempId)
          ? `Unresolved parentTempId: ${item.parentTempId}`
          : 'Unresolved dependency or cycle';
        results[i] = { success: false, error: reason };
        processed[i] = true;
      }
    }

    const overallSuccess = results.some(r => r?.success);
    return { success: overallSuccess, results };
  } catch (error: any) {
    console.error('Error in batchAddItems:', error);
    return { success: false, results: [], error: error?.message || 'Unknown error in batchAddItems' };
  }
}
