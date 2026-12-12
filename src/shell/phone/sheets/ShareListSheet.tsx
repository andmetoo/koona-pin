import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, ChevronDown, Copy, ExternalLink, FileText, Link2, Share2, Trash2 } from "lucide-react";
import type { Bookmark, Collection, Feed } from "../../../types";
import { viewBookmarks } from "../../../components/bundle/actions";
import { selection, success } from "../../../platform/haptics";
import { shareListFile, shareListLink } from "../../../platform/share";
import { ADDME_TERMS_URL, BUNDLE_PREFS, type BundleLicense, bundleLicenseShort, isBundleLicense, TITLE_LEN } from "../../../services/bundle";
import { bundleApi, type BundleModel, type PublishedList, type PublishVisibility } from "../../../services/bundleApi";
import { describeError } from "../../../services/errors";
import { listMarkdown, MAX_BYTES, readDraft, titleFileName } from "../../../services/listText";
import { opener } from "../../../services/opener";
import { savePreference, storedValue } from "../../../services/preferences";
import { usePhone } from "../PhoneContext";
import { Button } from "../ui/buttons";
import { Field, Segmented, Toggle } from "../ui/controls";
import { PhIcon } from "../ui/icons";
import { Sheet } from "../ui/Sheet";
import { Shelf, ShelfRow } from "../ui/Shelf";
import "./shareList.css";

export type ShareListScope =
  | { kind: "collection"; collection: Collection; only?: boolean }
  | { kind: "favorites" }
  | { kind: "all" }
  | { kind: "feed"; feed: Feed };

export type ShareListSheetProps = { scope: ShareListScope };

/**
 * Mobile bundle / share sheet: exports the active collection, Favorites, All bookmarks, or a feed
 * as an `addme.dev` shortlink, a native `.kpin` file share, or Markdown, keeping actions pinned in
 * the sticky footer even when author fields expand.
 */
