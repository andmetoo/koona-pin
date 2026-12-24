import { FormEvent, Fragment, KeyboardEvent, useEffect, useRef, useState } from "react";
import { AlertCircle, ExternalLink } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Bookmark, Collection } from "../../types";
import { type BookmarkChanges, changesOf } from "../../services/bookmarkChanges";
import { describeError } from "../../services/errors";
import { shortcut } from "../../services/keys";
import { Icon } from "../icons";
import { Button } from "../ui/Button";
import { Field } from "../ui/Controls";
import { Kbd } from "../ui/Hint";
import { Preview, SiteMark } from "./Bookmarks";
import { CollectionSelect, TagInput } from "./Fields";
import { shortUrl } from "../reader/BookmarkCardHeader";

/** The last `fieldRequest` an editor served (`useEditing` numbers them and never reuses one). */
let servedFieldRequest = 0;

/**
 * The bookmark editor of frame 16: preview, page, title, collection, tags,
 * note. An empty title is marked on the field; a failed save shows the reason
 * above the buttons and keeps everything typed (frame 12).
 */
export function BookmarkEditor({
  bookmark,
  fieldRequest = 0,
  field = "notes",
  collections,
  onSave,
  onOpen,
  onDelete,
  onCancel,
}: {
  bookmark: Bookmark;
  /**
   * Opened for a field, not the title: the caret at the end of the note (the note marker, #410) or
   * in the tags («Add tag…»). Grows with each such open, so an editor already open moves its caret too.
   */
  fieldRequest?: number;
  /** The field that request is for: the note, or the tags («Add tag…» of the card menu). */
  field?: "notes" | "tags";
  collections: Collection[];
  onSave: (data: BookmarkChanges) => Promise<void>;
  onOpen: (url: string) => void;
  onDelete: (bookmark: Bookmark) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const form = useRef<HTMLFormElement>(null);
  const titleField = useRef<HTMLInputElement>(null);
  const notesField = useRef<HTMLTextAreaElement>(null);
  // A request is served once: an editor remounted with it (moving to the drawer) leaves the caret be.
  const toField = fieldRequest > servedFieldRequest;
  const tagsField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const target = field === "tags" ? tagsField.current : notesField.current;
    if (!toField || !target) return;
    servedFieldRequest = fieldRequest;
    target.focus();
    if (target instanceof HTMLTextAreaElement) target.setSelectionRange(target.value.length, target.value.length);
  }, [fieldRequest]);
  /** The draft starts from this one, whatever `bookmark` becomes later. */
  const [opened] = useState(bookmark);
  const [title, setTitle] = useState(bookmark.title);
  const [description, setDescription] = useState(bookmark.description ?? "");
  const [notes, setNotes] = useState(bookmark.notes ?? "");
  const [collection, setCollection] = useState<number | null>(bookmark.collection_id ?? null);
  const [tags, setTags] = useState(bookmark.tags ?? []);
  const [titleError, setTitleError] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (!title.trim()) {
      setTitleError(t("editor.titleRequired"));
      titleField.current?.focus();
      return;
    }
    setSaving(true);
    setError("");
    try {
      await onSave(changesOf(opened, { title, description, notes, collection_id: collection, tags }));
    } catch (err) {
      setError(describeError(err));
    } finally {
      setSaving(false);
    }
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      // Leaving the field first adds a tag still being typed.
      (document.activeElement as HTMLElement | null)?.blur();
      window.setTimeout(() => form.current?.requestSubmit());
    }
  };

  return (
    <form ref={form} noValidate className="flex flex-col gap-4" onSubmit={submit} onKeyDown={onKeyDown}>
      <div className="flex items-center gap-3">
        <button
          type="button"
          data-preview
          onClick={() => onOpen(bookmark.url)}
          aria-label={t("card.open", { title: bookmark.title })}
          className="aspect-[16/10] w-[144px] shrink-0 overflow-hidden rounded-xl bg-hover"
        >
          <Preview b={bookmark} />
        </button>
        <button
          type="button"
          onClick={() => onOpen(bookmark.url)}
          title={bookmark.url}
          className="flex min-w-0 flex-1 items-start gap-2 text-left text-sm text-accent hover:underline"
        >
          <span className="mt-0.5 shrink-0">
            <SiteMark b={bookmark} />
          </span>
          <span className="line-clamp-2 min-w-0 break-words">
            {shortUrl(bookmark.url)
              .split("/")
              .map((part, i) => (
                <Fragment key={i}>
                  {i > 0 && (
                    <>
                      /<wbr />
                    </>
                  )}
                  {part}
                </Fragment>
              ))}
          </span>
          <Icon icon={ExternalLink} size={14} className="mt-0.5 shrink-0" />
        </button>
      </div>
      <Field label={t("editor.title")} error={titleError}>
        {(id, note) => (
          <input
            ref={titleField}
            id={id}
            autoFocus={!toField}
            value={title}
            aria-invalid={!!titleError}
            aria-describedby={note}
            onChange={(e) => {
              setTitle(e.target.value);
              setTitleError("");
            }}
            className="field"
          />
        )}
      </Field>
      <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-3">
        <Field label={t("editor.collection")}>
          {(id) => <CollectionSelect id={id} value={collection} collections={collections} onChange={setCollection} />}
        </Field>
        <Field label={t("editor.tags")}>{(id) => <TagInput id={id} tags={tags} onChange={setTags} inputRef={tagsField} />}</Field>
      </div>
      <Field label={t("editor.description")}>
        {(id) => (
          <textarea
            id={id}
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t("editor.descriptionPlaceholder")}
            className="field resize-y"
          />
        )}
      </Field>
      <Field label={t("editor.notes")}>
        {(id) => (
          <textarea
            ref={notesField}
            id={id}
            rows={3}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={t("editor.notesPlaceholder")}
            className="field resize-y"
          />
        )}
      </Field>
      {error && (
        <div role="alert" className="flex gap-2 rounded-xl bg-danger-soft px-3 py-2.5 text-sm text-on-danger-soft">
          <Icon icon={AlertCircle} size={15} className="mt-0.5 shrink-0" />
          <p>
            {t("editor.saveFailed")} <span className="text-xs opacity-80">{error}</span>
          </p>
        </div>
      )}
      <footer data-editor-actions className="flex flex-wrap items-center gap-2 gap-y-2">
        <button type="button" onClick={() => onDelete(bookmark)} className="mr-auto text-sm text-muted hover:text-ink">
          {t("card.delete")}
        </button>
        <Button size="lg" onClick={onCancel}>
          {t("editor.cancel")}
        </Button>
        <Button variant="primary" size="lg" type="submit" disabled={saving} aria-keyshortcuts="Control+Enter">
          {saving ? t("editor.saving") : error ? t("editor.saveAgain") : t("editor.save")}
          {!saving && !error && (
            <span aria-hidden>
              <Kbd tone="accent">{shortcut("↵")}</Kbd>
            </span>
          )}
        </Button>
      </footer>
    </form>
  );
}
