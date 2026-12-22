import { executeOmniFocusScript } from '../../utils/scriptExecution.js';
import { JXA_FORMAT_DATE_SOURCE } from '../../utils/dateSerialization.js';

// Escape user-provided strings before embedding in JXA script template literals.
// Prevents syntax errors and code injection from characters like " \ newlines.
function escapeJXA(str: string): string {
  return str
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r');
}

// OmniJS `Project` forwards most of its root task's properties (name, note,
// flagged, dueDate, deferDate, tags, completionDate, dropDate...) but NOT
// `added`/`modified` — reading those off a Project yields `undefined`, which
// silently matched nothing. Route them through the root task instead. Verified
// against the live OmniFocus 4.x database: 0/43 projects had `.added`, 43/43 had
// `.task.added`.
const PROJECT_ADDED_EXPR = 'item.task ? item.task.added : null';
const PROJECT_MODIFIED_EXPR = 'item.task ? item.task.modified : null';

// An empty note makes `item.note && ...` evaluate to "" rather than false, so the
// strict `hasNote !== false` comparison below rejected every item and
// `hasNote: false` returned nothing. Coerce before comparing.
const HAS_NOTE_EXPR = 'Boolean(item.note && item.note.trim().length > 0)';

// OmniJS has no `container` property at all — the containing folder is `parent`.
// Both the `path` field and `parentFolderID` read `container`, so `path` fell
// through to the bare name for every folder and `parentFolderID` (which had no
// branch of its own) defaulted to null. Neither errored; both just quietly
// described a flat database. Verified live against OmniFocus 4.x: 0/17 folders,
// 0/970 tasks and 0/81 projects had `.container`, while 9/17 folders had a
// `.parent` (issue #95).
//
// Walk the chain rather than reading one level up: nesting deeper than one folder
// is real (`PhD/Dissertation/Project 3` in the database this was verified
// against), and `container.name + "/" + item.name` could not have produced a
// depth-2 path even if `container` had existed. `parent` is null at the top
// level, which terminates the loop.
const FOLDER_PATH_EXPR =
  '(() => { const segments = []; let node = item; while (node) { segments.unshift(node.name); node = node.parent; } return segments.join("/"); })()';

// Matches omnifocusDump.js, which has read folder parentage correctly all along —
// dump_database reported the hierarchy while query_omnifocus flattened it.
const FOLDER_PARENT_ID_EXPR = 'item.parent ? item.parent.id.primaryKey : null';

/**
 * Repetition rule readback (issue #115).
 *
 * `Task.RepetitionRule` has no useful `toString()` — it renders as the literal
 * "[object Task.RepetitionRule]", which is what this field emitted before,
 * telling the caller nothing about the rule. The real data is on two
 * properties: the ICS recurrence string, and a method constant that
 * stringifies as "[object Task.RepetitionMethod: DeferUntilDate]". Strip the
 * wrapper so callers get a bare name they can compare and round-trip.
 */
/**
 * Historical occurrence of a repeating series (issue #124).
 *
 * OmniFocus 4 keeps completed occurrences of a repeating item as separate rows
 * with positional ids (`abc.5`, `abc.116.43`). They carry the same name AND the
 * same repetitionRule as the live item, so a query that includes completed items
 * returns rows that are indistinguishable from duplicates — which is exactly how
 * one was read, leading to mutations that cascaded through a live repeat chain.
 *
 * Id shape is NOT the discriminator: a repeating *project's* live id is itself
 * dotted (`bY_WHmMzWfC.116` is the Active project; `.116.43` is history), so
 * refusing dotted ids would make repeating projects uneditable. The honest
 * signal is "belongs to a repeating series AND has reached a terminal status".
 */
const IS_PAST_OCCURRENCE_TASK_EXPR =
  '(item.repetitionRule !== null && (item.taskStatus === Task.Status.Completed || item.taskStatus === Task.Status.Dropped))';
const IS_PAST_OCCURRENCE_PROJECT_EXPR =
  '(item.repetitionRule !== null && (item.status === Project.Status.Done || item.status === Project.Status.Dropped))';

const REPETITION_RULE_EXPR = 'item.repetitionRule ? item.repetitionRule.ruleString : null';
const REPETITION_METHOD_EXPR =
  'item.repetitionRule ? String(item.repetitionRule.method).replace(/^\\[object Task\\.RepetitionMethod: |\\]$/g, "") : null';
// OmniFocus 4.7 split a repeat into schedule type + anchor date. `method` alone
// reports "Fixed" for both a due-anchored and a defer-anchored fixed rule, which
// behave very differently on an item with no due date (the due-anchored one
// grows a due date on completion), so the anchor is exposed on its own.
const REPETITION_ANCHOR_EXPR =
  'item.repetitionRule && item.repetitionRule.anchorDateKey ? String(item.repetitionRule.anchorDateKey).replace(/^\\[object Task\\.AnchorDateKey: |\\]$/g, "") : null';
const REPETITION_SCHEDULE_EXPR =
  'item.repetitionRule && item.repetitionRule.scheduleType ? String(item.repetitionRule.scheduleType).replace(/^\\[object Task\\.RepetitionScheduleType: |\\]$/g, "") : null';
const CATCH_UP_EXPR =
  'item.repetitionRule && typeof item.repetitionRule.catchUpAutomatically === "boolean" ? item.repetitionRule.catchUpAutomatically : null';

export interface QueryOmnifocusParams {
  entity: 'tasks' | 'projects' | 'folders';
  filters?: {
    projectId?: string;
    projectName?: string;
    taskId?: string;
    taskName?: string;
    folderId?: string;
    folderName?: string;
    tags?: string[];
    status?: string[];
    flagged?: boolean;
    dueWithin?: number;
    deferredUntil?: number;
    plannedWithin?: number;
    hasNote?: boolean;
    inbox?: boolean;
    dueOn?: number;
    deferOn?: number;
    plannedOn?: number;
    addedWithin?: number;
    addedOn?: number;
    isRepeating?: boolean;
    completedWithin?: number;
    completedOn?: number;
    droppedWithin?: number;
    droppedOn?: number;
    reviewDue?: boolean;
  };
  fields?: string[];
  limit?: number;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
  includeCompleted?: boolean;
  summary?: boolean;
}

