import type { ChangeDone } from "./api";

/**
 * Where each line about a change leads, or null: once per folder or map, on the last line about
 * it, and nowhere for the page the reader is on.
 */
export function changeLinks(done: ChangeDone[], here: string): Array<string | null> {
  const places = done.map(({ folder_id, map_id }) =>
    map_id ? { page: `reading-maps/${map_id}`, href: `/?map=${map_id}` } : folder_id ? { page: `folders/${folder_id}`, href: `/?folder=${folder_id}` } : null,
  );
  return places.map((place, index) =>
    !place || place.page === here || places.slice(index + 1).some((later) => later?.page === place.page) ? null : place.href,
  );
}
