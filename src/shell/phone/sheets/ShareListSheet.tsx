import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, ChevronDown, Copy, ExternalLink, FileText, Link2, Share2, Trash2, X } from "lucide-react";
import type { Bookmark, Collection, Feed } from "../../../types";
import { viewBookmarks } from "../../../components/bundle/actions";
import { selection, success } from "../../../platform/haptics";
import { shareListFile, shareListLink } from "../../../platform/share";
import {
  ADDME_TERMS_URL,
  AUTHOR_LINKS_MAX,
  type AuthorLink,
  BUNDLE_PREFS,
  type BundleLicense,
  bundleLicenseShort,
  isBundleLicense,
  parseStoredAuthorLinks,
  TITLE_LEN,
} from "../../../services/bundle";
import { bundleApi, type AddmeAuthStatus, type BundleModel, type PublishedList, type PublishVisibility } from "../../../services/bundleApi";
import { describeError, toCommandError } from "../../../services/errors";
import { composing } from "../../../services/ime";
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

  const scopeKey =
    scope.kind === "collection"
      ? `collection:${scope.collection.id}:${scope.only ? 1 : 0}`
      : scope.kind === "feed"
        ? `feed:${scope.feed.uid}`
        : scope.kind;

  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [loading, setLoading] = useState(scope.kind !== "feed");
  const [title, setTitle] = useState(defaultTitle);
  const [titleEdited, setTitleEdited] = useState(false);
  const [description, setDescription] = useState("");
  const [icon, setIcon] = useState("");
  const [authorName, setAuthorName] = useState(() => storedValue(BUNDLE_PREFS.authorName) ?? "");
  const [authorUrl, setAuthorUrl] = useState(() => storedValue(BUNDLE_PREFS.authorUrl) ?? "");
  const [authorBio, setAuthorBio] = useState(() => storedValue(BUNDLE_PREFS.authorBio) ?? "");
  const [authorLinks, setAuthorLinks] = useState<AuthorLink[]>(() => parseStoredAuthorLinks(storedValue(BUNDLE_PREFS.authorLinks)));
  const [homepage, setHomepage] = useState("");
  const [license, setLicense] = useState<BundleLicense>(() => {
    const saved = storedValue(BUNDLE_PREFS.license);
    return isBundleLicense(saved) ? saved : "CC-BY-4.0";
  });
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [excludedIds, setExcludedIds] = useState<Set<number>>(() => new Set());
  const [customNotes, setCustomNotes] = useState<Record<number, string>>({});
  const [includeNotes, setIncludeNotes] = useState(false);
  const [visibility, setVisibility] = useState<PublishVisibility>("unlisted");
  const [addmeAuth, setAddmeAuth] = useState<AddmeAuthStatus | null>(null);
  const [authPrompt, setAuthPrompt] = useState<{ step: "email" | "code"; email: string; code: string; busy: boolean; error: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [created, setCreated] = useState<PublishedList | null>(null);
  const inFlight = useRef(false);
  const authOpRef = useRef(0);
  const authBusyRef = useRef(false);
  const alive = useRef(true);
  const isSupporter = Boolean(app.supporter?.plan || addmeAuth?.is_supporter);
  const showAuthorTier = Boolean(app.supporter?.available || isSupporter);
  const dismissAuthPrompt = () => {
    authOpRef.current += 1;
    authBusyRef.current = false;
    setAuthPrompt(null);
  };

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    const op = authOpRef.current;
    void bundleApi
      .getAuthStatus()
      .then((st) => alive.current && authOpRef.current === op && setAddmeAuth(st))
      .catch(() => {});
  }, [app.supporter?.plan]);

  useEffect(() => {
    if (!showAuthorTier && visibility === "author") setVisibility("unlisted");
  }, [showAuthorTier, visibility]);

  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const defaultTitleRef = useRef(defaultTitle);
  defaultTitleRef.current = defaultTitle;

  useEffect(() => {
    if (!titleEdited) setTitle(defaultTitle);
  }, [defaultTitle, titleEdited]);

  useEffect(() => {
    let cancelled = false;
    const currentScope = scopeRef.current;
    setError("");
    setCreated(null);
    setTitle(defaultTitleRef.current);
    setTitleEdited(false);
    setExcludedIds(new Set());
    setCustomNotes({});
    setCustomizeOpen(false);
    dismissAuthPrompt();
    if (currentScope.kind === "feed") {
      setBookmarks([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const filter =
      currentScope.kind === "collection"
        ? { collectionId: currentScope.collection.id, onlyCollection: !!currentScope.only }
        : currentScope.kind === "favorites"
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
  }, [scopeKey]);

  const viewEmpty = scope.kind !== "feed" && bookmarks.length === 0;
  const includedBookmarks = useMemo(() => bookmarks.filter((b) => !excludedIds.has(b.id)), [bookmarks, excludedIds]);
  const itemCount = scope.kind === "feed" ? 1 : includedBookmarks.length;
  const hasNotes = scope.kind !== "feed" && includedBookmarks.some((b) => !!b.notes?.trim() && !customNotes[b.id]?.trim());
  const effectiveTitle = title.trim() || defaultTitle;

  const invalidate = () => {
    setError("");
    setCreated(null);
  };

  const model: BundleModel = useMemo(() => {
    const items =
      scope.kind === "feed"
        ? [{ kind: "feed" as const, uid: scope.feed.uid }]
        : includedBookmarks.map((b) => {
            const custom = customNotes[b.id];
            return {
              kind: "bookmark" as const,
              id: b.id,
              use_note: includeNotes,
              ...(custom?.trim() ? { custom_note: custom.trim() } : {}),
            };
          });
    const cleanLinks = authorLinks
      .map((l) => ({ ...(l.label.trim() ? { label: l.label.trim() } : {}), url: l.url.trim() }))
      .filter((l) => l.url.length > 0)
      .slice(0, AUTHOR_LINKS_MAX);
    const origin =
      scope.kind === "collection"
        ? { kind: "collection" as const, id: scope.collection.id }
        : scope.kind === "feed"
          ? { kind: "feeds" as const }
          : { kind: "links" as const };
    return {
      title: effectiveTitle,
      description,
      ...(icon.trim() ? { icon: icon.trim() } : {}),
      author_name: authorName,
      ...(authorUrl.trim() ? { author_url: authorUrl.trim() } : {}),
      ...(authorBio.trim() ? { author_bio: authorBio.trim() } : {}),
      ...(cleanLinks.length ? { author_links: cleanLinks } : {}),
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
  }, [scope, includedBookmarks, customNotes, effectiveTitle, description, icon, authorName, authorUrl, authorBio, authorLinks, homepage, license, includeNotes, t]);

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
    if (loading || itemCount === 0 || inFlight.current || authBusyRef.current) return;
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

  const createLink = (targetVisibility: PublishVisibility = visibility) =>
    runAction(async () => {
      if (targetVisibility === "author" && !isSupporter) {
        return;
      }
      const text = await buildListText();
      if (!text) return;
      try {
        const published = await bundleApi.publish(text, targetVisibility);
        if (!alive.current) return;
        setCreated(published);
        const copied = (await navigator.clipboard?.writeText(published.url).then(() => true, () => false)) ?? false;
        if (!alive.current) return;
        void success();
        say(t(copied ? "bundle.linkCreated" : "bundle.linkCreatedNoCopy", { url: published.url }));
      } catch (err) {
        const cmdErr = toCommandError(err);
        if (cmdErr.detail === "publish_auth_required" && targetVisibility === "community") {
          setAddmeAuth({ signed_in: false, email: null, source: "none", is_supporter: Boolean(app.supporter?.plan) });
          setAuthPrompt({ step: "email", email: addmeAuth?.email ?? "", code: "", busy: false, error: "" });
          return;
        }
        throw err;
      }
    });

  const createLinkRef = useRef(createLink);
  createLinkRef.current = createLink;

  const sendAddmeCode = async () => {
    if (!authPrompt || authBusyRef.current || inFlight.current || !authPrompt.email.trim()) return;
    const op = ++authOpRef.current;
    authBusyRef.current = true;
    const targetEmail = authPrompt.email;
    setAuthPrompt({ ...authPrompt, busy: true, error: "" });
    try {
      await bundleApi.sendAuthCode(targetEmail);
      if (alive.current && authOpRef.current === op)
        setAuthPrompt((p) => (p ? { ...p, email: targetEmail, step: "code", busy: false, error: "" } : null));
    } catch (err) {
      if (alive.current && authOpRef.current === op) setAuthPrompt((p) => (p ? { ...p, busy: false, error: describeError(err) } : null));
    } finally {
      if (authOpRef.current === op) authBusyRef.current = false;
    }
  };

  const verifyAddmeAndCreate = async () => {
    if (!authPrompt || authBusyRef.current || inFlight.current || !authPrompt.code.trim()) return;
    const op = ++authOpRef.current;
    authBusyRef.current = true;
    const { email: targetEmail, code: targetCode } = authPrompt;
    setAuthPrompt({ ...authPrompt, busy: true, error: "" });
    try {
      const st = await bundleApi.verifyAuthCode(targetEmail, targetCode);
      if (!alive.current || authOpRef.current !== op) return;
      setAddmeAuth(st);
      authBusyRef.current = false;
      setAuthPrompt(null);
      window.setTimeout(() => {
        if (alive.current && authOpRef.current === op) void createLinkRef.current("community");
      }, 0);
    } catch (err) {
      if (alive.current && authOpRef.current === op) setAuthPrompt((p) => (p ? { ...p, busy: false, error: describeError(err) } : null));
    } finally {
      if (authOpRef.current === op) authBusyRef.current = false;
    }
  };

  const signOutAddme = async () => {
    if (inFlight.current || authBusyRef.current) return;
    const op = ++authOpRef.current;
    await bundleApi.signOutAuth().catch(() => {});
    if (alive.current && authOpRef.current === op)
      setAddmeAuth({ signed_in: false, email: null, source: "none", is_supporter: Boolean(app.supporter?.plan) });
  };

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

  const actionsDisabled = busy || itemCount === 0 || Boolean(authPrompt?.busy);
  const createDisabled = actionsDisabled || (visibility === "author" && !isSupporter);

  const footer =
    !loading && !viewEmpty ? (
      <>
        {!created && (
          <Button kind="primary" block icon={Link2} disabled={createDisabled} onClick={() => void createLink()}>
            {t("phone.shareList.createLink")}
          </Button>
        )}
        <div className="sl-secondary-actions">
          <Button compact kind="clear" icon={Share2} disabled={actionsDisabled} onClick={sendFile}>
            {t("phone.shareList.sendFile")}
          </Button>
          <Button compact kind="clear" icon={FileText} disabled={actionsDisabled} onClick={copyMarkdown}>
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
      subtitle={!viewEmpty ? `${t("bundle.items", { count: itemCount })} · ${licenseShort}` : undefined}
      footer={footer}
      locked={busy || Boolean(authPrompt?.busy)}
      onRequestClose={authPrompt ? dismissAuthPrompt : undefined}
      className="sl-sheet"
    >
      {loading ? (
        <div className="sl-empty" aria-busy="true">
          {t("lists.reading")}
        </div>
      ) : viewEmpty ? (
        error ? (
          <div role="alert" className="sl-error">
            <PhIcon icon={AlertCircle} at="field" />
            <span>{error}</span>
          </div>
        ) : (
          <div className="sl-empty">{t("phone.shareList.empty")}</div>
        )
      ) : (
        <>
          <Field
            label={t("bundle.titleLabel")}
            maxLength={TITLE_LEN}
            value={title}
            onChange={(value) => {
              invalidate();
              setTitleEdited(true);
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
                label={t("bundle.icon")}
                maxLength={16}
                placeholder={t("bundle.iconPlaceholder")}
                value={icon}
                onChange={(value) => {
                  invalidate();
                  setIcon(value);
                }}
              />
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
              <div className="sl-author-links">
                <div className="sl-author-links-head">
                  <span className="ph-meta">{t("bundle.authorLinks")}</span>
                  {authorLinks.length < AUTHOR_LINKS_MAX && (
                    <button
                      type="button"
                      className="sl-inline-action ph-hit"
                      onClick={() => {
                        invalidate();
                        setAuthorLinks([...authorLinks, { label: "", url: "" }]);
                      }}
                    >
                      + {t("bundle.addAuthorLink")}
                    </button>
                  )}
                </div>
                {authorLinks.map((link, idx) => (
                  <div key={idx} className="sl-author-link-row">
                    <Field
                      label={t("bundle.authorLinkLabel")}
                      maxLength={40}
                      value={link.label}
                      onChange={(value) => {
                        invalidate();
                        const next = authorLinks.map((item, i) => (i === idx ? { ...item, label: value } : item));
                        setAuthorLinks(next);
                        void savePreference(BUNDLE_PREFS.authorLinks, JSON.stringify(next.filter((l) => l.label.trim() || l.url.trim())));
                      }}
                    />
                    <Field
                      label={t("bundle.authorLinkUrl")}
                      type="url"
                      maxLength={500}
                      value={link.url}
                      onChange={(value) => {
                        invalidate();
                        const next = authorLinks.map((item, i) => (i === idx ? { ...item, url: value } : item));
                        setAuthorLinks(next);
                        void savePreference(BUNDLE_PREFS.authorLinks, JSON.stringify(next.filter((l) => l.label.trim() || l.url.trim())));
                      }}
                    />
                    <button
                      type="button"
                      className="sl-icon-btn ph-hit"
                      aria-label={t("bundle.remove")}
                      onClick={() => {
                        invalidate();
                        const next = authorLinks.filter((_, i) => i !== idx);
                        setAuthorLinks(next);
                        void savePreference(BUNDLE_PREFS.authorLinks, JSON.stringify(next.filter((l) => l.label.trim() || l.url.trim())));
                      }}
                    >
                      <PhIcon icon={X} at="field" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {scope.kind !== "feed" && bookmarks.length > 0 && (
            <>
              <button
                type="button"
                className="sl-disclosure ph-hit"
                aria-expanded={customizeOpen}
                onClick={() => {
                  void selection();
                  setCustomizeOpen((open) => !open);
                }}
              >
                <span>{t("phone.shareList.customizeLinks")}</span>
                <PhIcon icon={ChevronDown} at="field" />
              </button>
              {customizeOpen && (
                <div className="sl-custom-list" data-share-customize>
                  {bookmarks.map((b) => {
                    const excluded = excludedIds.has(b.id);
                    return (
                      <div key={b.id} className="sl-custom-item">
                        <div className="sl-custom-head">
                          <span className="sl-custom-title" data-user-text>
                            {b.title || b.domain}
                          </span>
                          <Toggle
                            checked={!excluded}
                            label={t("phone.shareList.excludeLink", { title: b.title || b.domain })}
                            onChange={(include) => {
                              void selection();
                              invalidate();
                              setExcludedIds((prev) => {
                                const next = new Set(prev);
                                if (include) next.delete(b.id);
                                else next.add(b.id);
                                return next;
                              });
                            }}
                          />
                        </div>
                        {!excluded && (
                          <Field
                            label={t("bundle.curatorNote")}
                            placeholder={t("bundle.curatorNotePlaceholder")}
                            maxLength={2000}
                            value={customNotes[b.id] ?? ""}
                            onChange={(value) => {
                              invalidate();
                              setCustomNotes((prev) => ({ ...prev, [b.id]: value }));
                            }}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              {itemCount === 0 && <p className="ph-meta sl-vis-hint">{t("phone.shareList.noneSelected")}</p>}
            </>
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
                dismissAuthPrompt();
                setVisibility(next);
              }}
              options={[
                { value: "unlisted", label: t("phone.shareList.unlisted") },
                { value: "community", label: t("phone.shareList.community") },
                ...(showAuthorTier ? [{ value: "author" as const, label: t("phone.shareList.author") }] : []),
              ]}
            />
            {visibility === "author" && !isSupporter && showAuthorTier ? (
              <div className="sl-info" data-share-supporter-info>
                <p className="ph-meta">
                  {t(app.supporter?.store_entitled ? "phone.shareList.linkEmailHint" : "phone.shareList.authorRequiresSupporter")}
                </p>
                <Button
                  compact
                  kind="soft"
                  onClick={() => app.setSurface(app.supporter?.store_entitled ? "signIn" : "supporter")}
                >
                  {t(app.supporter?.store_entitled ? "supporter.signIn" : "bundle.openSupporter")}
                </Button>
              </div>
            ) : (
              <p className="ph-meta sl-vis-hint">
                {t(
                  visibility === "author"
                    ? "phone.shareList.authorHint"
                    : visibility === "community"
                      ? "phone.shareList.communityHint"
                      : "phone.shareList.unlistedHint",
                )}
              </p>
            )}
            <div className="sl-terms-box">
              <p className="ph-meta sl-terms-hint">{t("bundle.publishTerms")}</p>
              <button type="button" className="sl-terms-link ph-hit" onClick={() => openUrl(ADDME_TERMS_URL)}>
                <span>{t("bundle.publishTermsLink")}</span>
                <PhIcon icon={ExternalLink} at="field" />
              </button>
            </div>
          </div>

          {!authPrompt && addmeAuth?.signed_in && addmeAuth.source === "addme" && addmeAuth.email && (
            <div className="sl-auth-signed-in">
              <span className="ph-meta">{t("bundle.addmeSignedInAs", { email: addmeAuth.email })}</span>
              <button type="button" className="sl-inline-action ph-hit" onClick={() => void signOutAddme()}>
                {t("bundle.addmeSignOut")}
              </button>
            </div>
          )}

          {authPrompt && (
            <div className="sl-auth-box" data-share-addme-auth>
              <div className="sl-auth-head">
                <p className="ph-meta">{t("bundle.addmeAuthLead")}</p>
                <button type="button" className="sl-inline-action ph-hit" onClick={dismissAuthPrompt}>
                  {t("common.cancel")}
                </button>
              </div>
              {authPrompt.step === "email" ? (
                <>
                  <Field
                    label={t("bundle.addmeEmailPlaceholder")}
                    type="email"
                    autoFocus
                    disabled={authPrompt.busy}
                    value={authPrompt.email}
                    onChange={(value) => setAuthPrompt({ ...authPrompt, email: value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !composing(e)) void sendAddmeCode();
                    }}
                  />
                  <Button kind="primary" block disabled={authPrompt.busy || !authPrompt.email.trim()} onClick={() => void sendAddmeCode()}>
                    {t("bundle.addmeSendCode")}
                  </Button>
                </>
              ) : (
                <>
                  <Field
                    label={t("bundle.addmeCodePlaceholder")}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    autoFocus
                    disabled={authPrompt.busy}
                    maxLength={10}
                    value={authPrompt.code}
                    onChange={(value) => setAuthPrompt({ ...authPrompt, code: value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !composing(e)) void verifyAddmeAndCreate();
                    }}
                  />
                  <Button kind="primary" block disabled={authPrompt.busy || !authPrompt.code.trim()} onClick={() => void verifyAddmeAndCreate()}>
                    {t("bundle.addmeVerifyPublish")}
                  </Button>
                  <button
                    type="button"
                    className="sl-inline-action ph-hit"
                    onClick={() => {
                      authOpRef.current += 1;
                      authBusyRef.current = false;
                      setAuthPrompt((p) => (p ? { ...p, step: "email", code: "", busy: false, error: "" } : null));
                    }}
                  >
                    {t("bundle.addmeChangeEmail")}
                  </button>
                </>
              )}
              {authPrompt.error && (
                <p role="alert" className="sl-error">
                  {authPrompt.error}
                </p>
              )}
            </div>
          )}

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
                  {t(
                    created.visibility === "author" || created.tier === "author"
                      ? "phone.shareList.author"
                      : created.visibility === "community"
                        ? "phone.shareList.community"
                        : "phone.shareList.unlisted",
                  )}
                </span>
              </div>
              <p className="sl-created-url" data-user-text>
                {created.url}
              </p>
              <div className="sl-created-actions">
                <Button compact kind="primary" icon={Share2} disabled={busy} onClick={shareCreatedLink}>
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