interface QueryResult {
  success: boolean;
  items?: any[];
  count?: number;
  error?: string;
}

// Fields queryOmnifocus can actually populate for each entity. Kept in sync with
// generateFieldMapping below. An unrecognized field silently returns null rather
// than erroring (raw property access on the underlying OmniJS object), so this is
// checked here — in the primitive itself, not just the query_omnifocus tool
// handler — so every caller gets it, including resources (project.ts, flagged.ts,
// inbox.ts, today.ts) that call this function directly with their own field lists.
const VALID_FIELDS: Record<'tasks' | 'projects' | 'folders', string[]> = {
  tasks: [
    'id', 'name', 'note', 'flagged', 'taskStatus', 'dueDate', 'deferDate', 'plannedDate',
    'effectiveDueDate', 'effectiveDeferDate', 'effectivePlannedDate', 'completionDate',
    'dropDate', 'effectiveDropDate', 'estimatedMinutes', 'tagNames', 'tags', 'projectName',
    'projectId', 'parentId', 'childIds', 'hasChildren', 'sequential', 'completedByChildren',
    'inInbox', 'isRepeating', 'repetitionRule', 'repetitionMethod', 'repetitionAnchor',
    'repetitionSchedule', 'catchUpAutomatically', 'isPastOccurrence',
    'modificationDate', 'modified', 'creationDate', 'added',
  ],
  projects: [
    'id', 'name', 'status', 'note', 'flagged', 'folderName', 'folderID', 'sequential',
    'dueDate', 'deferDate', 'effectiveDueDate', 'effectiveDeferDate', 'completionDate',
    'dropDate', 'effectiveDropDate', 'completedByChildren', 'containsSingletonActions',
    'taskCount', 'tasks', 'tagNames', 'isPastOccurrence', 'nextReviewDate', 'reviewInterval',
    'isRepeating', 'repetitionRule', 'repetitionMethod', 'repetitionAnchor', 'repetitionSchedule',
    'catchUpAutomatically',
    'modificationDate', 'modified', 'creationDate', 'added',
  ],
  folders: [
    'id', 'name', 'path', 'parentFolderID', 'status', 'projectCount', 'projects', 'subfolders',
  ],
};

export function validateFields(entity: 'tasks' | 'projects' | 'folders', fields?: string[]): string[] {
  if (!fields || fields.length === 0) return [];
  const allowed = new Set(VALID_FIELDS[entity]);
  return fields.filter(f => !allowed.has(f));
}

// Which filters each entity actually applies. A filter outside its entity's
// list used to be silently ignored — `isRepeating` on projects, every filter on
// folders — so the query ran unfiltered and the whole set came back as if it
// were the answer. It is now refused, naming the filters that do apply.
const ALL_TASK_FILTERS = [
  'projectId', 'projectName', 'taskId', 'taskName', 'folderId', 'folderName', 'tags', 'status',
  'flagged', 'dueWithin', 'deferredUntil', 'plannedWithin', 'hasNote', 'inbox', 'dueOn',
  'deferOn', 'plannedOn', 'addedWithin', 'addedOn', 'isRepeating', 'completedWithin',
  'completedOn', 'droppedWithin', 'droppedOn',
];
export const FILTERS_BY_ENTITY: Record<'tasks' | 'projects' | 'folders', string[]> = {
  tasks: ALL_TASK_FILTERS,
  // Projects have no planned date, are never in the inbox, and are matched by
  // projectId/projectName rather than taskId/taskName.
  projects: ALL_TASK_FILTERS.filter(
    f => !['taskId', 'taskName', 'plannedWithin', 'plannedOn', 'inbox'].includes(f)
  ).concat('reviewDue'),
  folders: ['folderId', 'folderName', 'status'],
};

export const STATUS_BY_ENTITY: Record<'tasks' | 'projects' | 'folders', string[]> = {
  tasks: ['Next', 'Available', 'Blocked', 'DueSoon', 'Overdue', 'Completed', 'Dropped'],
  projects: ['Active', 'OnHold', 'Done', 'Dropped'],
  folders: ['Active', 'Dropped'],
};

/** An error message if a filter doesn't apply to the entity, or null. */
export function validateFilters(
  entity: 'tasks' | 'projects' | 'folders',
  filters?: Record<string, unknown>
): string | null {
  if (!filters) return null;
  const allowed = FILTERS_BY_ENTITY[entity];
  const inapplicable = Object.keys(filters).filter(k => filters[k] !== undefined && !allowed.includes(k));
  if (inapplicable.length > 0) {
    return `Filter(s) not applicable to ${entity}: ${inapplicable.join(', ')}. ` +
      `Filters for ${entity}: ${allowed.join(', ')}.`;
  }
  const status = filters.status as string[] | undefined;
  if (status && status.length > 0) {
    const bad = status.filter(v => !STATUS_BY_ENTITY[entity].includes(v));
    if (bad.length > 0) {
      return `Status value(s) not valid for ${entity}: ${bad.join(', ')}. ` +
        `Status values for ${entity}: ${STATUS_BY_ENTITY[entity].join(', ')}.`;
    }
  }
  return null;
}

