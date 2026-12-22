/**
 * How `<helm-rank>` (`panel-kit.ts`) takes a new list of items while the
 * user has their own order: the agent pushed one (update_panel data), or a
 * reload brought back what the user did before. Plain JavaScript, put into
 * the kit's script as it is, and tested by itself.
 *
 * mergeRank(current, incoming, removed, edited) gives {order, removed}:
 * - Until the user has changed anything (edited false), the agent's order.
 * - After, the user's order of the items both lists hold; an item new in
 *   the agent's list goes after the nearest item before it there that is
 *   shown (first, if none); one the agent no longer lists is gone.
 * - What the user removed stays removed while the agent still lists it,
 *   and is forgotten once it does not.
 *
 * placeBack(shown, place) gives the index a removed item is restored at,
 * from the ids beside it when it was removed ({before, after}, null at an
 * end): after the one it followed, if still shown; else before the one it
 * preceded; else first, if it was first; else the end.
 */
export const RANK_MERGE = String.raw`
function mergeRank(current, incoming, removed, edited) {
  const listed = new Set(incoming);
  const gone = removed.filter((id) => listed.has(id));
  const out = edited
    ? current.filter((id) => listed.has(id) && !gone.includes(id))
    : [];
  const shown = new Set(out);
  incoming.forEach((id, index) => {
    if (shown.has(id) || gone.includes(id)) return;
    let at = edited ? 0 : out.length;
    if (edited) {
      for (let back = index - 1; back >= 0; back--) {
        const found = out.indexOf(incoming[back]);
        if (found >= 0) {
          at = found + 1;
          break;
        }
      }
    }
    out.splice(at, 0, id);
    shown.add(id);
  });
  return { order: out, removed: gone };
}
function placeBack(shown, place) {
  if (!place) return shown.length;
  const before = place.before === null ? -1 : shown.indexOf(place.before);
  if (before >= 0) return before + 1;
  const after = place.after === null ? -1 : shown.indexOf(place.after);
  if (after >= 0) return after;
  return place.before === null ? 0 : shown.length;
}
`;
