import { type ReactNode, type SyntheticEvent, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  CircleAlert,
  CircleArrowDown,
  CircleCheck,
  ExternalLink,
  FileText,
  Info,
  Link2,
  Minus,
  RefreshCw,
  Rss,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import type { ListCheck } from "../../../bindings/ListCheck";
import type { ListImportReport } from "../../../bindings/ListImportReport";
import type { ListPreview } from "../../../bindings/ListPreview";
import type { ListPreviewItem } from "../../../bindings/ListPreviewItem";
import { api } from "../../../services/api";
import { depths, optionIndent } from "../../../services/collectionTree";
import { hash, monogram, PALETTE } from "../../../services/cover";
import { describeError } from "../../../services/errors";
import {
  defaultChoices,
  type Destination,
  downloadFailure,
  type DownloadReason,
  downloadShare,
  fileOf,
  FOLDED,
  groupChoice,
  hostOf,
  importCounts,
  importOptions,
  type ListChoices,
  nothingNew,
  otherAppName,
  type PreviewRow,
  previewRows,
  type Refusal,
  refusalOf,
  toggleGroup,
  toggleLink,
} from "../../../services/lists";
import { type OpenRequest, openRequests } from "../../../services/openRequests";
import { opener } from "../../../services/opener";
import { localPictureSrc } from "../../../services/pictures";
import { selection } from "../../../platform/haptics";
import { usePhone } from "../PhoneContext";
import { Button, CircleButton } from "../ui/buttons";
import { Checkbox, Toggle } from "../ui/controls";
import { PhIcon } from "../ui/icons";
import { Sheet, SheetBar, useCloseSheet, useSheetLeaving } from "../ui/Sheet";
import { Shelf, ShelfRow } from "../ui/Shelf";
import "./listImport.css";

type Loaded = { text: string; preview: ListPreview };

type Phase =
  | { state: "reading" }
  | { state: "ask" }
  | { state: "downloading"; received: number; total: number | null }
  | { state: "failed"; key: DownloadReason; status?: number }
  | Refusal
  | { state: "preview"; error?: string }
  | { state: "importing"; done: number; total: number }
  | { state: "report"; report: ListImportReport };

type PreviewGroupSection = {
  key: string;
  group: number;
  header: Extract<PreviewRow, { kind: "group" }> | null;
  items: Extract<PreviewRow, { kind: "item" }>[];
  more: Extract<PreviewRow, { kind: "more" }> | null;
};

export type ListImportSheetProps = {
  request: OpenRequest;
  requestId: number;
};

/**
 * Mobile `.kpin` import sheet (replaces desktop `ListImportDialog` in `PhoneDialogs.tsx`):
 * uses compact detached sheets for confirmation/progress/refusal states and a full attached sheet
 * for `.kpin 1.1` attribution and section preview.
 */
export function ListImportSheet({ props: { request, requestId } }: { props: ListImportSheetProps }) {
  return <ListImportSheetBody key={requestId} request={request} requestId={requestId} />;
}

function ListImportSheetBody({ request, requestId }: { request: OpenRequest; requestId: number }) {
  const { app, stack } = usePhone();
  const { t, i18n, say, library, navigate } = app;
  const closeSheet = useCloseSheet();
  const leaving = useSheetLeaving();
  const listId = useId();
  const openUrl = opener(say);

  const url = request.kind === "kpin-url" ? request.url : null;
  const [phase, setPhase] = useState<Phase>(url ? { state: "ask" } : { state: "reading" });
  const [list, setList] = useState<Loaded | null>(null);
  const [choices, setChoices] = useState<ListChoices | null>(null);
  const [groupLimits, setGroupLimits] = useState<ReadonlyMap<number, number>>(() => new Map());
  const openGroups = useMemo(() => new Set(groupLimits.keys()), [groupLimits]);
  const rows = useMemo(() => (list ? previewRows(list.preview, openGroups) : []), [list, openGroups]);

  const alive = useRef(true);
  const closedRef = useRef(false);
  if (leaving) closedRef.current = true;
  const active = () => alive.current && !closedRef.current;
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);

  const number = (n: number) => n.toLocaleString(i18n.language);

  const show = (check: ListCheck, text: string) => {
    if (!active()) return;
    if (check.outcome !== "ready") return setPhase(refusalOf(check));
    setList({ text, preview: check.preview });
    setChoices(defaultChoices(check.preview));
    setGroupLimits(new Map());
    setPhase({ state: "preview" });
  };

  const preview = (text: string, source: string) =>
    api.previewList(text, source).then(
      (check) => show(check, text),
      () => active() && setPhase({ state: "notList", reason: "unreadable" }),
    );

  useEffect(() => {
    if (request.kind === "kpin" || request.kind === "kpin-pack") {
      void preview(request.text, request.kind === "kpin" ? request.name : "koonapin://import");
    } else if (request.kind === "kpin-path") {
      void api.readListFile(request.path).then(
        (file) => {
          if (!active()) return;
          if (file.outcome === "read") return void preview(file.text, file.name);
          setPhase({ state: "notList", reason: file.outcome });
        },
        () => active() && setPhase({ state: "notList", reason: "unreadable" }),
      );
    }
    // Each request mounts a keyed body for its full lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const inFlight = useRef(false);
  const ticket = useRef(0);
  const download = () => {
    if (!url || inFlight.current || !active()) return;
    inFlight.current = true;
    setPhase({ state: "downloading", received: 0, total: null });
    const failed = () => active() && setPhase({ state: "failed", key: "unreachable" });
    void api
      .nextListTicket()
      .then((mine) => {
        ticket.current = mine;
        if (!active()) return;
        const off = api.onListDownloadProgress(
          (p) =>
            active() &&
            p.ticket === mine &&
            setPhase((now) => (now.state === "downloading" ? { state: "downloading", received: p.received, total: p.total } : now)),
        );
        return api
          .downloadList(url, mine)
          .then(
            (result) => {
              if (!active() || result.outcome === "cancelled") return;
              if (result.outcome === "done") return preview(result.text, hostOf(result.url));
              if (result.outcome === "not_a_list") return setPhase({ state: "notList", reason: "not_a_list" });
              setPhase({ state: "failed", ...(downloadFailure(result) ?? { key: "unreachable" }) });
            },
            failed,
          )
          .finally(off);
      }, failed)
      .finally(() => {
        inFlight.current = false;
      });
  };

  const importing = phase.state === "importing";
  useEffect(() => {
    if (!importing) return;
    return api.onImportProgress(
      (p) => active() && setPhase((now) => (now.state === "importing" ? { state: "importing", done: p.done, total: p.total } : now)),
    );
  }, [importing]);

  const busy = phase.state === "downloading" || importing;
  useEffect(() => {
    if (!closedRef.current && openRequests.id() === requestId) openRequests.setBusy(busy);
  }, [busy, requestId]);

  const downloading = useRef(false);
  downloading.current = phase.state === "downloading";
  useEffect(() => {
    if (!leaving) return;
    closedRef.current = true;
    if (downloading.current) {
      downloading.current = false;
      if (ticket.current) void api.cancelListDownload(ticket.current).catch(console.error);
    }
    if (openRequests.id() === requestId) openRequests.setBusy(false);
  }, [leaving, requestId]);
  useEffect(
    () => () => {
      if (downloading.current && ticket.current) void api.cancelListDownload(ticket.current).catch(console.error);
      if (openRequests.id() === requestId) openRequests.setBusy(false);
    },
    [requestId],
  );

  const close = () => {
    if (phase.state === "importing") return;
    closedRef.current = true;
    if (phase.state === "downloading") {
      downloading.current = false;
      if (ticket.current) void api.cancelListDownload(ticket.current).catch(console.error);
    }
    if (openRequests.id() === requestId) openRequests.setBusy(false);
    closeSheet();
  };

  const start = async () => {
    if (!list || !choices || inFlight.current || !active()) return;
    inFlight.current = true;
    setPhase({ state: "importing", done: 0, total: list.preview.links });
    try {
      const report = await api.importList(list.text, importOptions(list.preview, choices));
      await Promise.all([library.refresh(), library.refreshCatalog()]).catch(console.error);
      if (active()) setPhase({ state: "report", report });
    } catch (err) {
      if (active()) setPhase({ state: "preview", error: describeError(err) });
    } finally {
      inFlight.current = false;
    }
  };

  const showCollection = (id: number) => {
    openRequests.done();
    stack.selectTab("all");
    navigate({ collectionId: id });
  };

  const checkUpdates = () => {
    openRequests.done();
    stack.push({ name: "settings" });
  };

  const host = url ? hostOf(url) : "";
  const destinationValue = (d: Destination) => (d.kind === "existing" ? String(d.id) : d.kind);

  const renderProgress = (share: number | null, label: string) => (
    <div
      className="ph-progress li-progress"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={share === null ? undefined : Math.round(share * 100)}
    >
      <div
        className={`ph-progress-fill ${share === null ? "li-progress-indeterminate" : ""}`}
        style={share === null ? undefined : { width: `${Math.round(share * 100)}%`, transform: "none" }}
      />
    </div>
  );

  const renderStateCard = (
    icon: typeof CircleAlert,
    tone: "accent" | "danger" | "muted",
    heading: string,
    text: ReactNode,
    extra?: ReactNode,
  ) => (
    <div className="li-state" data-list-dialog={phase.state}>
      <span className="li-state-icon" data-tone={tone}>
        <PhIcon icon={icon} size={24} strokeWidth={1.85} />
      </span>
      <p role="status" className="li-state-title">
        {heading}
      </p>
      {text && <div className="li-state-text">{text}</div>}
      {extra}
    </div>
  );

  const groupedSections = useMemo(() => {
    const out: PreviewGroupSection[] = [];
    let current: PreviewGroupSection | null = null;
    for (const r of rows) {
      if (r.kind === "notice") continue;
      if (r.kind === "group") {
        current = { key: `g-${r.group}`, group: r.group, header: r, items: [], more: null };
        out.push(current);
      } else if (r.kind === "item") {
        if (!current) {
          current = { key: `g-${r.group}`, group: r.group, header: null, items: [], more: null };
          out.push(current);
        }
        current.items.push(r);
      } else if (r.kind === "more" && current) {
        current.more = r;
      }
    }
    return out;
  }, [rows]);

  const hasNotice = rows.some((r) => r.kind === "notice");

  const renderCounts = (p: ListPreview) => {
    const holds = [
      p.links > 0 && t("import.links", { count: p.links }),
      p.feeds > 0 && t("import.opmlFeeds", { count: p.feeds }),
      p.sections > 0 && t("lists.sections", { count: p.sections }),
    ].filter(Boolean);
    const skipped = p.not_web + p.invalid + p.skipped_items;
    const here = [
      p.links > 0 && t("lists.countNew", { count: p.new_links }),
      p.already_saved > 0 && t("lists.countSaved", { count: p.already_saved }),
      p.in_trash > 0 && t("lists.inTrash", { count: p.in_trash }),
      p.repeated > 0 && t("lists.repeated", { count: p.repeated }),
      skipped > 0 && t("lists.skipped", { count: skipped }),
    ].filter(Boolean);
    const line = holds.join(" · ") + (here.length > 0 ? ` — ${here.join(", ")}` : "");
    return (
      <p data-list-counts className="li-counts">
        {line}
      </p>
    );
  };

  let body: ReactNode = null;
  let footer: ReactNode = null;

  switch (phase.state) {
    case "reading":
      body = renderStateCard(FileText, "muted", t("lists.reading"), null);
      footer = (
        <div className="li-footer-actions">
          <Button block kind="clear" onClick={close}>
            {t("import.cancel")}
          </Button>
        </div>
      );
      break;

    case "ask":
      body = renderStateCard(
        CircleArrowDown,
        "accent",
        t("lists.ask", { host }),
        <>
          <p data-list-address className="li-address">
            {url}
          </p>
          <p>{t("lists.askNote")}</p>
        </>,
      );
      footer = (
        <div className="li-footer-actions">
          <Button kind="clear" onClick={close}>
            {t("import.cancel")}
          </Button>
          <Button kind="primary" onClick={download}>
            {t("lists.download")}
          </Button>
        </div>
      );
      break;

    case "downloading": {
      const file = url ? fileOf(url) : "";
      body = renderStateCard(
        CircleArrowDown,
        "accent",
        t("lists.downloading"),
        <p>{[host, file].filter(Boolean).join(" · ")}</p>,
        renderProgress(downloadShare(phase.received, phase.total), t("lists.downloading")),
      );
      footer = (
        <div className="li-footer-actions">
          <Button block kind="clear" onClick={close}>
            {t("import.cancel")}
          </Button>
        </div>
      );
      break;
    }

    case "failed":
      body = renderStateCard(
        CircleAlert,
        "danger",
        t("lists.downloadFailed"),
        <p>{t(`lists.reason_${phase.key}`, { status: phase.status })}</p>,
      );
      footer = (
        <div className="li-footer-actions">
          <Button kind="clear" onClick={close}>
            {t("import.cancel")}
          </Button>
          <Button kind="primary" onClick={download}>
            {t("common.retry")}
          </Button>
        </div>
      );
      break;

    case "newer":
      body = renderStateCard(RefreshCw, "accent", t("lists.needsNewer"), <p>{t("lists.needsNewerText")}</p>);
      footer = (
        <div className="li-footer-actions">
          <Button kind="clear" onClick={close}>
            {t("import.cancel")}
          </Button>
          <Button kind="primary" onClick={checkUpdates}>
            {t("lists.checkUpdates")}
          </Button>
        </div>
      );
      break;

    case "otherApp":
      body = renderStateCard(
        Info,
        "muted",
        t("lists.otherApp"),
        <p>{t("lists.otherAppText", { app: otherAppName(phase.app) })}</p>,
      );
      footer = (
        <div className="li-footer-actions">
          <Button kind="clear" onClick={close}>
            {t("import.cancel")}
          </Button>
          <Button kind="primary" onClick={() => openUrl("https://koona.app")}>
            {t("lists.getIt")}
          </Button>
        </div>
      );
      break;

    case "notList":
      body = renderStateCard(CircleAlert, "danger", t("lists.notList"), <p>{t(`lists.notList_${phase.reason}`)}</p>);
      footer = (
        <div className="li-footer-actions">
          <Button block kind="primary" onClick={close}>
            {t("common.ok")}
          </Button>
        </div>
      );
      break;

    case "importing": {
      const total = Math.max(phase.total, 1);
      body = renderStateCard(
        FileText,
        "accent",
        t("lists.importing"),
        phase.total > 0 ? <p>{t("import.progress", { done: phase.done, count: phase.total })}</p> : null,
        renderProgress(phase.total ? Math.min(1, phase.done / total) : null, t("lists.importing")),
      );
      footer = null;
      break;
    }

    case "report": {
      const report = phase.report;
      const skipped = report.not_web + report.invalid + report.skipped_items;
      const lines = [
        [t("import.added"), report.added],
        report.already_saved > 0 && [t("import.existing"), report.already_saved],
        report.in_trash > 0 && [t("import.inTrash"), report.in_trash],
        report.repeated > 0 && [t("lists.reportRepeated"), report.repeated],
        skipped > 0 && [t("lists.reportSkipped"), skipped],
        report.feeds_followed > 0 && [t("lists.reportFeeds"), report.feeds_followed],
        report.feeds_already > 0 && [t("import.opmlExisting"), report.feeds_already],
      ].filter((line): line is [string, number] => !!line);

      body = renderStateCard(
        CircleCheck,
        "accent",
        t("lists.imported"),
        <>
          <p>{report.added > 0 ? t(choices?.toInbox ? "import.addedInbox" : "import.addedLibrary", { count: report.added }) : t("import.nothingNew")}</p>
          {report.added > 0 && <p>{t("import.fetching")}</p>}
        </>,
        <div data-list-report className="li-report">
          {lines.map(([label, count]) => (
            <div key={label} className="li-report-row">
              <span>{label}</span>
              <span className="li-report-num">{number(count)}</span>
            </div>
          ))}
        </div>,
      );
      footer = (
        <div className="li-footer-actions">
          {report.collection_id !== null && (
            <Button kind="clear" onClick={() => showCollection(report.collection_id!)}>
              {t("lists.showCollection")}
            </Button>
          )}
          <Button kind="primary" onClick={close}>
            {t("import.done")}
          </Button>
        </div>
      );
      break;
    }

    case "preview": {
      if (!list || !choices) break;
      const p = list.preview;
      const set = (change: Partial<ListChoices>) => setChoices({ ...choices, ...change });
      const others = library.collections.filter((c) => c.id !== p.existing_collection?.id);
      const levels = depths(library.collections);
      const coAuthors = p.meta.authors
        .filter((a) => !p.meta.author_name || !a.name || a.name.toLocaleLowerCase() !== p.meta.author_name.toLocaleLowerCase())
        .map((a) => ({
          href: a.url ?? a.links[0]?.url ?? null,
          label: a.name || (a.url ? hostOf(a.url) : a.links[0]?.label || (a.links[0]?.url ? hostOf(a.links[0].url) : a.bio || "")),
        }))
        .filter((a) => a.label !== "");
      const hasAttribution = Boolean(p.meta.author_bio || p.meta.author_links.length > 0 || coAuthors.length > 0 || p.meta.origin);
      const tailMeta = [p.meta.updated && formatDay(p.meta.updated, i18n.language), p.source].filter(Boolean).join(" · ");
      const subcollections = choices.sectionsAsSubcollections && (choices.destination.kind === "list" || choices.destination.kind === "existing") && p.sections > 0;
      const showTags = choices.destination.kind !== "bare" && !subcollections;
      const nothing = nothingNew(p);
      const { links, feeds } = importCounts(p, choices);
      const adding =
        links > 0 && feeds > 0
          ? t("lists.andFeeds", { links: t("import.links", { count: links }), feeds: t("import.opmlFeeds", { count: feeds }) })
          : links > 0
            ? t("import.links", { count: links })
            : feeds > 0
              ? t("import.opmlFeeds", { count: feeds })
              : "";
      const chosenFeeds = new Set(choices.feeds);
      const leftOut = new Set(choices.leaveOut);

      body = (
        <div data-list-dialog="preview" data-list-preview className="flex flex-col gap-3">
          <div data-list-head className="li-head">
            <h3 className="ph-title2 li-title" data-user-text>
              {p.meta.icon && (
                <span aria-hidden className="li-title-icon">
                  {p.meta.icon}
                </span>
              )}
              {p.meta.title}
            </h3>

            {(p.meta.author_name || tailMeta || p.meta.homepage) && (
              <div className="li-meta">
                {(p.meta.author_name || p.meta.homepage) && (
                  <div className="li-meta-links">
                    {p.meta.author_name && p.meta.author_url ? (
                      <button type="button" onClick={() => openUrl(p.meta.author_url!)} data-user-text className="li-link-inline ph-hit">
                        {t("lists.by", { name: p.meta.author_name })}
                        <PhIcon icon={ExternalLink} size={12} />
                      </button>
                    ) : (
                      p.meta.author_name && <span data-user-text>{t("lists.by", { name: p.meta.author_name })}</span>
                    )}
                    {p.meta.homepage && (
                      <button type="button" onClick={() => openUrl(p.meta.homepage!)} className="li-link-inline ph-hit">
                        {t("lists.homepage")}
                        <PhIcon icon={ExternalLink} size={12} />
                      </button>
                    )}
                  </div>
                )}
                {tailMeta && <span className="li-meta-tail">{tailMeta}</span>}
              </div>
            )}

            {p.meta.description && <PhoneDescription text={p.meta.description} />}
            {renderCounts(p)}

            {hasAttribution && (
              <div data-list-attribution className="li-attr">
                {p.meta.author_bio && <p data-user-text>{p.meta.author_bio}</p>}
                {(coAuthors.length > 0 || p.meta.author_links.length > 0 || p.meta.origin) && (
                  <div className="li-attr-links">
                    {coAuthors.map((a, idx) =>
                      a.href ? (
                        <button key={`co-${a.label}-${idx}`} type="button" onClick={() => openUrl(a.href!)} data-user-text className="li-link-inline ph-hit">
                          {a.label}
                          <PhIcon icon={ExternalLink} size={12} />
                        </button>
                      ) : (
                        <span key={`co-${a.label}-${idx}`} data-user-text>
                          {a.label}
                        </span>
                      ),
                    )}
                    {p.meta.author_links.map((link) => (
                      <button key={`link-${link.url}`} type="button" onClick={() => openUrl(link.url)} data-user-text className="li-link-inline ph-hit">
                        {link.label || hostOf(link.url)}
                        <PhIcon icon={ExternalLink} size={12} />
                      </button>
                    ))}
                    {p.meta.origin && (
                      <button type="button" onClick={() => openUrl(p.meta.origin!.url)} data-user-text className="li-link-inline ph-hit">
                        {t("lists.origin", { title: p.meta.origin.title || hostOf(p.meta.origin.url) })}
                        <PhIcon icon={ExternalLink} size={12} />
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {hasNotice && (
            <div data-list-newer className="li-notice">
              <PhIcon icon={Info} size={18} />
              <div>
                <p className="font-semibold">{t("lists.newer", { version: p.meta.version })}</p>
                {p.skipped_details + p.skipped_items > 0 && (
                  <p>
                    {p.skipped_details > 0 && p.skipped_items > 0
                      ? t("lists.newerText", { details: t("lists.details", { count: p.skipped_details }), items: t("lists.items", { count: p.skipped_items }) })
                      : t("lists.newerSome", {
                          what: p.skipped_details > 0 ? t("lists.details", { count: p.skipped_details }) : t("lists.items", { count: p.skipped_items }),
                        })}
                  </p>
                )}
              </div>
            </div>
          )}

          {phase.error && (
            <p role="alert" className="li-error">
              {t("lists.failed", { reason: phase.error })}
            </p>
          )}

          {!nothing && (
            <Shelf data-list-choices="">
              <div className="ph-shelf-row li-select-row">
                <label htmlFor={`${listId}-destination`} className="li-select-label">
                  {t("lists.putInto")}
                </label>
                <div className="li-select-wrap">
                  <select
                    id={`${listId}-destination`}
                    value={destinationValue(choices.destination)}
                    onChange={(e) => {
                      const v = e.target.value;
                      set({
                        destination: v === "list" || v === "none" || v === "bare" ? { kind: v } : { kind: "existing", id: Number(v) },
                      });
                    }}
                  >
                    <option value="list">
                      {p.existing_collection ? t("lists.collectionExists", { name: p.existing_collection.name }) : t("lists.collectionNew", { name: p.meta.title })}
                    </option>
                    {others.map((c) => (
                      <option key={c.id} value={c.id}>
                        {optionIndent(levels.get(c.id) ?? 0)}
                        {c.name}
                      </option>
                    ))}
                    <option value="none">{t("lists.noCollection")}</option>
                    <option value="bare">{t("lists.noSectionTags")}</option>
                  </select>
                  <PhIcon icon={ChevronDown} size={16} className="li-select-chevron" />
                </div>
              </div>

              <ShelfRow
                title={t("lists.toInbox")}
                trailing={
                  <Toggle
                    checked={choices.toInbox}
                    onChange={(next) => {
                      void selection();
                      set({ toInbox: next });
                    }}
                    label={t("lists.toInbox")}
                  />
                }
              />

              {p.sections > 0 && (choices.destination.kind === "list" || choices.destination.kind === "existing") && (
                <ShelfRow
                  title={t("lists.sectionsAsSubcollections")}
                  trailing={
                    <span data-list-subcollections="">
                      <Toggle
                        checked={choices.sectionsAsSubcollections}
                        onChange={(next) => {
                          void selection();
                          set({ sectionsAsSubcollections: next });
                        }}
                        label={t("lists.sectionsAsSubcollections")}
                      />
                    </span>
                  }
                />
              )}
            </Shelf>
          )}

          {groupedSections.map((sec) => {
            const header = sec.header;
            const groupName = header ? (header.name ?? t(header.feedsOnly ? "lists.groupFeeds" : "lists.groupLinks")) : null;
            const groupAll = header ? groupChoice(header, choices) : undefined;
            const selectableCount = header ? header.links.length + header.feeds.length : 0;
            const groupTag = showTags && header?.tag ? t("lists.toTag", { tag: header.tag }) : "";
            const limit = groupLimits.get(sec.group);
            const visibleItems = limit !== undefined ? sec.items.slice(0, limit) : sec.items;
            const hiddenCount = limit !== undefined ? Math.max(0, sec.items.length - limit) : 0;
            const moreInfo = sec.more ?? (hiddenCount > 0 ? { kind: "more" as const, group: sec.group, count: hiddenCount } : null);
            return (
              <section key={sec.key} className="li-group">
                {header && groupName && (
                  <div data-list-group={groupName} className="li-group-head">
                    <div className="li-group-bar">
                      <span className="li-group-title">
                        {header.icon ? (
                          <span aria-hidden>{header.icon}</span>
                        ) : (
                          <PhIcon icon={header.feedsOnly ? Rss : header.name === null ? Link2 : Tag} size={13} />
                        )}
                        <span data-user-text>{groupName}</span>
                        <span className="li-group-count">{number(header.count)}</span>
                      </span>
                      {groupAll && selectableCount > 1 && (
                        <GroupCheckbox
                          state={groupAll}
                          labelText={t(header.feedsOnly ? "lists.followAll" : "lists.importAll")}
                          ariaLabel={`${groupName} · ${t(header.feedsOnly ? "lists.followAll" : "lists.importAll")}`}
                          onToggle={() => {
                            void selection();
                            set(toggleGroup(header, choices));
                          }}
                        />
                      )}
                    </div>
                    {(groupTag || header.description) && (
                      <div className="li-group-sub">
                        {groupTag && (
                          <span data-list-tag className="li-group-tag">
                            {groupTag}
                          </span>
                        )}
                        {header.description && (
                          <p data-list-group-desc className="li-group-desc" data-user-text>
                            {header.description}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <div className="ph-shelf">
                  {visibleItems.map(({ item: it }, idx) => {
                    const titleText = it.title || it.host;
                    const secondary = it.title ? it.site_name || it.host : "";
                    const isNew = it.status === "new";
                    const checked = it.kind === "feed" ? chosenFeeds.has(it.url) : !leftOut.has(it.url);
                    const toggle = () => {
                      void selection();
                      if (it.kind === "feed") {
                        set({ feeds: checked ? choices.feeds.filter((u) => u !== it.url) : [...choices.feeds, it.url] });
                      } else {
                        set({ leaveOut: toggleLink(it.url, choices) });
                      }
                    };

                    return (
                      <div key={`${it.kind}-${it.url}-${idx}`} data-list-row={it.status} className="ph-shelf-row li-item-row">
                        <div className="li-item-main" data-toggleable={isNew || undefined} onClick={isNew ? toggle : undefined}>
                          <PhoneRowIcon item={it} />
                          <div className="li-item-text">
                            <span className="li-item-title" data-user-text>
                              {titleText}
                            </span>
                            {secondary && (
                              <span className="li-item-host" data-user-text>
                                {secondary}
                              </span>
                            )}
                            {it.note && (
                              <p data-list-item-note className="li-item-note" data-user-text>
                                {it.note}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="li-item-controls">
                          <CircleButton
                            icon={ExternalLink}
                            kind="flat"
                            size={36}
                            className="li-open-btn"
                            label={t("lists.openLink", { title: titleText })}
                            onClick={() => openUrl(it.url)}
                          />
                          {isNew ? (
                            <Checkbox checked={checked} onChange={toggle} label={titleText} />
                          ) : (
                            <span data-list-badge className="li-badge">
                              {it.status === "in_trash" && <PhIcon icon={Trash2} size={12} />}
                              {t(it.status === "saved" ? "lists.badgeSaved" : it.status === "in_trash" ? "lists.badgeTrash" : "lists.following")}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}

                  {moreInfo && (
                    <button
                      type="button"
                      className="ph-shelf-row li-more-row ph-hit"
                      onClick={() => {
                        void selection();
                        setGroupLimits((prev) => {
                          const next = new Map(prev);
                          next.set(moreInfo.group, (prev.get(moreInfo.group) ?? FOLDED) + 100);
                          return next;
                        });
                      }}
                    >
                      {t("lists.showRows", { count: moreInfo.count })}
                    </button>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      );

      footer = nothing ? (
        <>
          <p role="status" className="ph-meta li-summary">
            {t("lists.allHere")}
          </p>
          <div className="li-footer-actions">
            <Button block kind="primary" onClick={close}>
              {t("common.ok")}
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="ph-meta li-summary">{adding ? t("lists.willAdd", { what: adding }) : t("lists.nothingSaved")}</p>
          <div className="li-footer-actions">
            <Button kind="clear" onClick={close}>
              {t("import.cancel")}
            </Button>
            <Button kind="primary" disabled={!adding} onClick={() => void start()}>
              {t("lists.accept")}
            </Button>
          </div>
        </>
      );
      break;
    }
  }

  return (
    <Sheet
      variant={phase.state === "preview" ? "attached" : "detached"}
      label={t("lists.title")}
      className="li-sheet"
      locked={importing}
      onRequestClose={close}
      bar={
        phase.state === "preview" ? (
          <SheetBar
            title={t("lists.title")}
            right={!importing ? <CircleButton icon={X} kind="clear" label={t("common.close")} onClick={close} /> : null}
          />
        ) : undefined
      }
      title={phase.state !== "preview" ? t("lists.title") : undefined}
      closeButton={phase.state !== "preview" && !importing}
      footer={footer}
    >
      {body}
    </Sheet>
  );
}

function GroupCheckbox({
  state,
  labelText,
  ariaLabel,
  onToggle,
}: {
  state: "on" | "off" | "mixed";
  labelText: string;
  ariaLabel: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={state === "on" ? "true" : state === "mixed" ? "mixed" : "false"}
      aria-label={ariaLabel}
      className="li-group-all ph-hit"
      onClick={onToggle}
    >
      <span>{labelText}</span>
      <span className="ph-checkbox" data-state={state} aria-hidden="true">
        {state === "on" && <Check size={14} strokeWidth={2.5} absoluteStrokeWidth />}
        {state === "mixed" && <Minus size={14} strokeWidth={2.5} absoluteStrokeWidth />}
      </span>
    </button>
  );
}

function PhoneDescription({ text }: { text: string }) {
  const { app } = usePhone();
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const paraRef = useRef<HTMLParagraphElement>(null);

  useLayoutEffect(() => {
    const el = paraRef.current;
    if (!el || expanded) return;
    const measure = () => setOverflows(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, expanded]);

  return (
    <div data-list-description className="li-desc">
      <p ref={paraRef} className={expanded ? undefined : "li-desc-clamp"} data-user-text>
        {text}
      </p>
      {(overflows || expanded) && (
        <button type="button" className="li-desc-toggle ph-hit" onClick={() => setExpanded((v) => !v)}>
          {app.t(expanded ? "lists.less" : "lists.more")}
        </button>
      )}
    </div>
  );
}

function PhoneRowIcon({ item }: { item: ListPreviewItem }) {
  const src =
    item.kind === "link"
      ? item.status !== "new" && item.bookmark_id !== null
        ? localPictureSrc("bookmark-icon", item.bookmark_id)
        : null
      : item.status === "followed" && item.feed_uid
        ? localPictureSrc("feed-icon", item.feed_uid)
        : null;
  const [failed, setFailed] = useState(false);
  const loaded = (e: SyntheticEvent<HTMLImageElement>) => e.currentTarget.naturalWidth === 1 && e.currentTarget.naturalHeight === 1 && setFailed(true);

  if (src && !failed) {
    return (
      <span className="li-row-icon" style={{ background: "var(--ph-well)" }}>
        <img key={src} src={src} alt="" onError={() => setFailed(true)} onLoad={loaded} />
      </span>
    );
  }
  if (item.kind === "feed") {
    return (
      <span aria-hidden className="li-row-icon" data-feed="">
        <PhIcon icon={Rss} size={14} />
      </span>
    );
  }
  return (
    <span aria-hidden className="li-row-icon" style={{ background: PALETTE[hash(item.host.toLowerCase()) % PALETTE.length][1] }}>
      {monogram(item.host, item.title ?? "")}
    </span>
  );
}

function formatDay(day: string, language: string) {
  const at = new Date(`${day}T00:00:00`);
  return Number.isNaN(at.getTime()) ? day : at.toLocaleDateString(language, { day: "numeric", month: "short", year: "numeric" });
}