export async function queryOmnifocus(params: QueryOmnifocusParams): Promise<QueryResult> {
  const filterError = validateFilters(params.entity, params.filters as Record<string, unknown> | undefined);
  if (filterError) {
    return { success: false, error: filterError };
  }

  if (params.fields && params.fields.length > 0) {
    const invalidFields = validateFields(params.entity, params.fields);
    if (invalidFields.length > 0) {
      return {
        success: false,
        error: `Invalid field(s) for entity "${params.entity}": ${invalidFields.join(', ')}. Valid fields: ${VALID_FIELDS[params.entity].join(', ')}.`
      };
    }
  }

  try {
    // Create JXA script for the query
    const jxaScript = generateQueryScript(params);
    
    // randomUUID, not Date.now(): parallel queries (e.g. the today resource)
    // land in the same millisecond and would clobber each other's temp file
    const tempFile = `/tmp/omnifocus_query_${crypto.randomUUID()}.js`;
    const fs = await import('fs');
    fs.writeFileSync(tempFile, jxaScript);
    
    // Execute the script
    const result = await executeOmniFocusScript(tempFile);
    
    // Clean up temp file
    fs.unlinkSync(tempFile);
    
    if (result.error) {
      return {
        success: false,
        error: result.error
      };
    }
    
    return {
      success: true,
      items: params.summary ? undefined : result.items,
      count: result.count
    };
  } catch (error) {
    console.error('Error querying OmniFocus:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error occurred'
    };
  }
}

function generateQueryScript(params: QueryOmnifocusParams): string {
  const { entity, filters = {}, fields, limit, sortBy, sortOrder, includeCompleted = false, summary = false } = params;

  // A caller naming one exact task wants it back whatever its status, e.g. to
  // re-read a task it just completed (#83).
  const keepCompleted = includeCompleted || (entity === 'tasks' && !!filters.taskId);

  // Build the JXA script based on the entity type and filters
  return `(() => {
    try {
      const startTime = new Date();
      
      // Helper function to format dates — injected from src/utils/dateSerialization.ts
      // so this and the human-readable formatter cannot disagree (#91).
      ${JXA_FORMAT_DATE_SOURCE}
      
      // Helper to check date filters
      // Forward-looking "within N days": on or before the END of day N (0 =
      // today). The cutoff used to be the current time of day, so dueWithin: 0
      // — which is what "today" resolves to — returned only overdue items and
      // missed everything due later today. No lower bound: overdue items match.
      function checkDateFilter(itemDate, daysFromNow) {
        if (!itemDate) return false;
        const cutoff = new Date();
        cutoff.setHours(0, 0, 0, 0);
        cutoff.setDate(cutoff.getDate() + daysFromNow + 1);
        return itemDate < cutoff;
      }

      // Helper to check if date is within last N days (backward-looking)
      function checkDateWithinPast(itemDate, daysAgo) {
        if (!itemDate) return false;
        const pastDate = new Date();
        pastDate.setDate(pastDate.getDate() - daysAgo);
        pastDate.setHours(0, 0, 0, 0);
        return itemDate >= pastDate;
      }

      // Helper to check exact day match
      function checkSameDay(itemDate, daysFromNow) {
        if (!itemDate) return false;
        const target = new Date();
        target.setDate(target.getDate() + daysFromNow);
        return itemDate.getFullYear() === target.getFullYear() &&
               itemDate.getMonth() === target.getMonth() &&
               itemDate.getDate() === target.getDate();
      }
      
      // A Project.ReviewInterval is {steps, unit} with a plural unit ('weeks').
      // Rendered "1 week" / "2 weeks" so edit_item's newReviewInterval (#139)
      // round-trips. (This used to read years/months/weeks/days fields, which
      // the object doesn't have, so every project reported null.)
      function formatReviewInterval(ri) {
        if (!ri || !ri.steps || !ri.unit) return null;
        const unit = ri.steps === 1 ? String(ri.unit).replace(/s$/, "") : String(ri.unit);
        return ri.steps + " " + unit;
      }

      // Status mappings
      const taskStatusMap = {
        [Task.Status.Available]: "Available",
        [Task.Status.Blocked]: "Blocked", 
        [Task.Status.Completed]: "Completed",
        [Task.Status.Dropped]: "Dropped",
        [Task.Status.DueSoon]: "DueSoon",
        [Task.Status.Next]: "Next",
        [Task.Status.Overdue]: "Overdue"
      };
      
      const projectStatusMap = {
        [Project.Status.Active]: "Active",
        [Project.Status.Done]: "Done",
        [Project.Status.Dropped]: "Dropped",
        [Project.Status.OnHold]: "OnHold"
      };

      // Folder.Status is its own enum (Active/Dropped only) — distinct from
      // Project.Status. The status field mapping used to run every entity's
      // status through projectStatusMap, so a folder's status looked up a
      // Project.Status key against Folder.Status values and silently missed.
      const folderStatusMap = {
        [Folder.Status.Active]: "Active",
        [Folder.Status.Dropped]: "Dropped"
      };

      // Helper to collect all descendant folder IDs by walking down from a folder.
      // parentFolder is unreliable on flattenedFolders, so we walk children instead.
      function collectDescendantFolderIds(folder, idSet) {
        idSet.add(folder.id.primaryKey);
        var children = folder.folders;
        for (var i = 0; i < children.length; i++) {
          collectDescendantFolderIds(children[i], idSet);
        }
      }

      // Set of every folder ID that is dropped, or nested anywhere under a
      // dropped folder. Two OmniJS quirks make the obvious upward walk wrong:
      //   1. folder.status is the folder's OWN status — a folder that is
      //      "dropped with container" still reports Active.
      //   2. folder.parentFolder is unreliable on the flattened collection, so
      //      walking up from a project stops at its own folder and never sees a
      //      dropped grandparent.
      // Walking DOWN from each dropped folder via .folders (the reliable pattern
      // collectDescendantFolderIds already uses for folder scoping) avoids both.
      const _droppedFolderIds = new Set();
      for (var _dfi = 0; _dfi < flattenedFolders.length; _dfi++) {
        if (flattenedFolders[_dfi].status === Folder.Status.Dropped) {
          collectDescendantFolderIds(flattenedFolders[_dfi], _droppedFolderIds);
        }
      }

      // A project whose own status is still Active is nonetheless effectively
      // dropped when its containing folder is dropped or sits under one.
      function isInDroppedFolder(project) {
        return project.parentFolder
          ? _droppedFolderIds.has(project.parentFolder.id.primaryKey)
          : false;
      }

      ${filters.folderId || filters.folderName ? `
      // Pre-compute the set of folder IDs that are the target(s) or their
      // descendants. _folderIdSet is referenced by the filter conditions emitted
      // from generateFilterConditions(). folderId (exact) takes precedence over
      // folderName (case-insensitive partial, may match several folders — #107).
      const _folderIdSet = new Set();
      ${filters.folderId ? `
      const _targetFolderId = "${escapeJXA(filters.folderId)}";
      for (var _fi = 0; _fi < flattenedFolders.length; _fi++) {
        if (flattenedFolders[_fi].id.primaryKey === _targetFolderId) {
          collectDescendantFolderIds(flattenedFolders[_fi], _folderIdSet);
          break;
        }
      }` : `
      const _targetFolderName = "${escapeJXA(filters.folderName!.toLowerCase())}";
      for (var _fi = 0; _fi < flattenedFolders.length; _fi++) {
        if (flattenedFolders[_fi].name.toLowerCase().includes(_targetFolderName)) {
          collectDescendantFolderIds(flattenedFolders[_fi], _folderIdSet);
        }
      }`}
      ` : ''}

      ${entity === 'tasks' ? generateTaskCandidates(filters, includeCompleted) : ''}

      // Get the appropriate collection based on entity type. Runs after
      // the folder set is built: the task candidates can narrow by folder.
      let items = [];
      const entityType = "${entity}";

      if (entityType === "tasks") {
        items = _taskCandidates();
      } else if (entityType === "projects") {
        items = flattenedProjects;
      } else if (entityType === "folders") {
        items = flattenedFolders;
      }

      // Apply filters
      let filtered = items.filter(item => {
        // Skip completed/dropped unless explicitly requested
        if (!${keepCompleted}) {
          if (entityType === "tasks") {
            if (item.taskStatus === Task.Status.Completed || 
                item.taskStatus === Task.Status.Dropped) {
              return false;
            }
          } else if (entityType === "projects") {
            if (item.status === Project.Status.Done ||
                item.status === Project.Status.Dropped ||
                isInDroppedFolder(item)) {
              return false;
            }
          } else if (entityType === "folders") {
            if (_droppedFolderIds.has(item.id.primaryKey)) {
              return false;
            }
          }
        }
        
        // Apply specific filters
        ${generateFilterConditions(entity, filters)}
        
        return true;
      });
      
      // Apply sorting if specified
      ${sortBy ? generateSortLogic(sortBy, sortOrder, entity) : ''}
      
      // Apply limit if specified
      ${limit ? `filtered = filtered.slice(0, ${limit});` : ''}
      
      // If summary mode, just return count
      if (${summary}) {
        return JSON.stringify({
          count: filtered.length,
          error: null
        });
      }
      
      // Transform items to return only requested fields
      const results = filtered.map(item => {
        ${generateFieldMapping(entity, fields)}
      });
      
      return JSON.stringify({
        items: results,
        count: results.length,
        error: null
      });
      
    } catch (error) {
      return JSON.stringify({
        error: "Script execution error: " + error.toString(),
        items: [],
        count: 0
      });
    }
  })();`;
}

