// The IPC contract is generated from Rust by ts-rs into src/bindings during
// `cargo test` (NP-007); do not describe these types by hand. Only types that
// exist in the interface alone are declared here.
export type { AddedLink } from "./bindings/AddedLink";
export type { AppSettings } from "./bindings/AppSettings";
export type { ImportSummary } from "./bindings/ImportSummary";
export type { ImportProgress } from "./bindings/ImportProgress";
export type { ExportFormat } from "./bindings/ExportFormat";
export type { ExportOutcome } from "./bindings/ExportOutcome";
export type { ExportProblem } from "./bindings/ExportProblem";
export type { CsvColumns } from "./bindings/CsvColumns";
export type { RestoreMode } from "./bindings/RestoreMode";
export type { RestorePreview } from "./bindings/RestorePreview";
export type { RestoreProblem } from "./bindings/RestoreProblem";
export type { RestoreSummary } from "./bindings/RestoreSummary";
export type { RestoreCheck } from "./bindings/RestoreCheck";
export type { RestoreOutcome } from "./bindings/RestoreOutcome";
export type { CopyItem } from "./bindings/CopyItem";
export type { Damage } from "./bindings/Damage";
export type { SkipReason } from "./bindings/SkipReason";
export type { SkippedLink } from "./bindings/SkippedLink";
export type { Bookmark } from "./bindings/Bookmark";
export type { OfflineArticle } from "./bindings/OfflineArticle";
export type { OfflineCopy } from "./bindings/OfflineCopy";
export type { OfflineCopyContent } from "./bindings/OfflineCopyContent";
export type { OfflineStats } from "./bindings/OfflineStats";
export type { BookmarkChange } from "./bindings/BookmarkChange";
export type { BookmarkPage } from "./bindings/BookmarkPage";
export type { BookmarkPatch } from "./bindings/BookmarkPatch";
export type { BookmarkQuery } from "./bindings/BookmarkQuery";
export type { BookmarkSort } from "./bindings/BookmarkSort";
export type { Changed } from "./bindings/Changed";
export type { BulkChange } from "./bindings/BulkChange";
export type { BulkChanged } from "./bindings/BulkChanged";
export type { CommandAction } from "./bindings/CommandAction";
export type { Undo } from "./bindings/Undo";
export type { Suggestion } from "./bindings/Suggestion";
export type { PageCursor } from "./bindings/PageCursor";
export type { Collection } from "./bindings/Collection";
export type { StarterLink } from "./bindings/StarterLink";
export type { StarterLibrary } from "./bindings/StarterLibrary";
export type { CommandError as CommandErrorData } from "./bindings/CommandError";
export type { DataSummary } from "./bindings/DataSummary";
export type { BackupCopy } from "./bindings/BackupCopy";
export type { BackupRestoreOutcome } from "./bindings/BackupRestoreOutcome";
export type { BackupSource } from "./bindings/BackupSource";
export type { CopyKind } from "./bindings/CopyKind";
export type { CopyProblem } from "./bindings/CopyProblem";
export type { PickedCopy } from "./bindings/PickedCopy";
export type { SaveCopyOutcome } from "./bindings/SaveCopyOutcome";
export type { DuplicateGroup } from "./bindings/DuplicateGroup";
export type { MergeGroup } from "./bindings/MergeGroup";
export type { Merged } from "./bindings/Merged";
export type { CheckedLink } from "./bindings/CheckedLink";
export type { LinkCheckProgress } from "./bindings/LinkCheckProgress";
export type { LinkCheckReport } from "./bindings/LinkCheckReport";
export type { LinkCheckState } from "./bindings/LinkCheckState";
export type { PreviewRefresh } from "./bindings/PreviewRefresh";
export type { PreviewRefreshState } from "./bindings/PreviewRefreshState";
export type { PreviewScope } from "./bindings/PreviewScope";
export type { PreviewCounts } from "./bindings/PreviewCounts";
export type { LinkFailure } from "./bindings/LinkFailure";
export type { Replaced } from "./bindings/Replaced";
export type { DomainCount } from "./bindings/DomainCount";
export type { ErrorCode } from "./bindings/ErrorCode";
export type { ErrorDetail } from "./bindings/ErrorDetail";
export type { TrayLabels } from "./bindings/TrayLabels";
export type { Desktop } from "./bindings/Desktop";
export type { WindowButton } from "./bindings/WindowButton";
export type { LibraryCounts } from "./bindings/LibraryCounts";
export type { LibraryPlace } from "./bindings/LibraryPlace";
export type { LibraryStatus } from "./bindings/LibraryStatus";
export type { OpenCode } from "./bindings/OpenCode";
export type { OpenFailure } from "./bindings/OpenFailure";
export type { Tag } from "./bindings/Tag";
export type { CleanedTag } from "./bindings/CleanedTag";
export type { TagCleanupAction } from "./bindings/TagCleanupAction";
export type { NamePart } from "./bindings/NamePart";
export type { Browser } from "./bindings/Browser";
export type { BrowserStatus } from "./bindings/BrowserStatus";
export type { CaptureProblem } from "./bindings/CaptureProblem";
export type { CaptureState } from "./bindings/CaptureState";
export type { CaptureStatus } from "./bindings/CaptureStatus";
export type { LastCapture } from "./bindings/LastCapture";
export type { Feedback } from "./bindings/Feedback";
export type { FeedbackKind } from "./bindings/FeedbackKind";
export type { UpdateStatus } from "./bindings/UpdateStatus";
export type { McpAccess } from "./bindings/McpAccess";
export type { McpSetup } from "./bindings/McpSetup";
export type { McpStatus } from "./bindings/McpStatus";
export type { UpdateProblem } from "./bindings/UpdateProblem";
export type { SupporterStatus } from "./bindings/SupporterStatus";
export type { SupporterPrices } from "./bindings/SupporterPrices";
export type { Plan } from "./bindings/Plan";
export type { PlanInterval } from "./bindings/PlanInterval";
export type { PlanStatus } from "./bindings/PlanStatus";
export type { CheckoutState } from "./bindings/CheckoutState";
export type { DeleteInfo } from "./bindings/DeleteInfo";
export type { DeleteOutcome } from "./bindings/DeleteOutcome";
export type { DeleteState } from "./bindings/DeleteState";
export type { DeleteWhen } from "./bindings/DeleteWhen";
export type { Store } from "./bindings/Store";
export type { PlayOffer } from "./bindings/PlayOffer";
export type { PlayPrice } from "./bindings/PlayPrice";
export type { PlayProgress } from "./bindings/PlayProgress";
export type { PlayState } from "./bindings/PlayState";
export type { BackupFolder } from "./bindings/BackupFolder";
export type { BucketSettings } from "./bindings/BucketSettings";
export type { BucketRef } from "./bindings/BucketRef";
export type { ArchiveEntry } from "./bindings/ArchiveEntry";
export type { BucketTest } from "./bindings/BucketTest";
export type { SyncStatus } from "./bindings/SyncStatus";
export type { SyncAccount } from "./bindings/SyncAccount";
export type { SyncPhase } from "./bindings/SyncPhase";
export type { SyncDevice } from "./bindings/SyncDevice";
export type { SyncDeviceStatus } from "./bindings/SyncDeviceStatus";
export type { SyncProblem } from "./bindings/SyncProblem";
export type { PairingPrompt } from "./bindings/PairingPrompt";
export type { PairingRole } from "./bindings/PairingRole";
export type { PausedReason } from "./bindings/PausedReason";
export type { UnavailableReason } from "./bindings/UnavailableReason";
export type { HubChangePrompt } from "./bindings/HubChangePrompt";
export type { HubChangeRole } from "./bindings/HubChangeRole";
export type { SyncNotice } from "./bindings/SyncNotice";
// Feeds (NP-128).
export type { Feed } from "./bindings/Feed";
export type { FeedArticle } from "./bindings/FeedArticle";
export type { FeedCandidate } from "./bindings/FeedCandidate";
export type { FeedDestination } from "./bindings/FeedDestination";
export type { FeedHealth } from "./bindings/FeedHealth";
export type { FeedItem } from "./bindings/FeedItem";
export type { FeedItemPage } from "./bindings/FeedItemPage";
export type { FeedSave } from "./bindings/FeedSave";
export type { FeedItemQuery } from "./bindings/FeedItemQuery";
export type { FeedPreview } from "./bindings/FeedPreview";
export type { FeedsChanged } from "./bindings/FeedsChanged";
export type { FeedsRefresh } from "./bindings/FeedsRefresh";
export type { LinkPreview } from "./bindings/LinkPreview";
export type { OpmlExport } from "./bindings/OpmlExport";
export type { OpmlImport } from "./bindings/OpmlImport";
export type { OpmlSkip } from "./bindings/OpmlSkip";
export type { OpmlSkipReason } from "./bindings/OpmlSkipReason";
export type { PageMetadata } from "./bindings/PageMetadata";
export type { SavePlace } from "./bindings/SavePlace";

/** The grid, the compact grid (smaller cards, two columns even in a narrow window) and the list. */
export type ViewMode = "grid" | "dense" | "list";

export interface FilterState {
  search: string;
  collectionId: number | null;
  /** The collection without what is inside it (2.19.0): «Only this collection» in its header. */
  onlyCollection: boolean;
  tag: string | null;
  domain: string | null;
  onlyFavorites: boolean;
  /** The «Inbox» section: bookmarks not sorted yet (NP-021). */
  onlyInbox: boolean;
  /** The «Trash» section (NP-022); every other section leaves the trash out. */
  onlyTrash: boolean;
  /** The «Reading» section (NP-121) in its own order: unread newest first, then the read ones. */
  onlyReading: boolean;
  /** Within Reading, only the read ones (true) or the unread (false): the phone's two pages; null for both. */
  read: boolean | null;
  /** The «Offline» section (NP-126): bookmarks with an offline copy on this computer. */
  onlyOffline: boolean;
  /** «Saved from feeds» of the Feeds mode: the posts saved as bookmarks (`source = 'feed'`). */
  onlyFeed: boolean;
}
