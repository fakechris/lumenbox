/**
 * Delivered files as a person meets them (INV-2740, docs/121 §7): one entry per file, keyed by where it is in the
 * agent's work directory. The newest delivery is the entry; earlier ones are its versions, every one kept and
 * openable (task-deliverables.ts never deletes a snapshot). Until this a revision was a second entry with the same
 * name, and the work panel drew `submit`'s free-text evidence lines with the file style — an absolute path that
 * looked like a file and opened nothing.
 *
 * Both functions are drawn into the page as they are (`toString`, next-delivered-ui.ts), so they use nothing outside
 * themselves: the work directory is passed in.
 */

/** What these read of a delivery: the record (task-deliverables.ts), or the board's narrower copy of it. */
export interface DeliveryRow { id: string; name: string; size?: number; note?: string; at?: string; path?: string; relativePath?: string }

/** One file as listed: the newest delivery, the earlier ones newest first, and the evidence lines that named it. */
export interface DeliveredFile<Row extends DeliveryRow = DeliveryRow> { where: string; name: string; newest: Row; versions: Row[]; said: string[] }

/**
 * Where a delivered file is, relative to the work directory: recorded since INV-2740; an older record under `work` is
 * read from its path; anything else is its name. Never the absolute path.
 */
export function deliveredWhere(item: DeliveryRow, work: string): string {
  if (item.relativePath) return item.relativePath;
  const path = item.path || "", prefix = work.replace(/\/+$/, "") + "/";
  return path.indexOf(prefix) === 0 && path.length > prefix.length ? path.slice(prefix.length) : item.name;
}

/**
 * The deliveries of one task as files, the most recently delivered first, and the evidence lines that are not about
 * one of them, as text with the work directory taken off its paths. A line names a file when it holds the file's
 * path in the box, or its relative path standing as a word of its own; it is folded into that file. `work` is the box's work directory
 * where the records do not say it (a record that has both paths does).
 */
export function deliveredFiles<Row extends DeliveryRow>(items: readonly Row[], evidence: readonly string[], work: string): { files: DeliveredFile<Row>[]; evidence: string[] } {
  let root = work.replace(/\/+$/, "");
  for (const item of items) {
    const tail = item.relativePath ? "/" + item.relativePath : "";
    if (tail && item.path && item.path.length > tail.length && item.path.slice(-tail.length) === tail) { root = item.path.slice(0, -tail.length); break; }
  }
  const files: DeliveredFile<Row>[] = [], byWhere: Record<string, DeliveredFile<Row>> = {};
  for (const item of items) {
    const where = deliveredWhere(item, root);
    const file = byWhere[where];
    if (file === undefined) { byWhere[where] = { where, name: item.name, newest: item, versions: [], said: [] }; files.push(byWhere[where]!); continue; }
    file.versions.unshift(file.newest); file.newest = item; file.name = item.name;
  }
  files.sort((a, b) => String(b.newest.at || "").localeCompare(String(a.newest.at || "")));
  const relative = (line: string): string => line.split(root + "/").join("");
  const rest: string[] = [];
  for (const line of evidence) {
    const shown = relative(String(line)).trim();
    const named = files.find(file => {
      for (let at = shown.indexOf(file.where); at >= 0; at = shown.indexOf(file.where, at + 1)) {
        const before = shown.charAt(at - 1), after = shown.charAt(at + file.where.length);
        if ((at === 0 || /[\s"'`(（「:：]/.test(before)) && (after === "" || /[\s"'`)）」:：,，.。;；—–]/.test(after))) return true;
      }
      return false;
    });
    if (named) named.said.push(shown); else if (shown) rest.push(shown);
  }
  return { files, evidence: rest };
}