// Where a task query starts. Walking flattenedTasks costs time proportional to
// every task ever created — completed ones included, which are most of a
// long-lived database — and OmniFocus's UI is blocked for the whole walk (a
// 5,600-task database spent 3-16s there while every filter matched a handful).
// When a filter pins the result inside a set OmniJS can reach directly, start
// from that set instead. generateFilterConditions still runs on every
// candidate, so a narrowing only has to return a SUPERSET of the matches.
//
// Returns the source of a JXA function `_taskCandidates()` returning an array.
function generateTaskCandidates(filters: any, includeCompleted: boolean): string {
  let body: string;

  // flattenedTasks includes each project's root task, but
  // project.flattenedTasks does not, so the project narrowings add it back
  // (_projectTasks). tag.remainingTasks already includes a tagged project's.
  if (filters.taskId) {
    // A direct lookup, where taskName has to walk every task. byIdentifier also
    // resolves a project's OmniJS id to its root task.
    const safeId = escapeJXA(filters.taskId);
    body = `
      var t = Task.byIdentifier("${safeId}");
      return t ? [t] : [];`;
  } else if (filters.projectId) {
    // Either id namespace, as in the projectId filter: a Project id, or the
    // AppleScript-namespace id of the project's root task.
    const safeId = escapeJXA(filters.projectId);
    body = `
      var p = Project.byIdentifier("${safeId}");
      if (!p) {
        var root = Task.byIdentifier("${safeId}");
        p = root ? root.project : null;
      }
      return p ? _projectTasks(p) : [];`;
  } else if (filters.inbox === true) {
    body = `return _inboxTasks();`;
  } else if (filters.tags && filters.tags.length > 0 && !includeCompleted) {
    // remainingTasks excludes completed/dropped tasks, so it is only a superset
    // when those are excluded anyway. Several tags may share a name (nested
    // tags), and a task can carry more than one of the requested tags.
    const names = filters.tags.map((t: string) => `"${escapeJXA(t)}"`).join(', ');
    body = `
      var names = [${names}];
      var seen = new Set();
      var out = [];
      flattenedTags.forEach(function (tag) {
        if (names.indexOf(tag.name) === -1) return;
        tag.remainingTasks.forEach(function (t) {
          var key = t.id.primaryKey;
          if (!seen.has(key)) { seen.add(key); out.push(t); }
        });
      });
      return out;`;
  } else if (filters.folderId || filters.folderName) {
    // Mirrors the folder condition: tasks of projects whose folder is in
    // _folderIdSet, which generateQueryScript builds before calling this.
    body = `
      var out = [];
      flattenedProjects.forEach(function (p) {
        if (p.parentFolder && _folderIdSet.has(p.parentFolder.id.primaryKey)) {
          _projectTasks(p).forEach(function (t) { out.push(t); });
        }
      });
      return out;`;
  } else if (filters.projectName) {
    // Mirrors the projectName condition: a project task matches on its
    // project's name, and a task with no project only when the name is "inbox".
    const safeName = escapeJXA(filters.projectName.toLowerCase());
    body = `
      var out = [];
      flattenedProjects.forEach(function (p) {
        if (p.name.toLowerCase().includes("${safeName}")) {
          _projectTasks(p).forEach(function (t) { out.push(t); });
        }
      });
      if ("${safeName}" === "inbox") {
        _inboxTasks().forEach(function (t) { out.push(t); });
      }
      return out;`;
  } else {
    body = `return flattenedTasks;`;
  }

  return `
      // Not [p.task].concat(p.flattenedTasks): OmniJS collections aren't real
      // Arrays, so concat appends the whole collection as one element.
      function _projectTasks(p) {
        var out = [p.task];
        p.flattenedTasks.forEach(function (t) { out.push(t); });
        return out;
      }

      // Every inbox task, subtasks included (the inbox holds only top-level ones).
      function _inboxTasks() {
        var out = [];
        inbox.forEach(function (t) {
          out.push(t);
          t.flattenedTasks.forEach(function (c) { out.push(c); });
        });
        return out;
      }

      function _taskCandidates() {${body}
      }`;
}

