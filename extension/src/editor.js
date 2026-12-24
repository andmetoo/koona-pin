import { ext, systemName, t, textLanguage } from "./ext.js";
import { talk } from "./native.js";
import { answerState, siteTile } from "./search-model.js";
import { addTags, changes, collectionOptions, collectionTint, endsTag, merge, oneLine, shownAddress, suggest } from "./editor-model.js";
import { button, card, problemCard } from "./notice.js";

// The editor of one saved link: name, collection, tags, note. The app is the only writer; the
// address comes from the worker through storage.session (memory only), under this window's key.
const get = (id) => document.getElementById(id);
const [content, form, title, collection, tagsBox, tag, notes] = ["content", "form", "title", "collection", "tags", "tag", "notes"].map(get);
const dark = matchMedia("(prefers-color-scheme: dark)");
const language = textLanguage();
/** `shown`: the app's values the fields were filled with; `tags`: the ones chosen now. */
const state = { url: "", shown: null, tags: [], collections: [], known: [], picked: -1, saving: false };
let linux = false;
void systemName().then((os) => {
  linux = os === "linux";
  if (os === "mac") get("save-key").textContent = "↩";
});

function translate() {
  document.documentElement.lang = language;
  for (const node of document.querySelectorAll("[data-i18n]")) node.textContent = t(node.dataset.i18n);
  for (const node of document.querySelectorAll("[data-i18n-placeholder]")) node.placeholder = t(node.dataset.i18nPlaceholder);
  for (const node of document.querySelectorAll("[data-i18n-label]")) node.setAttribute("aria-label", t(node.dataset.i18nLabel));
}
function say(id, text) {
  get(id).textContent = text;
  get(id).hidden = !text;
}
/** Something instead of the fields: starting, a problem, a link that is not there. */
function instead(...nodes) {
  form.hidden = true;
  content.hidden = false;
  content.replaceChildren(...nodes);
}
/** Something typed or chosen in the fields that the app does not have. */
const unsaved = () => !form.hidden && (!!tag.value.trim() || Object.keys(changes(state.shown, values())).length > 0);
/** The app comes forward; an editor with something unsaved stays. */
const showApp = async () => {
  await talk({ type: "show" });
  if (!unsaved()) window.close();
};

function problem(kind) {
  const words = { missing: t("statusMissingText"), updateApp: [t("editorUpdateApp"), t("editorUpdateAppText")] };
  instead(problemCard(kind, { linux, again: () => void load(), showApp: () => void showApp(), words }));
}
const notSaved = () => instead(card(t("editorNotSaved"), t("editorNotSavedText"), button(t("editorClose"), () => window.close())));

async function load() {
  // The app may be starting in the tray: say so if the answer is slow.
  const slow = setTimeout(() => {
    if (!form.hidden) return;
    const line = document.createElement("p");
    line.className = "status";
    line.textContent = t("searchStarting");
    instead(line);
  }, 300);
  const reply = await talk({ type: "get_bookmark", url: state.url });
  clearTimeout(slow);
  // Typed while the shown link was being read again: that stays.
  if (unsaved() || state.saving) return;
  const kind = answerState(reply);
  if (kind !== "results") return problem(kind);
  if (!reply.saved) return notSaved();
  take(reply);
  fill(reply.bookmark);
  say("note", "");
  say("failed", "");
  content.hidden = true;
  form.hidden = false;
  title.focus();
  title.select();
}

/** The app's side of an answer: the values to compare with, and the names to choose from. */
function take(reply) {
  state.shown = reply.bookmark;
  state.collections = reply.collections;
  state.known = reply.tags;
  const site = siteTile(reply.bookmark.domain);
  get("tile").textContent = site.letter;
  get("tile").style.background = site.color;
  get("address").textContent = shownAddress(reply.bookmark.url);
  get("address").title = reply.bookmark.url;
  const none = new Option(t("editorNoCollection"), "");
  collection.replaceChildren(none, ...collectionOptions(reply.collections).map((c) => new Option(c.label, String(c.id))));
}
function fill(values) {
  title.value = oneLine(values.title);
  collection.value = values.collection_id === null ? "" : String(values.collection_id);
  state.tags = [...values.tags];
  // A note too long for this window stays in the app.
  get("notes-row").hidden = values.notes === null;
  notes.value = values.notes ?? "";
  paintDot();
  for (const node of tagsBox.querySelectorAll(".tag")) node.remove();
  renderTags();
}
const values = () => ({
  title: title.value,
  collection_id: collection.value ? Number(collection.value) : null,
  tags: state.tags,
  notes: notes.value,
});