export function ShareListSheet({ props: { scope } }: { props: ShareListSheetProps }) {
  const { app } = usePhone();
  const { t, i18n, say } = app;
  const openUrl = opener(say);

  const defaultTitle = useMemo(() => {
    if (scope.kind === "collection") return scope.collection.name;
    if (scope.kind === "favorites") return t("nav.favorites");
    if (scope.kind === "feed") return scope.feed.title || scope.feed.feed_title || scope.feed.url;
    return t("phone.shareList.allBookmarks");
  }, [scope, t]);

  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [loading, setLoading] = useState(scope.kind !== "feed");
  const [title, setTitle] = useState(defaultTitle);
  const [description, setDescription] = useState("");
  const [authorName, setAuthorName] = useState(() => storedValue(BUNDLE_PREFS.authorName) ?? "");
  const [authorUrl, setAuthorUrl] = useState(() => storedValue(BUNDLE_PREFS.authorUrl) ?? "");
  const [authorBio, setAuthorBio] = useState(() => storedValue(BUNDLE_PREFS.authorBio) ?? "");
  const [homepage, setHomepage] = useState("");
  const [license, setLicense] = useState<BundleLicense>(() => {
    const saved = storedValue(BUNDLE_PREFS.license);
    return isBundleLicense(saved) ? saved : "CC-BY-4.0";
  });
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [includeNotes, setIncludeNotes] = useState(false);
  const [visibility, setVisibility] = useState<PublishVisibility>("unlisted");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [created, setCreated] = useState<PublishedList | null>(null);
  const inFlight = useRef(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setError("");
    setCreated(null);
    if (scope.kind === "feed") {
      setBookmarks([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const filter =
      scope.kind === "collection"
        ? { collectionId: scope.collection.id, onlyCollection: !!scope.only }
        : scope.kind === "favorites"
          ? { onlyFavorites: true }
          : {};
    void viewBookmarks(filter)
      .then((items) => {
        if (!cancelled) {
          setBookmarks(items);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(describeError(err));
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [scope]);

  const itemCount = scope.kind === "feed" ? 1 : bookmarks.length;
  const hasNotes = scope.kind !== "feed" && bookmarks.some((b) => !!b.notes?.trim());
  const effectiveTitle = title.trim() || defaultTitle;

  const invalidate = () => {
    setError("");
    setCreated(null);
  };

  const model: BundleModel = useMemo(() => {
    const items =
      scope.kind === "feed"
        ? [{ kind: "feed" as const, uid: scope.feed.uid }]
        : bookmarks.map((b) => ({ kind: "bookmark" as const, id: b.id, use_note: includeNotes }));
    const origin =
      scope.kind === "collection"
        ? { kind: "collection" as const, id: scope.collection.id }
        : scope.kind === "feed"
          ? { kind: "feeds" as const }
          : { kind: "links" as const };
    return {
      title: effectiveTitle,
      description,
      author_name: authorName,
      ...(authorUrl.trim() ? { author_url: authorUrl.trim() } : {}),
      ...(authorBio.trim() ? { author_bio: authorBio.trim() } : {}),
      ...(homepage.trim() ? { homepage: homepage.trim() } : {}),
      license,
      feeds_section: t("bundle.feeds"),
      links_word: t("bundle.linksWord"),
      sections: items.length
        ? [
            {
              name: scope.kind === "collection" ? scope.collection.name : scope.kind === "feed" ? t("bundle.feeds") : t("bundle.links"),
              origin,
              items,
            },
          ]
        : [],
    };
  }, [scope, bookmarks, effectiveTitle, description, authorName, authorUrl, authorBio, homepage, license, includeNotes, t]);

  const megabytes = (n: number) =>
    new Intl.NumberFormat(i18n.language, { style: "unit", unit: "megabyte", maximumFractionDigits: 1 }).format(n / 1024 / 1024);

  const buildListText = async (): Promise<string | null> => {
    const result = await bundleApi.build(model);
    if (!alive.current) return null;
    if (result.too_big !== null) {
      setError(result.too_big > MAX_BYTES ? t("bundle.tooBig", { size: megabytes(result.too_big) }) : t("bundle.tooBigNoSize"));
      return null;
    }
    if (result.items === 0) {
      setError(t("bundle.nothingToShare"));
      return null;
    }
    return result.text;
  };

  const runAction = async (fn: () => Promise<void>) => {
    if (loading || itemCount === 0 || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (err) {
      if (alive.current) setError(describeError(err));
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const createLink = () =>
    runAction(async () => {
      const text = await buildListText();
      if (!text) return;
      const published = await bundleApi.publish(text, visibility);
      if (!alive.current) return;
      setCreated(published);
      const copied = (await navigator.clipboard?.writeText(published.url).then(() => true, () => false)) ?? false;
      if (!alive.current) return;
      void success();
      say(t(copied ? "bundle.linkCreated" : "bundle.linkCreatedNoCopy", { url: published.url }));
    });

  const sendFile = () =>
    runAction(async () => {
      const text = await buildListText();
      if (!text) return;
      const outcome = await shareListFile(titleFileName(effectiveTitle), text, effectiveTitle);
      if (!alive.current || outcome === "cancelled") return;
      void success();
      say(t(outcome === "shared" ? "phone.shareList.fileShared" : "phone.shareList.fileDownloaded"));
    });

  const copyMarkdown = () =>
    runAction(async () => {
      const text = await buildListText();
      if (!text) return;
      const md = listMarkdown(readDraft(text), t("bundle.feedWord"));
      await navigator.clipboard.writeText(md);
      if (!alive.current) return;
      void success();
      say(t("phone.shareList.copied"));
    });

  const shareCreatedLink = () =>
    runAction(async () => {
      if (!created) return;
      const outcome = await shareListLink(created.url, effectiveTitle);
      if (!alive.current || outcome === "cancelled") return;
      if (outcome === "copied") {
        void success();
        say(t("bundle.linkCreated", { url: created.url }));
      } else {
        void selection();
      }
    });

  const copyCreatedLink = async () => {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.url);
      if (!alive.current) return;
      void selection();
      say(t("bundle.linkCreated", { url: created.url }));
    } catch {
      if (alive.current) setError(t("notice.copyFailed"));
    }
  };

  const deleteCreatedLink = () =>
    runAction(async () => {
      if (!created?.delete_token) return;
      await bundleApi.deletePublished(created.id, created.delete_token);
      if (!alive.current) return;
      setCreated(null);
      void success();
      say(t("bundle.linkDeleted"));
    });

  const footer =
    !loading && itemCount > 0 ? (
      <>
        {!created && (
          <Button kind="primary" block icon={Link2} disabled={busy} onClick={createLink}>
            {t("phone.shareList.createLink")}
          </Button>
        )}
        <div className="sl-secondary-actions">
          <Button compact kind="clear" icon={Share2} disabled={busy} onClick={sendFile}>
            {t("phone.shareList.sendFile")}
          </Button>
          <Button compact kind="clear" icon={FileText} disabled={busy} onClick={copyMarkdown}>
            {t("phone.shareList.copyMarkdown")}
          </Button>
        </div>
      </>
    ) : null;

  const licenseShort = bundleLicenseShort(license, t);

  return (
    <Sheet
      variant="detached"
      label={t("phone.shareList.title")}
      title={t("phone.shareList.title")}
      subtitle={itemCount > 0 ? `${t("bundle.items", { count: itemCount })} · ${licenseShort}` : undefined}
      footer={footer}
      className="sl-sheet"
    >
      {loading ? (
        <div className="sl-empty" aria-busy="true">
          {t("lists.reading")}
        </div>
      ) : itemCount === 0 ? (
        <div className="sl-empty">{t("phone.shareList.empty")}</div>
      ) : (
        <>
          <Field
            label={t("bundle.titleLabel")}
            maxLength={TITLE_LEN}
            value={title}
            onChange={(value) => {
              invalidate();
              setTitle(value);
            }}
          />

          <button
            type="button"
            className="sl-disclosure ph-hit"
            aria-expanded={detailsOpen}
            onClick={() => {
              void selection();
              setDetailsOpen((open) => !open);
            }}
          >
            <span>{t("phone.shareList.authorDetails")}</span>
            <PhIcon icon={ChevronDown} at="field" />
          </button>

          {detailsOpen && (
            <div className="sl-details">
              <Field
                label={t("bundle.description")}
                multiline
                rows={1}
                maxLength={2000}
                value={description}
                onChange={(value) => {
                  invalidate();
                  setDescription(value);
                }}
              />
              <Field
                label={t("bundle.author")}
                maxLength={120}
                value={authorName}
                onChange={(value) => {
                  invalidate();
                  setAuthorName(value);
                  void savePreference(BUNDLE_PREFS.authorName, value);
                }}
              />
              <Field
                label={t("bundle.authorUrl")}
                type="url"
                maxLength={500}
                value={authorUrl}
                onChange={(value) => {
                  invalidate();
                  setAuthorUrl(value);
                  void savePreference(BUNDLE_PREFS.authorUrl, value);
                }}
              />
              <Field
                label={t("bundle.authorBio")}
                maxLength={200}
                value={authorBio}
                onChange={(value) => {
                  invalidate();
                  setAuthorBio(value);
                  void savePreference(BUNDLE_PREFS.authorBio, value);
                }}
              />
              <Field
                label={t("bundle.homepage")}
                type="url"
                maxLength={500}
                value={homepage}
                onChange={(value) => {
                  invalidate();
                  setHomepage(value);
                }}
              />
              <label className="ph-field sl-select-field">
                <span className="ph-field-label">{t("bundle.license")}</span>
                <span className="sl-select-wrap">
                  <select
                    aria-label={t("bundle.license")}
                    value={license}
                    onChange={(e) => {
                      const next = e.target.value;
                      if (!isBundleLicense(next)) return;
                      invalidate();
                      setLicense(next);
                      void savePreference(BUNDLE_PREFS.license, next);
                    }}
                  >
                    <option value="CC-BY-4.0">{t("bundle.licenseCcBy")}</option>
                    <option value="CC0-1.0">{t("bundle.licenseCc0")}</option>
                    <option value="">{t("bundle.licenseNone")}</option>
                  </select>
                  <PhIcon icon={ChevronDown} at="field" />
                </span>
              </label>
            </div>
          )}

          {hasNotes && (
            <Shelf>
              <ShelfRow
                title={t("phone.shareList.includeNotes")}
                trailing={
                  <Toggle
                    checked={includeNotes}
                    onChange={(next) => {
                      void selection();
                      invalidate();
                      setIncludeNotes(next);
                    }}
                    label={t("phone.shareList.includeNotes")}
                  />
                }
              />
            </Shelf>
          )}

          <div className="sl-vis">
            <Segmented<PublishVisibility>
              label={t("phone.shareList.createLink")}
              value={visibility}
              onChange={(next) => {
                void selection();
                invalidate();
                setVisibility(next);
              }}
              options={[
                { value: "unlisted", label: t("phone.shareList.unlisted") },
                { value: "community", label: t("phone.shareList.community") },
              ]}
            />
            <p className="ph-meta sl-vis-hint">
              {t(visibility === "community" ? "phone.shareList.communityHint" : "phone.shareList.unlistedHint")}
            </p>
            <div className="sl-terms-box">
              <p className="ph-meta sl-terms-hint">{t("bundle.publishTerms")}</p>
              <button type="button" className="sl-terms-link ph-hit" onClick={() => openUrl(ADDME_TERMS_URL)}>
                <span>{t("bundle.publishTermsLink")}</span>
                <PhIcon icon={ExternalLink} at="field" />
              </button>
            </div>
          </div>

          {error && (
            <div role="alert" className="sl-error">
              <PhIcon icon={AlertCircle} at="field" />
              <span>{error}</span>
            </div>
          )}

          {created && (
            <div className="sl-created" data-share-created>
              <div className="sl-created-head">
                <span className="ph-headline">{t("phone.shareList.createdTitle")}</span>
                <span className="sl-created-badge">
                  {t(created.visibility === "community" ? "phone.shareList.community" : "phone.shareList.unlisted")}
                </span>
              </div>
              <p className="sl-created-url" data-user-text>
                {created.url}
              </p>
              <div className="sl-created-actions">
                <Button compact kind="primary" icon={Share2} onClick={shareCreatedLink}>
                  {t("phone.shareList.shareLink")}
                </Button>
                <Button compact kind="clear" icon={Copy} onClick={copyCreatedLink}>
                  {t("common.copy")}
                </Button>
                <Button compact kind="clear" icon={ExternalLink} onClick={() => openUrl(created.url)}>
                  {t("common.open")}
                </Button>
                {created.delete_token && (
                  <Button compact kind="clear" icon={Trash2} disabled={busy} onClick={deleteCreatedLink}>
                    {t("bundle.deleteLink")}
                  </Button>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </Sheet>
  );
}