function generateFilterConditions(entity: string, filters: any): string {
  const conditions: string[] = [];
  
  if (entity === 'tasks') {
    if (filters.projectName) {
      const safeName = escapeJXA(filters.projectName.toLowerCase());
      conditions.push(`
        if (item.containingProject) {
          const projectName = item.containingProject.name.toLowerCase();
          if (!projectName.includes("${safeName}")) return false;
        } else if ("${safeName}" !== "inbox") {
          return false;
        }
      `);
    }

    if (filters.taskId) {
      // Either id namespace, as in the projectId filter: a root task also
      // matches its project's OmniJS id, which Task.byIdentifier accepts.
      const safeId = escapeJXA(filters.taskId);
      conditions.push(`
        if (item.id.primaryKey !== "${safeId}" &&
            !(item.project && item.project.id.primaryKey === "${safeId}")) {
          return false;
        }
      `);
    }

    if (filters.taskName) {
      const safeName = escapeJXA(filters.taskName.toLowerCase());
      conditions.push(`
        const taskName = (item.name || "").toLowerCase();
        if (!taskName.includes("${safeName}")) return false;
      `);
    }

    if (filters.projectId) {
      const safeId = escapeJXA(filters.projectId);
      // Match either the AppleScript-namespace id (project's root task id) or
      // the OmniJS Project id — the two namespaces differ for projects.
      conditions.push(`
        if (!item.containingProject ||
            (item.containingProject.task.id.primaryKey !== "${safeId}" &&
             item.containingProject.id.primaryKey !== "${safeId}")) {
          return false;
        }
      `);
    }

    if (filters.folderId || filters.folderName) {
      // Both resolve to the pre-computed _folderIdSet; folderName differs only
      // in how the set is seeded (name match, possibly several folders — #107).
      conditions.push(`
        {
          let matchesFolder = false;
          if (item.containingProject && item.containingProject.parentFolder) {
            matchesFolder = _folderIdSet.has(item.containingProject.parentFolder.id.primaryKey);
          }
          if (!matchesFolder) return false;
        }
      `);
    }

    if (filters.tags && filters.tags.length > 0) {
      const tagCondition = filters.tags.map((tag: string) =>
        `item.tags.some(t => t.name === "${escapeJXA(tag)}")`
      ).join(' || ');
      conditions.push(`if (!(${tagCondition})) return false;`);
    }

    if (filters.status && filters.status.length > 0) {
      const statusCondition = filters.status.map((status: string) =>
        `taskStatusMap[item.taskStatus] === "${escapeJXA(status)}"`
      ).join(' || ');
      conditions.push(`if (!(${statusCondition})) return false;`);
    }
    
    if (filters.flagged !== undefined) {
      conditions.push(`if (item.flagged !== ${filters.flagged}) return false;`);
    }
    
    if (filters.dueWithin !== undefined) {
      conditions.push(`
        if (!item.dueDate || !checkDateFilter(item.dueDate, ${filters.dueWithin})) {
          return false;
        }
      `);
    }

    if (filters.plannedWithin !== undefined) {
      conditions.push(`
        if (!item.plannedDate || !checkDateFilter(item.plannedDate, ${filters.plannedWithin})) {
          return false;
        }
      `);
    }

    if (filters.deferredUntil !== undefined) {
      conditions.push(`
        if (!item.deferDate || !checkDateFilter(item.deferDate, ${filters.deferredUntil})) {
          return false;
        }
      `);
    }

    if (filters.dueOn !== undefined) {
      conditions.push(`if (!checkSameDay(item.dueDate, ${filters.dueOn})) return false;`);
    }

    if (filters.deferOn !== undefined) {
      conditions.push(`if (!checkSameDay(item.deferDate, ${filters.deferOn})) return false;`);
    }

    if (filters.plannedOn !== undefined) {
      conditions.push(`if (!checkSameDay(item.plannedDate, ${filters.plannedOn})) return false;`);
    }

    if (filters.addedWithin !== undefined) {
      conditions.push(`
        if (!item.added || !checkDateWithinPast(item.added, ${filters.addedWithin})) {
          return false;
        }
      `);
    }

    if (filters.addedOn !== undefined) {
      conditions.push(`if (!checkSameDay(item.added, ${filters.addedOn})) return false;`);
    }

    if (filters.isRepeating !== undefined) {
      if (filters.isRepeating) {
        conditions.push(`if (item.repetitionRule === null) return false;`);
      } else {
        conditions.push(`if (item.repetitionRule !== null) return false;`);
      }
    }

    if (filters.completedWithin !== undefined) {
      conditions.push(`
        if (!item.completionDate || !checkDateWithinPast(item.completionDate, ${filters.completedWithin})) {
          return false;
        }
      `);
    }

    if (filters.completedOn !== undefined) {
      conditions.push(`if (!checkSameDay(item.completionDate, ${filters.completedOn})) return false;`);
    }

    if (filters.droppedWithin !== undefined) {
      conditions.push(`
        if (!item.dropDate || !checkDateWithinPast(item.dropDate, ${filters.droppedWithin})) {
          return false;
        }
      `);
    }

    if (filters.droppedOn !== undefined) {
      conditions.push(`if (!checkSameDay(item.dropDate, ${filters.droppedOn})) return false;`);
    }

    if (filters.hasNote !== undefined) {
      conditions.push(`
        const hasNote = ${HAS_NOTE_EXPR};
        if (hasNote !== ${filters.hasNote}) return false;
      `);
    }

    if (filters.inbox !== undefined) {
      if (filters.inbox) {
        conditions.push(`if (!item.inInbox) return false;`);
      } else {
        conditions.push(`if (item.inInbox) return false;`);
      }
    }
  }
  
  if (entity === 'projects') {
    if (filters.projectId) {
      const safeId = escapeJXA(filters.projectId);
      // Match either the AppleScript-namespace id (project's root task id) or
      // the OmniJS Project id — the two namespaces differ for projects.
      conditions.push(`
        if (item.task.id.primaryKey !== "${safeId}" &&
            item.id.primaryKey !== "${safeId}") {
          return false;
        }
      `);
    }

    if (filters.projectName) {
      const safeName = escapeJXA(filters.projectName.toLowerCase());
      conditions.push(`
        if (!item.name.toLowerCase().includes("${safeName}")) {
          return false;
        }
      `);
    }

    if (filters.folderId || filters.folderName) {
      conditions.push(`
        {
          let matchesFolder = false;
          if (item.parentFolder) {
            matchesFolder = _folderIdSet.has(item.parentFolder.id.primaryKey);
          }
          if (!matchesFolder) return false;
        }
      `);
    }

    if (filters.status && filters.status.length > 0) {
      const statusCondition = filters.status.map((status: string) =>
        `projectStatusMap[item.status] === "${escapeJXA(status)}"`
      ).join(' || ');
      conditions.push(`if (!(${statusCondition})) return false;`);
    }

    if (filters.tags && filters.tags.length > 0) {
      const tagCondition = filters.tags.map((tag: string) =>
        `_projectTags.some(t => t.name === "${escapeJXA(tag)}")`
      ).join(' || ');
      conditions.push(`
        {
          const _projectTags = item.tags || [];
          if (!(${tagCondition})) return false;
        }
      `);
    }

    if (filters.flagged !== undefined) {
      conditions.push(`if (item.flagged !== ${filters.flagged}) return false;`);
    }

    if (filters.dueWithin !== undefined) {
      conditions.push(`
        if (!item.dueDate || !checkDateFilter(item.dueDate, ${filters.dueWithin})) {
          return false;
        }
      `);
    }

    if (filters.deferredUntil !== undefined) {
      conditions.push(`
        if (!item.deferDate || !checkDateFilter(item.deferDate, ${filters.deferredUntil})) {
          return false;
        }
      `);
    }

    if (filters.dueOn !== undefined) {
      conditions.push(`if (!checkSameDay(item.dueDate, ${filters.dueOn})) return false;`);
    }

    if (filters.deferOn !== undefined) {
      conditions.push(`if (!checkSameDay(item.deferDate, ${filters.deferOn})) return false;`);
    }

    if (filters.hasNote !== undefined) {
      conditions.push(`
        {
          const hasNote = ${HAS_NOTE_EXPR};
          if (hasNote !== ${filters.hasNote}) return false;
        }
      `);
    }

    if (filters.addedWithin !== undefined) {
      conditions.push(`
        {
          const addedDate = ${PROJECT_ADDED_EXPR};
          if (!addedDate || !checkDateWithinPast(addedDate, ${filters.addedWithin})) {
            return false;
          }
        }
      `);
    }

    if (filters.addedOn !== undefined) {
      conditions.push(`
        {
          const addedDate = ${PROJECT_ADDED_EXPR};
          if (!checkSameDay(addedDate, ${filters.addedOn})) return false;
        }
      `);
    }

    if (filters.completedWithin !== undefined) {
      conditions.push(`
        if (!item.completionDate || !checkDateWithinPast(item.completionDate, ${filters.completedWithin})) {
          return false;
        }
      `);
    }

    if (filters.completedOn !== undefined) {
      conditions.push(`if (!checkSameDay(item.completionDate, ${filters.completedOn})) return false;`);
    }

    if (filters.droppedWithin !== undefined) {
      conditions.push(`
        if (!item.dropDate || !checkDateWithinPast(item.dropDate, ${filters.droppedWithin})) {
          return false;
        }
      `);
    }

    if (filters.droppedOn !== undefined) {
      conditions.push(`if (!checkSameDay(item.dropDate, ${filters.droppedOn})) return false;`);
    }

    if (filters.reviewDue !== undefined) {
      if (filters.reviewDue) {
        conditions.push(`
          {
            const reviewDate = item.nextReviewDate;
            if (!reviewDate) return false;
            const now = new Date();
            now.setHours(23, 59, 59, 999);
            if (reviewDate > now) return false;
          }
        `);
      } else {
        conditions.push(`
          {
            const reviewDate = item.nextReviewDate;
            if (reviewDate) {
              const now = new Date();
              now.setHours(23, 59, 59, 999);
              if (reviewDate <= now) return false;
            }
          }
        `);
      }
    }
  }

  if (entity === 'projects' && filters.isRepeating !== undefined) {
    conditions.push(filters.isRepeating
      ? `if (item.repetitionRule === null) return false;`
      : `if (item.repetitionRule !== null) return false;`);
  }

  if (entity === 'folders') {
    if (filters.folderId || filters.folderName) {
      // The folder itself or any folder under it (_folderIdSet is seeded with
      // descendants, same as for tasks and projects).
      conditions.push(`if (!_folderIdSet.has(item.id.primaryKey)) return false;`);
    }

    if (filters.status && filters.status.length > 0) {
      const statusCondition = filters.status.map((status: string) =>
        `folderStatusMap[item.status] === "${escapeJXA(status)}"`
      ).join(' || ');
      conditions.push(`if (!(${statusCondition})) return false;`);
    }
  }

  return conditions.join('\n');
}

