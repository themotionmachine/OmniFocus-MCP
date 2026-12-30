// OmniJS script to delete a tag, optionally retagging its items first.
// argv[0] is a JSON object matching DeleteTagParams.
(() => {
  try {
    const params = JSON.parse(argv[0]);

    // Tag names are only unique among siblings. For a delete, guessing which of
    // several same-named tags was meant is not acceptable, so refuse.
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

    // Deleting a tag deletes everything nested under it.
    const doomed = [];
    (function collect(t) {
      doomed.push(t);
      t.children.forEach(collect);
    })(tag);
    if (doomed.length > 1 && !params.includeChildren) {
      throw new Error("Tag \"" + tag.name + "\" has " + (doomed.length - 1) +
        " child tag(s) that would be deleted with it. Pass includeChildren: true to delete them all.");
    }

    // The replacement must already exist: creating it on the fly would turn a
    // typo into a new tag.
    let target = null;
    if (params.reassignToTagID || params.reassignToTagName) {
      target = params.reassignToTagID
        ? findTag(params.reassignToTagID, null, "Replacement tag")
        : findTag(null, params.reassignToTagName, "Replacement tag");
      if (doomed.some(t => t.id.primaryKey === target.id.primaryKey)) {
        throw new Error("Replacement tag \"" + target.name + "\" is one of the tags being deleted");
      }
    }

    // Counted by id: an item carrying several of the doomed tags is one item.
    const items = new Map();
    doomed.forEach(t => t.tasks.forEach(item => items.set(item.id.primaryKey, item)));
    if (target) {
      items.forEach(item => item.addTag(target));
    }

    const result = {
      success: true,
      tagId: tag.id.primaryKey,
      name: tag.name,
      deletedTagCount: doomed.length,
      taggedItemCount: items.size,
      reassignedTo: target ? target.name : null
    };
    deleteObject(tag);
    return JSON.stringify(result);
  } catch (error) {
    return JSON.stringify({ success: false, error: error.message || String(error) });
  }
})()