function paintDot() {
  const chosen = state.collections.find((c) => String(c.id) === collection.value);
  get("dot").hidden = !chosen;
  if (chosen) get("dot").style.background = collectionTint(chosen, dark.matches);
}
function renderTags() {
  // The chips that stay keep their buttons, and the focus on them.
  const there = new Set();
  for (const node of tagsBox.querySelectorAll(".tag")) {
    if (state.tags.includes(node.dataset.name)) there.add(node.dataset.name);
    else node.remove();
  }
  for (const name of state.tags.filter((x) => !there.has(x))) {
    const chip = document.createElement("span");
    chip.className = "tag";
    chip.dataset.name = name;
    const text = document.createElement("span");
    text.textContent = name;
    const remove = button("×", () => {
      state.tags = state.tags.filter((x) => x !== name);
      renderTags();
      tag.focus();
    });
    remove.setAttribute("aria-label", t("editorRemoveTag", name));
    // Leaving the field would first add what is typed there.
    remove.addEventListener("mousedown", (event) => event.preventDefault());
    chip.append(text, remove);
    tag.before(chip);
  }
  renderSuggestions();
}
function renderSuggestions() {
  const names = suggest(state.known, state.tags, tag.value, language);
  state.picked = Math.min(state.picked, names.length - 1);
  get("suggestions").replaceChildren(
    ...names.map((name, index) => {
      const node = button(name, () => add(name));
      node.id = `suggestion-${index}`;
      node.tabIndex = -1;
      node.setAttribute("role", "option");
      node.setAttribute("aria-selected", String(index === state.picked));
      // The field keeps the focus, or leaving it would add what is typed so far.
      node.addEventListener("mousedown", (event) => event.preventDefault());
      return node;
    }),
  );
  tag.setAttribute("aria-expanded", String(names.length > 0));
  if (state.picked >= 0) tag.setAttribute("aria-activedescendant", `suggestion-${state.picked}`);
  else tag.removeAttribute("aria-activedescendant");
  return names;
}
function add(text) {
  state.tags = addTags(state.tags, text, language);
  state.picked = -1;
  tag.value = "";
  renderTags();
}