/**
 * Sort keys, each mapped to a fixed OmniJS expression over `item`.
 *
 * `sortBy` used to be spliced into the generated script verbatim (`a.${sortBy}`)
 * from an unvalidated string, which let any caller run arbitrary Omni Automation
 * inside OmniFocus — including things no tool permits, such as `URL.fetch`.
 * It also sorted on the raw OmniJS property rather than the output field, so
 * `modificationDate` and `creationDate` (which OmniJS calls `modified` and
 * `added`) silently did nothing, and `taskStatus` compared enum objects. Keys are
 * now a closed set, and nothing from the caller reaches the script.
 */
export const SORT_KEYS = [
  'name', 'dueDate', 'deferDate', 'plannedDate', 'modificationDate', 'creationDate',
  'estimatedMinutes', 'taskStatus',
] as const;
export type SortKey = (typeof SORT_KEYS)[number];

function sortKeyExpr(sortBy: SortKey, entity: string): string {
  switch (sortBy) {
    case 'name': return 'item.name';
    case 'dueDate': return 'item.dueDate';
    case 'deferDate': return 'item.deferDate';
    case 'plannedDate': return 'item.plannedDate';
    case 'estimatedMinutes': return 'item.estimatedMinutes';
    case 'modificationDate':
      return entity === 'projects' ? PROJECT_MODIFIED_EXPR : 'item.modified';
    case 'creationDate':
      return entity === 'projects' ? PROJECT_ADDED_EXPR : 'item.added';
    case 'taskStatus':
      // Urgency order, not enum identity. For projects, the project's status.
      return entity === 'projects'
        ? '({[Project.Status.Active]: 0, [Project.Status.OnHold]: 1, [Project.Status.Done]: 2, [Project.Status.Dropped]: 3})[item.status]'
        : '({[Task.Status.Overdue]: 0, [Task.Status.DueSoon]: 1, [Task.Status.Next]: 2, [Task.Status.Available]: 3, [Task.Status.Blocked]: 4, [Task.Status.Completed]: 5, [Task.Status.Dropped]: 6})[item.taskStatus]';
  }
}

