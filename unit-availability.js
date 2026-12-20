/* Verified individually tracked stock. The browser and order API share this policy. */
(function (root, factory) {
  const policy = factory();
  if (typeof module === 'object' && module.exports) module.exports = policy;
  else root.SkirentUnits = policy;
})(globalThis, function () {
  const PRODUCT_ID = 'גוגלס-גברים-1';
  const UNIT_IDS = Object.freeze(['g3', 'g5']);
  const DATE = /^\d{4}-\d{2}-\d{2}$/;
  const isTracked = id => id === PRODUCT_ID;
  const unitIds = (id, size) => isTracked(id) && size === 'OS' ? UNIT_IDS : [];
  function matches(block, id, size, start, end) {
    if (!block || block.productId !== id || block.size !== size) return false;
    if (typeof block.startDate !== 'string' || typeof block.endDate !== 'string' ||
        !DATE.test(block.startDate) || !DATE.test(block.endDate) || block.startDate > block.endDate) return true;
    return start <= block.endDate && end >= block.startDate;
  }
  function unavailableIds(blocks, id, size, start, end) {
    const ids = unitIds(id, size);
    const held = new Set();
    for (const block of blocks) {
      if (!matches(block, id, size, start, end)) continue;
      // Old product/size holds and unknown unit tags still close the whole size.
      if (!ids.includes(block.unitId)) return new Set(ids);
      held.add(block.unitId);
    }
    return held;
  }
  function availableCount(blocks, id, size, start, end) {
    const ids = unitIds(id, size);
    return ids.length - unavailableIds(blocks, id, size, start, end).size;
  }
  return { isTracked, unitIds, unavailableIds, availableCount };
});