/** Sends what changed. A change made meanwhile to other fields does not stop it. */
async function save() {
  if (state.saving) return;
  if (tag.value.trim()) add(tag.value);
  const empty = !title.value.trim();
  say("title-error", empty ? t("editorTitleRequired") : "");
  title.setAttribute("aria-invalid", String(empty));
  if (empty) return title.focus();
  say("failed", "");
  state.saving = true;
  // Nothing can be typed until the answer: it would be lost with the window. Not `disabled`: that
  // takes the focus off the button.
  let focus = document.activeElement;
  get("fields").inert = true;
  get("save").setAttribute("aria-disabled", "true");
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const edits = changes(state.shown, values());
      if (!Object.keys(edits).length) return window.close();
      const reply = await talk({ type: "update_bookmark", url: state.url, revision: state.shown.revision, ...edits });
      if (reply.ok) return window.close();
      if (reply.code !== "conflict") return say("failed", t("editorFailed"));
      // Deleted, or its address replaced after a link check: what was typed stays, to be copied.
      if (!reply.saved) return say("failed", t("editorGone"));
      const before = state.shown;
      const merged = merge(before, edits, reply.bookmark, reply.collections);
      take(reply);
      fill(merged.values);
      if (merged.lost.length) {
        const names = { title: "editorName", collection_id: "editorCollection", notes: "editorNotes" };
        const list = new Intl.ListFormat(language, { type: "conjunction" }).format(merged.lost.map((field) => t(names[field])));
        focus = { title, collection_id: collection, notes }[merged.lost[0]];
        return say("note", t("editorChanged", list));
      }
    }
    say("failed", t("editorFailed"));
  } finally {
    state.saving = false;
    get("fields").inert = false;
    get("save").removeAttribute("aria-disabled");
    focus?.focus?.();
    if (!get("failed").hidden) get("failed").scrollIntoView({ block: "nearest" });
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  void save();
});
collection.addEventListener("change", paintDot);
dark.addEventListener("change", paintDot);
title.addEventListener("input", () => {
  say("title-error", "");
  title.removeAttribute("aria-invalid");
});
// An IME (Chinese, Japanese, Korean) builds a character over several keys: its comma ends a tag when
// the character is finished (NP-090).
const typed = () => {
  state.picked = -1;
  if (endsTag(tag.value)) add(tag.value);
  else renderSuggestions();
};
tag.addEventListener("input", (event) => {
  if (!event.isComposing) typed();
});
tag.addEventListener("compositionend", typed);
tag.addEventListener("blur", () => {
  // Still the active element: the window lost the focus, not the field.
  if (tag.value.trim() && document.activeElement !== tag) add(tag.value);
});
tagsBox.addEventListener("mousedown", (event) => {
  if (event.target !== tagsBox) return;
  event.preventDefault();
  tag.focus();
});
tag.addEventListener("keydown", (event) => {
  if (event.isComposing || event.keyCode === 229) return;
  const names = [...get("suggestions").children].map((node) => node.textContent);
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    if (!names.length) return;
    event.preventDefault();
    // Past either end: what is typed, with none chosen.
    const count = names.length + 1;
    state.picked = ((state.picked + 1 + (event.key === "ArrowDown" ? 1 : -1) + count) % count) - 1;
    renderSuggestions();
  } else if (event.key === "Enter" && !event.ctrlKey && !event.metaKey && (tag.value.trim() || state.picked >= 0)) {
    // The tag first; Enter in the empty field saves.
    event.preventDefault();
    add(names[state.picked] ?? tag.value);
  } else if (event.key === "Escape" && tag.value) {
    // Only what is typed goes; the next Esc closes the window.
    event.stopPropagation();
    tag.value = "";
    typed();
  } else if (event.key === "Backspace" && !tag.value && state.tags.length) {
    state.tags = state.tags.slice(0, -1);
    renderTags();
  }
});
/** Whether the key went to an open list. A browser that cannot tell keeps Esc on the list for the list. */
function listOpen(node) {
  if (node !== collection) return false;
  return CSS.supports?.("selector(:open)") ? node.matches(":open") : true;
}
document.addEventListener("keydown", (event) => {
  if (event.isComposing || event.keyCode === 229) return;
  // Esc on the open list of collections closes the list, not the editor with everything typed.
  if (event.key === "Escape") return void (listOpen(event.target) || window.close());
  // From the note, where Enter is a new line, and from the list.
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !form.hidden) {
    event.preventDefault();
    void save();
  }
});
get("cancel").addEventListener("click", () => window.close());
get("open").addEventListener("click", () => void showApp());

translate();
const key = new URLSearchParams(location.search).get("for");
/** From the worker itself when the browser refused to store it. */
async function address() {
  const kept = await ext.storage.session.get(key).catch(() => ({}));
  if (kept[key]?.url) return kept[key].url;
  return (await ext.runtime.sendMessage({ type: "editor-address", key }).catch(() => null))?.url ?? "";
}
// «Edit» again for a link whose editor is open: the window comes forward, and shows the link as it is now.
ext.runtime.onMessage?.addListener((message) => {
  if (message?.type === "editor-again" && message.key === key && state.url && !unsaved() && !state.saving) void load();
});
void address().then((url) => {
  state.url = url;
  return url ? load() : notSaved();
});