function generateSortLogic(sortBy: string, sortOrder: string | undefined, entity: string): string {
  // The tool schema already restricts sortBy; this guards direct callers of the
  // primitive, since the value would otherwise reach the script.
  if (!(SORT_KEYS as readonly string[]).includes(sortBy)) {
    throw new Error(`Invalid sortBy "${sortBy}". Expected one of: ${SORT_KEYS.join(', ')}.`);
  }
  const order = sortOrder === 'desc' ? -1 : 1;

  return `
    const _sortKey = (item) => { const v = ${sortKeyExpr(sortBy as SortKey, entity)}; return v === undefined ? null : v; };
    filtered.sort((a, b) => {
      let aVal = _sortKey(a);
      let bVal = _sortKey(b);

      // Handle null/undefined values: always last, whatever the direction
      if (aVal == null && bVal == null) return 0;
      if (aVal == null) return 1;
      if (bVal == null) return -1;

      // Compare based on type
      if (typeof aVal === 'string') {
        return aVal.localeCompare(bVal) * ${order};
      } else if (aVal instanceof Date) {
        return (aVal.getTime() - bVal.getTime()) * ${order};
      } else {
        return (aVal - bVal) * ${order};
      }
    });
  `;
}

function generateFieldMapping(entity: string, fields?: string[]): string {
  // If no specific fields requested, return common fields based on entity
  if (!fields || fields.length === 0) {
    if (entity === 'tasks') {
      return `
        const obj = {
          id: item.id.primaryKey,
          name: item.name || "",
          flagged: item.flagged || false,
          taskStatus: taskStatusMap[item.taskStatus] || "Unknown",
          dueDate: formatDate(item.dueDate),
          deferDate: formatDate(item.deferDate),
          plannedDate: formatDate(item.plannedDate),
          tagNames: item.tags ? item.tags.map(t => t.name) : [],
          projectName: item.containingProject ? item.containingProject.name : (item.inInbox ? "Inbox" : null),
          estimatedMinutes: item.estimatedMinutes || null,
          note: item.note || "",
          isPastOccurrence: ${IS_PAST_OCCURRENCE_TASK_EXPR}
        };
        return obj;
      `;
    } else if (entity === 'projects') {
      return `
        const taskArray = item.tasks || [];
        return {
          id: item.task.id.primaryKey,
          name: item.name || "",
          status: projectStatusMap[item.status] || "Unknown",
          folderName: item.parentFolder ? item.parentFolder.name : null,
          taskCount: taskArray.length,
          tagNames: item.tags ? item.tags.map(t => t.name) : [],
          flagged: item.flagged || false,
          dueDate: formatDate(item.dueDate),
          deferDate: formatDate(item.deferDate),
          note: item.note || "",
          nextReviewDate: formatDate(item.nextReviewDate),
          reviewInterval: formatReviewInterval(item.reviewInterval),
          isPastOccurrence: ${IS_PAST_OCCURRENCE_PROJECT_EXPR}
        };
      `;
    } else if (entity === 'folders') {
      return `
        const projectArray = item.projects || [];
        return {
          id: item.id.primaryKey,
          name: item.name || "",
          projectCount: projectArray.length,
          path: ${FOLDER_PATH_EXPR},
          parentFolderID: ${FOLDER_PARENT_ID_EXPR}
        };
      `;
    }
  }
  
  // Generate mapping for specific fields
  const mappings = fields!.map(field => {
    // Handle special field mappings based on entity type
    if (field === 'id') {
      // For projects, emit the root task id: it matches the AppleScript project id,
      // which edit_item/remove_item need (OmniJS Project ids live in a different
      // namespace — issue #77).
      return entity === 'projects'
        ? `id: item.task.id.primaryKey`
        : `id: item.id.primaryKey`;
    } else if (field === 'taskStatus') {
      return `taskStatus: taskStatusMap[item.taskStatus]`;
    } else if (field === 'status') {
      return entity === 'folders'
        ? `status: folderStatusMap[item.status]`
        : `status: projectStatusMap[item.status]`;
    } else if (field === 'modificationDate' || field === 'modified') {
      return entity === 'projects'
        ? `modificationDate: formatDate(${PROJECT_MODIFIED_EXPR})`
        : `modificationDate: formatDate(item.modified)`;
    } else if (field === 'creationDate' || field === 'added') {
      return entity === 'projects'
        ? `creationDate: formatDate(${PROJECT_ADDED_EXPR})`
        : `creationDate: formatDate(item.added)`;
    } else if (field === 'completionDate') {
      return `completionDate: item.completionDate ? formatDate(item.completionDate) : null`;
    } else if (field === 'dropDate') {
      return `dropDate: item.dropDate ? formatDate(item.dropDate) : null`;
    } else if (field === 'effectiveDropDate') {
      return `effectiveDropDate: item.effectiveDropDate ? formatDate(item.effectiveDropDate) : null`;
    } else if (field === 'dueDate') {
      return `dueDate: formatDate(item.dueDate)`;
    } else if (field === 'deferDate') {
      return `deferDate: formatDate(item.deferDate)`;
    } else if (field === 'plannedDate') {
      return `plannedDate: formatDate(item.plannedDate)`;
    } else if (field === 'effectiveDueDate') {
      return `effectiveDueDate: formatDate(item.effectiveDueDate)`;
    } else if (field === 'effectiveDeferDate') {
      return `effectiveDeferDate: formatDate(item.effectiveDeferDate)`;
    } else if (field === 'effectivePlannedDate') {
      return `effectivePlannedDate: formatDate(item.effectivePlannedDate)`;
    } else if (field === 'tagNames') {
      return `tagNames: item.tags ? item.tags.map(t => t.name) : []`;
    } else if (field === 'tags') {
      return `tags: item.tags ? item.tags.map(t => t.id.primaryKey) : []`;
    } else if (field === 'projectName') {
      return `projectName: item.containingProject ? item.containingProject.name : (item.inInbox ? "Inbox" : null)`;
    } else if (field === 'projectId') {
      return `projectId: item.containingProject ? item.containingProject.task.id.primaryKey : null`;
    } else if (field === 'parentId') {
      return `parentId: item.parent ? item.parent.id.primaryKey : null`;
    } else if (field === 'childIds') {
      return `childIds: item.children ? item.children.map(c => c.id.primaryKey) : []`;
    } else if (field === 'hasChildren') {
      return `hasChildren: item.children ? item.children.length > 0 : false`;
    } else if (field === 'folderName') {
      return `folderName: item.parentFolder ? item.parentFolder.name : null`;
    } else if (field === 'folderID') {
      return `folderID: item.parentFolder ? item.parentFolder.id.primaryKey : null`;
    } else if (field === 'taskCount') {
      return `taskCount: item.tasks ? item.tasks.length : 0`;
    } else if (field === 'tasks') {
      return `tasks: item.tasks ? item.tasks.map(t => t.id.primaryKey) : []`;
    } else if (field === 'projectCount') {
      return `projectCount: item.projects ? item.projects.length : 0`;
    } else if (field === 'projects') {
      return `projects: item.projects ? item.projects.map(p => p.task.id.primaryKey) : []`;
    } else if (field === 'subfolders') {
      return `subfolders: item.folders ? item.folders.map(f => f.id.primaryKey) : []`;
    } else if (field === 'parentFolderID') {
      return `parentFolderID: ${FOLDER_PARENT_ID_EXPR}`;
    } else if (field === 'path') {
      // `path` is documented as a folder field. Tasks and projects have a
      // `parent`/`parentFolder` chain too, but walking it would invent an
      // undocumented meaning for them, so they keep returning the bare name —
      // which is what the broken `container` expression already gave them.
      return entity === 'folders'
        ? `path: ${FOLDER_PATH_EXPR}`
        : `path: item.name`;
    } else if (field === 'isRepeating') {
      return `isRepeating: item.repetitionRule !== null`;
    } else if (field === 'repetitionRule') {
      return `repetitionRule: ${REPETITION_RULE_EXPR}`;
    } else if (field === 'repetitionMethod') {
      return `repetitionMethod: ${REPETITION_METHOD_EXPR}`;
    } else if (field === 'repetitionAnchor') {
      return `repetitionAnchor: ${REPETITION_ANCHOR_EXPR}`;
    } else if (field === 'repetitionSchedule') {
      return `repetitionSchedule: ${REPETITION_SCHEDULE_EXPR}`;
    } else if (field === 'catchUpAutomatically') {
      return `catchUpAutomatically: ${CATCH_UP_EXPR}`;
    } else if (field === 'isPastOccurrence') {
      return `isPastOccurrence: ${entity === 'projects' ? IS_PAST_OCCURRENCE_PROJECT_EXPR : IS_PAST_OCCURRENCE_TASK_EXPR}`;
    } else if (field === 'sequential') {
      // Both Task and Project expose a `sequential` Boolean in OmniJS. Coerce so an
      // unexpected null/undefined surfaces as false rather than leaking through.
      return `sequential: Boolean(item.sequential)`;
    } else if (field === 'estimatedMinutes') {
      return `estimatedMinutes: item.estimatedMinutes || null`;
    } else if (field === 'nextReviewDate') {
      return `nextReviewDate: formatDate(item.nextReviewDate)`;
    } else if (field === 'reviewInterval') {
      return `reviewInterval: formatReviewInterval(item.reviewInterval)`;
    } else if (field === 'note') {
      return `note: item.note || ""`;
    } else {
      // Default: try to access the field directly
      return `${field}: item.${field} !== undefined ? item.${field} : null`;
    }
  }).join(',\n          ');
  
  return `
    return {
      ${mappings}
    };
  `;
}

// Exported for testing only - not part of the public API
export const _testExports = {
  escapeJXA,
  generateFilterConditions,
  generateFieldMapping,
  generateQueryScript,
  generateTaskCandidates,
  validateFields,
  validateFilters,
};