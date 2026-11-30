// OmniJS script to group remaining tasks by date for the next N days.
// argv[0] is a JSON object matching GetForecastParams. Read-only.
(() => {
  try {
    const params = JSON.parse(argv[0]);

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    // setDate rather than adding milliseconds, so DST changes don't shift the boundary.
    const end = new Date(today);
    end.setDate(end.getDate() + params.days);

    const overdue = [];
    const byDay = {};

    function addToDay(date, kind, item) {
      if (!date || date < today || date >= end) return;
      const key = formatDate(date).slice(0, 10);
      if (!byDay[key]) byDay[key] = { date: key, due: [], planned: [], deferred: [] };
      byDay[key][kind].push(item);
    }

    flattenedTasks.forEach(task => {
      const status = task.taskStatus;
      if (status === Task.Status.Completed || status === Task.Status.Dropped) return;

      // Effective dates include those inherited from a parent or project.
      const due = task.effectiveDueDate;
      const planned = params.includePlanned ? task.effectivePlannedDate : null;
      const deferred = params.includeDeferred ? task.effectiveDeferDate : null;
      if (!due && !planned && !deferred) return;

      const isProject = Boolean(task.project);
      const item = {
        id: task.id.primaryKey,
        name: task.name,
        flagged: Boolean(task.flagged),
        isProject: isProject,
        projectName: !isProject && task.containingProject ? task.containingProject.name : null,
        dueDate: formatDate(due)
      };

      if (due && due < today) {
        overdue.push(item);
      } else {
        addToDay(due, "due", item);
      }
      addToDay(planned, "planned", item);
      addToDay(deferred, "deferred", item);
    });

    overdue.sort((a, b) => new Date(a.dueDate) - new Date(b.dueDate));
    const lastDay = new Date(end);
    lastDay.setDate(lastDay.getDate() - 1);

    return JSON.stringify({
      success: true,
      from: formatDate(today).slice(0, 10),
      to: formatDate(lastDay).slice(0, 10),
      overdue: overdue,
      days: Object.keys(byDay).sort().map(key => byDay[key])
    });
  } catch (error) {
    return JSON.stringify({ success: false, error: error.message || String(error) });
  }
})()
