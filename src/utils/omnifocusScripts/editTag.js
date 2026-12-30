// OmniJS script to rename, move, or reconfigure a tag.
// argv[0] is a JSON object matching EditTagParams.
(() => {
  try {
    const params = JSON.parse(argv[0]);

    // Tag names are only unique among siblings, so a name that matches more than
    // one tag is refused instead of editing whichever happens to come first.
    function findTag(id, name, label) {
      const matches = flattenedTags.filter(t =>
        id ? t.id.primaryKey === id : t.name === name
      );
      if (matches.length === 0) {
        throw new Error(label + " not found: " + (id || name));
      }
      if (matches.length > 1) {
        const ids = matches.map(t => t.id.primaryKey).join(", ");
        throw new Error(label + " name \"" + name + "\" matches " + matches.length +
          " tags (ids: " + ids + "). Pass an id instead.");
      }
      return matches[0];
    }

    const tag = findTag(params.id, params.name, "Tag");

    // Resolve and validate everything before the first write, so a bad parent
    // can't leave the tag half edited.
    const parentRef = params.newParentTagID !== undefined
      ? params.newParentTagID
      : params.newParentTagName;
    let newParent = null;
    if (parentRef) {
      newParent = params.newParentTagID !== undefined
        ? findTag(params.newParentTagID, null, "Parent tag")
        : findTag(null, params.newParentTagName, "Parent tag");
      for (let t = newParent; t; t = t.parent) {
        if (t.id.primaryKey === tag.id.primaryKey) {
          throw new Error("Cannot move a tag under itself or one of its own child tags");
        }
      }
    }

    const changes = [];
    if (params.newName !== undefined) {
      tag.name = params.newName;
      changes.push("name");
    }
    if (parentRef !== undefined) {
      moveTags([tag], newParent ? newParent.ending : tags.ending);
      changes.push(newParent ? "parent (moved under " + newParent.name + ")" : "parent (moved to top level)");
    }
    if (params.allowsNextAction !== undefined) {
      tag.allowsNextAction = params.allowsNextAction;
      changes.push("allowsNextAction (" + params.allowsNextAction + ")");
    }

    return JSON.stringify({
      success: true,
      tagId: tag.id.primaryKey,
      name: tag.name,
      changes: changes
    });
  } catch (error) {
    return JSON.stringify({ success: false, error: error.message || String(error) });
  }
})()
