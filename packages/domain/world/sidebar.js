/**
 * The left dock's lists as values: the apps pinned on the rail, the order and the hidden set of the Apps and the
 * Connections tabs, and an app's filter of its recent files. Pure: settings hold these values
 * (`workbench.rail.pins`, `workbench.apps.order|hidden|filters`, `workbench.connections.order|hidden`), and these
 * functions read them back safely and make the next value. No function changes its input.
 */

/** The apps pinned on the rail when the settings name none. */
export const RAIL_PINS_DEFAULT = Object.freeze(['marketplace']);
/** The properties an app's recent files sort by, newest first (name: A to Z). */
export const APP_SORTS = Object.freeze(['updated', 'opened', 'created', 'name']);
/** Where an app's recent files are: anywhere, or in the focused pane's folder. */
export const APP_SCOPES = Object.freeze(['everywhere', 'folder']);
/** The rows an app shows first, and the rows "More" adds. */
export const RECENT_FIRST = 5;
export const RECENT_PAGE = 10;

const ids = (value) => (Array.isArray(value) ? value.filter((id) => typeof id === 'string' && id) : []);
const unique = (list) => [...new Set(list)];

/** The pinned app ids: the default when `value` is not a list; ids not in `known` dropped when it is given; no duplicates. */
export function railPins(value, known = null) {
  const list = Array.isArray(value) ? unique(ids(value)) : [...RAIL_PINS_DEFAULT];
  return known ? list.filter((id) => known.has(id)) : list;
}

/** `ids` with those named in `order` first, in that order, then the rest in their given order. */
export function orderedIds(list, order) {
  const have = new Set(list);
  const first = unique(ids(order)).filter((id) => have.has(id));
  const placed = new Set(first);
  return [...first, ...list.filter((id) => !placed.has(id))];
}

/** `order` with `id` moved to `toIndex` (clamped; added when absent). */
export function moveId(order, id, toIndex) {
  const rest = ids(order).filter((x) => x !== id);
  const at = Math.max(0, Math.min(rest.length, Math.trunc(Number(toIndex)) || 0));
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}

/** `list` without `id` when it holds it, else with `id` added at the end. */
export function toggleId(list, id) {
  const have = ids(list);
  return have.includes(id) ? have.filter((x) => x !== id) : [...have, id];
}

/** An app's filter from a settings value: a known sort (default 'updated') and a known scope (default 'everywhere'). */
export function appFilter(value) {
  const v = value && typeof value === 'object' ? value : {};
  return {
    sort: APP_SORTS.includes(v.sort) ? v.sort : 'updated',
    scope: APP_SCOPES.includes(v.scope) ? v.scope : 'everywhere',
  };
}
