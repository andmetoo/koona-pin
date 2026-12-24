// The editor's rules without the page: tags as the app keeps them, what changed, what a change made in
// the app meanwhile does to the fields, and the names to suggest.
import { collectionColor } from "./search-model.js";

export const FIELDS = ["title", "collection_id", "tags", "notes"];

/** A comma ends a tag, the Chinese and Japanese ones too, as in the app. */
const SEPARATORS = /[,，、]/;
/** Tags are kept lower case, without spaces around them; each once. */
export function addTags(tags, text, language) {
  const next = [...tags];
  for (const part of text.split(SEPARATORS)) {
    const tag = part.trim().toLocaleLowerCase(language);
    if (tag && !next.includes(tag)) next.push(tag);
  }
  return next;
}
export const endsTag = (text) => SEPARATORS.test(text);

/** A title in one line, as its field holds it: a page may give one with line breaks. */
export const oneLine = (title) => title.replace(/\s+/g, " ").trim();
/** A note as its field gives it back: line breaks as «\n», no spaces around. */
const plain = (value) => (typeof value === "string" ? value.replace(/\r\n?/g, "\n").trim() : value);
const same = (a, b) => (Array.isArray(a) ? a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n") : plain(a) === plain(b));

/** The fields the person changed: only they go to the app, the tags with the ones shown (`tags_before`). */
export function changes(shown, values) {
  const changed = {};
  for (const name of FIELDS) {
    // A note too long for the editor is not shown and never sent.
    if (shown[name] === null && name === "notes") continue;
    const title = name === "title";
    const value = title ? oneLine(values.title) : values[name];
    if (!same(title ? oneLine(shown.title) : shown[name], value)) changed[name] = value;
  }
  if (changed.tags) changed.tags_before = shown.tags;
  return changed;
}

/**
 * The link changed in the app (or by sync) while the editor was open. `edits` are the person's, `before`
 * what the editor showed, `now` the fresh values. An edit of a field nobody else touched stays and can be
 * sent again; of a field changed on both sides the app's value is shown and named in `lost`, and so is a
 * chosen collection that is gone. A title that came from the site just after the save (`untouched`) does
 * not count: the one the person typed wins, as in the app. Nor do tags: the ones added and taken off here
 * are added to and taken off the ones there now.
 */
export function merge(before, edits, now, collections = []) {
  const values = {};
  const lost = [];
  for (const name of FIELDS) {
    const mine = name in edits;
    if (name === "tags" && mine) {
      const kept = now.tags.filter((tag) => edits.tags.includes(tag) || !before.tags.includes(tag));
      values.tags = [...kept, ...edits.tags.filter((tag) => !before.tags.includes(tag) && !kept.includes(tag))];
      continue;
    }
    const missing = name === "collection_id" && mine && edits[name] !== null && !collections.some((c) => c.id === edits[name]);
    const site = name === "title" && now.untouched;
    const theirs = missing || (!site && !same(before[name] ?? "", now[name] ?? ""));
    values[name] = mine && !theirs ? edits[name] : now[name];
    if (mine && theirs && !same(edits[name], now[name] ?? "")) lost.push(name);
  }
  return { values, lost };
}

const MOST = 6;
/** Tags of the library for what is typed: those that begin with it, then those that hold it; most used first. */
export function suggest(known, tags, typed, language) {
  const text = typed.trim().toLocaleLowerCase(language);
  if (!text) return [];
  const free = known.filter((tag) => tag !== text && !tags.includes(tag));
  const first = free.filter((tag) => tag.startsWith(text));
  return [...first, ...free.filter((tag) => !tag.startsWith(text) && tag.includes(text))].slice(0, MOST);
}

/** Collections as the app lists them, a nested one after its parent and moved in. */
export function collectionOptions(collections) {
  const ids = new Set(collections.map((c) => c.id));
  const children = Map.groupBy(collections, (c) => (ids.has(c.parent_id) ? c.parent_id : null));
  const line = (parent, depth) =>
    (children.get(parent) ?? []).flatMap((c) => [{ id: c.id, name: c.name, label: `${"\u2003".repeat(depth)}${c.name}` }, ...line(c.id, depth + 1)]);
  return line(null, 0);
}

/** The app's palette by name (src/services/collections.ts), light and dark; none: coloured by the id. */
const NAMED = {
  terracotta: ["#c9785a", "#d99272"],
  green: ["#5b8a72", "#7db096"],
  blue: ["#5c77a8", "#8aa3d0"],
  ochre: ["#b59a45", "#d4b862"],
  lilac: ["#8a6ba8", "#b096cc"],
};
export const collectionTint = (collection, dark = false) => NAMED[collection.color]?.[dark ? 1 : 0] ?? collectionColor(collection.id, dark);

/** An address as the header shows it: no scheme, «www.» or lone slash at the end. */
export function shownAddress(url) {
  try {
    const { host, pathname, search } = new URL(url);
    return `${host.replace(/^www\./, "")}${pathname === "/" ? "" : decodeURI(pathname)}${search}`;
  } catch {
    return url;
  }
}
