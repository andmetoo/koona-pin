//! Making a list of what the bundle holds: sections the interface keeps in
//! memory as ids, written as a `.kpin` that [`format::parse`] reads back.
//! The sections are a snapshot of what was added; a bookmark's title,
//! description and tags are read here, as the library has them now. As for
//! [`super::export`], the list never holds uids, dates of the person's own
//! activity, Inbox, Trash or reading state, and a note only when asked for.

use super::export::{self, Author, AuthorLink, FeedRow, Item, ListFile, Section};
use super::format::{
    self, AUTHOR_LEN, AUTHOR_LINKS_MAX, AUTHOR_LINK_LABEL_LEN, BIO_LEN, DESCRIPTION_LEN, ITEM_TITLE_LEN, LICENSE_LEN, MAX_BYTES, MAX_ITEMS, MAX_SECTIONS, SECTION_LEN, SITE_NAME_LEN, TAGS_PER_ITEM, TITLE_LEN,
};
use crate::{commands::blocking, db::DbState, error::{CommandError, ErrorCode, ErrorDetail}};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Manager, State};
use ts_rs::TS;
use url::Url;

pub const DEFAULT_PUBLISH_ENDPOINT: &str = "https://addme.dev/pin/api/lists";
pub const DEFAULT_ADDME_AUTH_ORIGIN: &str = "https://addme.dev";
/// Isolated file for free-user `addme.dev` author sign-in (never touches `account.json` or billing).
pub const ADDME_AUTH_FILE: &str = "addme-auth.json";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum PublishVisibility {
    Unlisted,
    Community,
    Author,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PublishedList {
    pub id: String,
    pub url: String,
    pub kpin_url: Option<String>,
    pub visibility: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tier: Option<String>,
    #[serde(default)]
    pub delete_token: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AuthorLinkInput {
    #[serde(default)]
    #[ts(optional)]
    pub label: Option<String>,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct AddmeAuthStatus {
    pub signed_in: bool,
    pub email: Option<String>,
    /// `"supporter"` (reuses Koona Pin Supporter credentials), `"addme"` (isolated addme.dev OTP), or `"none"`.
    pub source: String,
    pub is_supporter: bool,
}

/// Locally stored published `.kpin` list record (schema 16, local-only).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PublishedListRecord {
    pub id: String,
    pub url: String,
    pub kpin_url: Option<String>,
    pub visibility: String,
    pub tier: String,
    pub title: String,
    pub delete_token: Option<String>,
    pub model_json: String,
    pub published_at: String,
    pub updated_at: String,
}

/// Locally stored auto-saved bundle draft (schema 16, local-only, multi-draft).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BundleDraftRecord {
    pub id: String,
    pub title: String,
    pub item_count: u32,
    pub model_json: String,
    pub editing_id: Option<String>,
    pub is_active: bool,
    pub updated_at: String,
}

/// What made a section of the bundle.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export)]
pub enum BundleOrigin {
    /// A collection: the section takes its current name, else the stored one.
    Collection { id: i64 },
    Tag { name: String },
    /// Bookmarks added one by one or by a view: the list's top-level `items`.
    Links,
    /// Feeds: one section named by `BundleModel::feeds_section`.
    Feeds,
}

/// An item of the bundle, by id.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export)]
pub enum BundleItem {
    /// `use_note`: include the bookmark's personal note alongside its description.
    /// `custom_note`: per-bundle curator comment overriding `use_note` without changing the library note.
    /// `custom_description`: per-bundle description override (`Some("")` hides the scraped description).
    Bookmark {
        id: i64,
        use_note: bool,
        #[serde(default)]
        #[ts(optional)]
        custom_note: Option<String>,
        #[serde(default)]
        #[ts(optional)]
        custom_description: Option<String>,
    },
    Feed { uid: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS)]
#[ts(export)]
pub struct BundleSection {
    /// The name when the section was added: a collection's, if it is gone, or the tag's.
    pub name: String,
    #[serde(default)]
    #[ts(optional)]
    pub custom_name: Option<String>,
    #[serde(default)]
    #[ts(optional)]
    pub description: Option<String>,
    #[serde(default)]
    #[ts(optional)]
    pub icon: Option<String>,
    pub origin: BundleOrigin,
    pub items: Vec<BundleItem>,
}

/// The bundle as the interface holds it. Text fields come as typed; they are cleaned and capped here.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS)]
#[ts(export)]
pub struct BundleModel {
    pub title: String,
    pub description: String,
    #[serde(default)]
    #[ts(optional)]
    pub icon: Option<String>,
    pub author_name: String,
    #[serde(default)]
    #[ts(optional)]
    pub author_url: Option<String>,
    #[serde(default)]
    #[ts(optional)]
    pub author_bio: Option<String>,
    #[serde(default)]
    #[ts(optional)]
    pub author_links: Option<Vec<AuthorLinkInput>>,
    #[serde(default)]
    #[ts(optional)]
    pub homepage: Option<String>,
    /// SPDX license id (`CC-BY-4.0`, `CC0-1.0`, or `""` for no reuse license). Omitted defaults to `CC-BY-4.0`.
    #[serde(default)]
    #[ts(optional)]
    pub license: Option<String>,
    /// The name of the feeds' section, in the interface's language.
    pub feeds_section: String,
    /// The word after a section of links named as the feeds' one: «Feeds · links».
    pub links_word: String,
    pub sections: Vec<BundleSection>,
}

/// The list's text and what went in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[ts(export)]
pub struct BundleBuild {
    pub text: String,
    /// Links and feeds written.
    pub items: u32,
    /// Items left out because they were deleted, moved to the trash or unfollowed.
    pub left: u32,
    /// Past the format's limits (2 MB, 5,000 items, 200 sections): the size the
    /// text would have, in bytes, and `text` is empty. Save refuses such a list.
    pub too_big: Option<u32>,
}

/// A bookmark as the bundle writes it, or `None` when it is gone or in the trash.
fn link(
    conn: &Connection,
    id: i64,
    use_note: bool,
    custom_note: Option<&str>,
    custom_description: Option<&str>,
) -> rusqlite::Result<Option<Item>> {
    let row = conn
        .prepare_cached("SELECT url, title, description, notes, site_name FROM bookmarks WHERE id = ?1 AND deleted_at IS NULL")?
        .query_row([id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, Option<String>>(4)?,
            ))
        })
        .optional()?;
    let Some((url, title, description, notes, site_name)) = row else { return Ok(None) };
    let mut tags = Vec::new();
    let mut tags_of = conn.prepare_cached("SELECT t.name FROM bookmark_tags bt JOIN tags t ON t.id = bt.tag_id WHERE bt.bookmark_id = ?1 ORDER BY t.name")?;
    for name in tags_of.query_map([id], |r| r.get::<_, String>(0))? {
        if let Some(tag) = format::tag(&name?) {
            if !tags.contains(&tag) {
                tags.push(tag);
            }
        }
    }
    tags.sort();
    tags.truncate(TAGS_PER_ITEM);
    let final_description = match custom_description {
        Some(raw) => format::paragraph(raw, DESCRIPTION_LEN),
        None => description.as_deref().and_then(|d| format::paragraph(d, DESCRIPTION_LEN)),
    };
    let note = match custom_note {
        Some(raw) => format::paragraph(raw, DESCRIPTION_LEN),
        None => notes.as_deref().and_then(|n| format::paragraph(n, DESCRIPTION_LEN)).filter(|_| use_note),
    };
    Ok(Some(Item::Link {
        url,
        title: title.as_deref().and_then(|t| format::line(t, ITEM_TITLE_LEN)),
        description: final_description,
        note,
        site_name: site_name.as_deref().and_then(|s| format::line(s, SITE_NAME_LEN)),
        tags,
    }))
}

/// The list's text; past the format's limits, its size in `too_big` instead.
/// `language` is the interface's; `today` is `YYYY-MM-DD`.
pub fn build(
    conn: &Connection,
    model: &BundleModel,
    followed: &[FeedRow],
    generator: &str,
    language: &str,
    today: &str,
) -> rusqlite::Result<BundleBuild> {
    let feeds_by_uid: HashMap<&str, &FeedRow> = followed.iter().map(|f| (f.uid.as_str(), f)).collect();
    let feeds_name = format::line(&model.feeds_section, SECTION_LEN).unwrap_or_else(|| "Feeds".to_owned());
    let mut collection_name = conn.prepare_cached("SELECT name FROM collections WHERE id = ?1")?;
    let (mut seen_links, mut seen_feeds) = (HashSet::new(), HashSet::new());
    let (mut items, mut left) = (0u32, 0u32);
    let mut top: Vec<Item> = Vec::new();
    // Named sections in the model's order, merged by name once their names are final.
    let mut named: Vec<(String, Option<String>, Option<String>, Vec<Item>)> = Vec::new();
    let mut feed_items: Vec<Item> = Vec::new();
    let mut feed_custom_name: Option<String> = None;
    let mut feed_description: Option<String> = None;
    let mut feed_icon: Option<String> = None;
    for section in &model.sections {
        let custom_section_name = section.custom_name.as_deref().and_then(|n| format::line(n, SECTION_LEN));
        let name = match &section.origin {
            BundleOrigin::Links => None,
            BundleOrigin::Feeds => None,
            BundleOrigin::Collection { id } => {
                if let Some(custom) = custom_section_name.clone() {
                    Some(custom)
                } else {
                    let current: Option<String> = collection_name.query_row([id], |r| r.get(0)).optional()?;
                    Some(current.and_then(|n| format::line(&n, SECTION_LEN)).or_else(|| format::line(&section.name, SECTION_LEN)).unwrap_or_default())
                }
            }
            BundleOrigin::Tag { name } => Some(
                custom_section_name
                    .clone()
                    .or_else(|| format::line(name, SECTION_LEN))
                    .or_else(|| format::line(&section.name, SECTION_LEN))
                    .unwrap_or_default(),
            ),
        };
        let mut written = Vec::new();
        for item in &section.items {
            match item {
                BundleItem::Bookmark { id, use_note, custom_note, custom_description } => {
                    let Some(Item::Link { url, title, description, note, site_name, tags }) =
                        link(conn, *id, *use_note, custom_note.as_deref(), custom_description.as_deref())?
                    else {
                        left += 1;
                        continue;
                    };
                    // What the reader would skip is not written; credentials (`user:pass@`) are dropped.
                    let Ok(url) = format::link_url(&url) else { continue };
                    let key = crate::dedupe::url_key(&url).unwrap_or_else(|| url.clone());
                    if !seen_links.insert(key) {
                        continue;
                    }
                    written.push(Item::Link { url, title, description, note, site_name, tags });
                }
                BundleItem::Feed { uid } => {
                    let Some(feed) = feeds_by_uid.get(uid.as_str()) else {
                        left += 1;
                        continue;
                    };
                    let Ok(url) = format::feed_url(&feed.url).map(|u| u.to_string()) else { continue };
                    if !seen_feeds.insert(url.clone()) {
                        continue;
                    }
                    written.push(Item::Feed {
                        url,
                        site: feed.site.as_deref().and_then(|s| format::link_url(s).ok()),
                        title: feed.title.as_deref().and_then(|t| format::line(t, ITEM_TITLE_LEN)),
                        description: None,
                        tags: Vec::new(),
                    });
                }
            }
        }
        items += written.len() as u32;
        match name {
            // Only the dedicated Feeds section routes to `feed_items` last; feeds in named collections/tags stay inside those sections.
            _ if section.origin == BundleOrigin::Feeds => {
                if !written.is_empty() {
                    if feed_custom_name.is_none() {
                        feed_custom_name = custom_section_name;
                    }
                    if feed_description.is_none() {
                        feed_description = section.description.as_deref().and_then(|d| format::paragraph(d, DESCRIPTION_LEN));
                    }
                    if feed_icon.is_none() {
                        feed_icon = section.icon.as_deref().and_then(format::emoji_icon);
                    }
                    feed_items.extend(written);
                }
            }
            None => top.extend(written),
            Some(_) if written.is_empty() => {}
            // A section without a name reads as the top level: so it is written.
            Some(name) if name.is_empty() => top.extend(written),
            Some(name) => named.push((
                name,
                section.description.as_deref().and_then(|d| format::paragraph(d, DESCRIPTION_LEN)),
                section.icon.as_deref().and_then(format::emoji_icon),
                written,
            )),
        }
    }
    // A collection or a tag named as the feeds' section keeps its links apart from the feeds.
    let final_feeds_name = feed_custom_name.unwrap_or(feeds_name);
    let apart = |name: String| -> String {
        if feed_items.is_empty() || name.to_lowercase() != final_feeds_name.to_lowercase() {
            return name;
        }
        let word = format::line(&model.links_word, SECTION_LEN / 4).unwrap_or_else(|| "links".to_owned());
        let suffix = format!(" · {word}");
        let max_prefix = SECTION_LEN.saturating_sub(suffix.chars().count());
        let prefix: String = name.chars().take(max_prefix).collect();
        let prefix = prefix.trim_end();
        format::line(&format!("{prefix}{suffix}"), SECTION_LEN).unwrap_or(name)
    };
    let mut sections: Vec<Section> = Vec::new();
    for (name, description, icon, written) in named {
        let name = apart(name);
        match sections.iter_mut().find(|s| s.name == name) {
            Some(same) => {
                if same.description.is_none() {
                    same.description = description;
                }
                if same.icon.is_none() {
                    same.icon = icon;
                }
                same.items.extend(written);
            }
            None => sections.push(Section { name, description, icon, items: written }),
        }
    }
    if !feed_items.is_empty() {
        sections.push(Section {
            name: final_feeds_name,
            description: feed_description,
            icon: feed_icon,
            items: feed_items,
        });
    }
    let section_count = sections.len();
    let title = format::line(&model.title, TITLE_LEN).unwrap_or_default();
    let author_name = format::line(&model.author_name, AUTHOR_LEN);
    let author_url = model.author_url.as_deref().and_then(|u| format::link_url(u).ok());
    let author_bio = model.author_bio.as_deref().and_then(|b| format::line(b, BIO_LEN));
    let mut author_links: Vec<AuthorLink> = Vec::new();
    if let Some(raw_links) = &model.author_links {
        let mut seen_author_urls = HashSet::new();
        for link_in in raw_links {
            if author_links.len() >= AUTHOR_LINKS_MAX {
                break;
            }
            let Ok(url) = format::link_url(&link_in.url) else { continue };
            let key = crate::dedupe::url_key(&url).unwrap_or_else(|| url.clone());
            if !seen_author_urls.insert(key) {
                continue;
            }
            let label = link_in.label.as_deref().and_then(|l| format::line(l, AUTHOR_LINK_LABEL_LEN));
            author_links.push(AuthorLink { label, url });
        }
    }
    let author = (author_name.is_some() || author_url.is_some() || author_bio.is_some() || !author_links.is_empty()).then(|| Author {
        name: author_name,
        url: author_url,
        bio: author_bio,
        links: author_links,
    });
    let license = match model.license.as_deref() {
        None => Some("CC-BY-4.0".to_owned()),
        Some(raw) => format::line(raw, LICENSE_LEN),
    };
    let mut file = ListFile {
        format: "koona",
        app: "pin",
        kind: "list",
        version: export::WRITER_VERSION,
        generator: generator.to_owned(),
        id: export::slug(&title),
        description: format::paragraph(&model.description, DESCRIPTION_LEN),
        icon: model.icon.as_deref().and_then(format::emoji_icon),
        title,
        author,
        authors: Vec::new(),
        license,
        language: format::language(language.trim()),
        updated: format::date(today),
        homepage: model.homepage.as_deref().and_then(|h| format::link_url(h).ok()),
        origin: None,
        self_url: None,
        sections,
        items: top,
    };
    file.version = export::version_for(&file);
    let text = serde_json::to_string_pretty(&file).expect("a list is plain data") + "\n";
    if items as usize > MAX_ITEMS || section_count > MAX_SECTIONS || text.len() > MAX_BYTES {
        let bytes = u32::try_from(text.len()).unwrap_or(u32::MAX);
        return Ok(BundleBuild { text: String::new(), items, left, too_big: Some(bytes) });
    }
    Ok(BundleBuild { text, items, left, too_big: None })
}

const PUBLISH_MAX_BYTES: usize = 512 * 1024;
const PUBLISH_RESPONSE_MAX_BYTES: usize = 64 * 1024;

#[derive(Serialize)]
struct PublishEnvelope<'a> {
    visibility: PublishVisibility,
    kpin: &'a serde_json::Value,
}

fn value_has_url_credentials(value: &serde_json::Value) -> bool {
    let check_str = |s: &str| {
        Url::parse(s.trim()).ok().is_some_and(|u| !u.username().is_empty() || u.password().is_some())
    };
    let check_field = |obj: &serde_json::Map<String, serde_json::Value>, key: &str| {
        obj.get(key).and_then(serde_json::Value::as_str).is_some_and(check_str)
    };
    let check_author = |v: &serde_json::Value| {
        let Some(obj) = v.as_object() else { return false };
        if check_field(obj, "url") {
            return true;
        }
        obj.get("links")
            .and_then(serde_json::Value::as_array)
            .is_some_and(|links| links.iter().any(|l| l.as_object().is_some_and(|o| check_field(o, "url"))))
    };
    let check_items = |v: Option<&serde_json::Value>| {
        v.and_then(serde_json::Value::as_array)
            .is_some_and(|items| items.iter().any(|item| item.as_object().is_some_and(|o| check_field(o, "url") || check_field(o, "site"))))
    };
    let Some(root) = value.as_object() else { return false };
    if check_field(root, "homepage") || check_field(root, "self_url") {
        return true;
    }
    if root.get("origin").and_then(serde_json::Value::as_object).is_some_and(|o| check_field(o, "url")) {
        return true;
    }
    if root.get("author").is_some_and(check_author) {
        return true;
    }
    if root.get("authors").and_then(serde_json::Value::as_array).is_some_and(|a| a.iter().any(check_author)) {
        return true;
    }
    if check_items(root.get("items")) {
        return true;
    }
    root.get("sections")
        .and_then(serde_json::Value::as_array)
        .is_some_and(|secs| secs.iter().any(|sec| sec.as_object().is_some_and(|o| check_items(o.get("items")))))
}

fn prepare_publish_body(text: &str, visibility: PublishVisibility) -> Result<String, CommandError> {
    let parsed = format::parse(text)?;
    if parsed.not_web > 0 || parsed.invalid > 0 || parsed.skipped_items > 0 {
        return Err(CommandError::invalid("List contains invalid or unsupported items"));
    }
    let trimmed = text.strip_prefix('\u{feff}').unwrap_or(text);
    let value: serde_json::Value = serde_json::from_str(trimmed).map_err(|_| CommandError::invalid("Invalid .kpin JSON"))?;
    if value_has_url_credentials(&value) {
        return Err(CommandError::invalid("List URLs may not contain embedded credentials"));
    }
    let compact_kpin = serde_json::to_string(&value).map_err(CommandError::internal)?;
    if compact_kpin.len() > PUBLISH_MAX_BYTES {
        return Err(CommandError::detailed(
            ErrorCode::InvalidRequest,
            ErrorDetail::PublishTooLarge,
            "List exceeds the 512 KB publish limit",
        ));
    }
    serde_json::to_string(&PublishEnvelope { visibility, kpin: &value }).map_err(CommandError::internal)
}

async fn read_bounded_response(mut response: reqwest::Response, max_bytes: usize) -> Result<Vec<u8>, CommandError> {
    let mut buf = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| CommandError::new(ErrorCode::Network, format!("Publish response failed: {e}")))?
    {
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            return Err(CommandError::new(ErrorCode::Network, "Publish response exceeded size limit"));
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredAddmeAuth {
    email: String,
    token: String,
}

#[derive(Debug, Clone)]
pub struct PublishAuthHeaders {
    pub bearer: String,
    pub lease: Option<String>,
    pub from_supporter: bool,
}

static ADDME_AUTH_IO: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn addme_auth_path(app: &AppHandle) -> PathBuf {
    app.state::<Arc<crate::library_state::Library>>().paths.folder().join(ADDME_AUTH_FILE)
}

fn read_addme_auth_sync(path: &std::path::Path) -> Option<StoredAddmeAuth> {
    let _guard = ADDME_AUTH_IO.lock().unwrap_or_else(|e| e.into_inner());
    let text = crate::secrets::read(path).ok().flatten()?;
    serde_json::from_str::<StoredAddmeAuth>(&text).ok().filter(|a| !a.token.trim().is_empty())
}

fn write_addme_auth_sync(path: &std::path::Path, auth: &StoredAddmeAuth) -> Result<(), CommandError> {
    let _guard = ADDME_AUTH_IO.lock().unwrap_or_else(|e| e.into_inner());
    let text = serde_json::to_string_pretty(auth).map_err(CommandError::internal)?;
    crate::secrets::write(path, &text).map_err(CommandError::internal)
}

fn clear_addme_auth_sync(path: &std::path::Path) {
    let _guard = ADDME_AUTH_IO.lock().unwrap_or_else(|e| e.into_inner());
    let _ = crate::secrets::delete(path);
}

fn clear_addme_auth_if_matches_sync(path: &std::path::Path, expected_token: &str) {
    let _guard = ADDME_AUTH_IO.lock().unwrap_or_else(|e| e.into_inner());
    let matches = crate::secrets::read(path)
        .ok()
        .flatten()
        .and_then(|text| serde_json::from_str::<StoredAddmeAuth>(&text).ok())
        .is_some_and(|stored| stored.token == expected_token);
    if matches {
        let _ = crate::secrets::delete(path);
    }
}

async fn read_addme_auth_async(app: &AppHandle) -> Option<StoredAddmeAuth> {
    let path = addme_auth_path(app);
    tauri::async_runtime::spawn_blocking(move || read_addme_auth_sync(&path)).await.ok().flatten()
}

async fn write_addme_auth_async(app: &AppHandle, auth: StoredAddmeAuth) -> Result<(), CommandError> {
    let path = addme_auth_path(app);
    tauri::async_runtime::spawn_blocking(move || write_addme_auth_sync(&path, &auth))
        .await
        .map_err(CommandError::internal)?
}

async fn clear_addme_auth_async(app: &AppHandle) {
    let path = addme_auth_path(app);
    let _ = tauri::async_runtime::spawn_blocking(move || clear_addme_auth_sync(&path)).await;
}

async fn clear_addme_auth_if_matches_async(app: &AppHandle, expected_token: String) {
    let path = addme_auth_path(app);
    let _ = tauri::async_runtime::spawn_blocking(move || clear_addme_auth_if_matches_sync(&path, &expected_token)).await;
}

fn build_publish_client() -> Result<reqwest::Client, CommandError> {
    let limits = crate::metadata::Limits {
        allow: crate::net_guard::public_ip,
        connect_timeout: Duration::from_secs(6),
        timeout: Duration::from_secs(15),
        max_body: PUBLISH_RESPONSE_MAX_BYTES,
        max_redirects: 0,
    };
    crate::metadata::guarded(&limits)
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(crate::metadata::FEED_USER_AGENT)
        .build()
        .map_err(CommandError::internal)
}

async fn refresh_supporter_auth(app: &AppHandle) -> Result<Option<PublishAuthHeaders>, CommandError> {
    Ok(crate::billing::sync_credentials(app, true)
        .await?
        .map(|(bearer, lease)| PublishAuthHeaders { bearer, lease: Some(lease), from_supporter: true }))
}

async fn resolve_auth(
    app: &AppHandle,
    visibility: PublishVisibility,
    refresh_supporter: bool,
    require_auth: bool,
) -> Result<Option<PublishAuthHeaders>, CommandError> {
    if !require_auth && visibility == PublishVisibility::Unlisted {
        return Ok(None);
    }
    let has_plan = crate::billing::has_plan(app);
    if visibility == PublishVisibility::Author {
        if !has_plan {
            return Err(CommandError::detailed(
                ErrorCode::InvalidRequest,
                ErrorDetail::PublishSupporterRequired,
                "An active Koona Pin Supporter plan is required to publish Author lists",
            ));
        }
        let Some((bearer, lease)) = crate::billing::sync_credentials(app, refresh_supporter).await? else {
            return Err(CommandError::detailed(
                ErrorCode::InvalidRequest,
                ErrorDetail::PublishSupporterRequired,
                "An active Koona Pin Supporter plan is required to publish Author lists",
            ));
        };
        return Ok(Some(PublishAuthHeaders { bearer, lease: Some(lease), from_supporter: true }));
    }
    if has_plan {
        if let Some((bearer, lease)) = crate::billing::sync_credentials(app, refresh_supporter).await? {
            return Ok(Some(PublishAuthHeaders { bearer, lease: Some(lease), from_supporter: true }));
        }
    }
    if let Some(stored) = read_addme_auth_async(app).await {
        return Ok(Some(PublishAuthHeaders { bearer: stored.token, lease: None, from_supporter: false }));
    }
    Err(CommandError::detailed(
        ErrorCode::InvalidRequest,
        ErrorDetail::PublishAuthRequired,
        "Sign in to publish to the public Community catalog",
    ))
}

fn map_publish_http_error(status: reqwest::StatusCode, body: &str) -> CommandError {
    let parsed = serde_json::from_str::<serde_json::Value>(body).ok();
    let code_str = parsed.as_ref().and_then(|v| v.get("error")).and_then(serde_json::Value::as_str).unwrap_or("");
    let msg = parsed
        .as_ref()
        .and_then(|v| v.get("message").or_else(|| v.get("error")).and_then(serde_json::Value::as_str).map(str::to_owned))
        .unwrap_or_else(|| format!("Publish failed with HTTP {}", status.as_u16()));
    match status.as_u16() {
        401 => CommandError::detailed(ErrorCode::InvalidRequest, ErrorDetail::PublishAuthRequired, msg),
        403 if code_str == "supporter_required" => {
            CommandError::detailed(ErrorCode::InvalidRequest, ErrorDetail::PublishSupporterRequired, msg)
        }
        404 => CommandError::new(ErrorCode::NotFound, msg),
        409 if code_str == "author_limit_reached" => {
            CommandError::detailed(ErrorCode::Conflict, ErrorDetail::PublishAuthorLimit, msg)
        }
        413 => CommandError::detailed(ErrorCode::InvalidRequest, ErrorDetail::PublishTooLarge, msg),
        429 => CommandError::detailed(ErrorCode::InvalidRequest, ErrorDetail::PublishRateLimited, msg),
        400 | 403 | 422 => CommandError::detailed(ErrorCode::InvalidRequest, ErrorDetail::PublishRejected, msg),
        _ => CommandError::new(ErrorCode::Network, msg),
    }
}

async fn send_publish_request(
    client: &reqwest::Client,
    method: reqwest::Method,
    endpoint: &Url,
    json_body: String,
    auth: Option<&PublishAuthHeaders>,
    allow: fn(IpAddr) -> bool,
) -> Result<(reqwest::StatusCode, Vec<u8>), CommandError> {
    crate::metadata::check_address(endpoint, allow).await.map_err(|err| {
        let message = match err {
            crate::metadata::FetchError::Refused => "Publish endpoint address was refused",
            crate::metadata::FetchError::Timeout => "Publish endpoint timed out",
            crate::metadata::FetchError::Failed => "Publish endpoint could not be reached",
        };
        CommandError::new(ErrorCode::Network, message)
    })?;
    let mut req = client
        .request(method, endpoint.clone())
        .header(reqwest::header::ACCEPT, "application/json")
        .header(reqwest::header::CONTENT_TYPE, "application/json; charset=utf-8")
        .body(json_body);
    if let Some(a) = auth {
        req = req.header(reqwest::header::AUTHORIZATION, format!("Bearer {}", a.bearer));
        if let Some(lease) = &a.lease {
            req = req.header("X-Koona-Lease", lease);
        }
    }
    let response = req
        .send()
        .await
        .map_err(|e| CommandError::new(ErrorCode::Network, format!("Publish request failed: {e}")))?;
    let status = response.status();
    let bytes = read_bounded_response(response, PUBLISH_RESPONSE_MAX_BYTES).await?;
    Ok((status, bytes))
}

async fn publish_prepared_to_endpoint(
    client: &reqwest::Client,
    endpoint: &Url,
    json_body: String,
    auth: Option<&PublishAuthHeaders>,
    allow: fn(IpAddr) -> bool,
) -> Result<PublishedList, CommandError> {
    let (status, bytes) = send_publish_request(client, reqwest::Method::POST, endpoint, json_body, auth, allow).await?;
    if status.is_success() {
        return serde_json::from_slice::<PublishedList>(&bytes)
            .map_err(|e| CommandError::new(ErrorCode::Network, format!("Invalid publish response: {e}")));
    }
    let body = String::from_utf8_lossy(&bytes);
    Err(map_publish_http_error(status, &body))
}

/// Validates and publishes a `.kpin` bundle to the shortlink endpoint via `net_guard`.
pub async fn publish_to_endpoint(
    client: &reqwest::Client,
    endpoint: &Url,
    text: &str,
    visibility: PublishVisibility,
    allow: fn(IpAddr) -> bool,
) -> Result<PublishedList, CommandError> {
    let body = prepare_publish_body(text, visibility)?;
    publish_prepared_to_endpoint(client, endpoint, body, None, allow).await
}

async fn update_prepared_to_endpoint(
    client: &reqwest::Client,
    endpoint: &Url,
    id: &str,
    json_body: String,
    visibility: PublishVisibility,
    auth: Option<&PublishAuthHeaders>,
    allow: fn(IpAddr) -> bool,
) -> Result<PublishedList, CommandError> {
    if !valid_published_id(id) {
        return Err(CommandError::new(ErrorCode::InvalidRequest, "Invalid published list id"));
    }
    let mut target = endpoint.clone();
    {
        let mut segments = target.path_segments_mut().map_err(|_| CommandError::new(ErrorCode::InvalidRequest, "Invalid update endpoint"))?;
        segments.pop_if_empty();
        segments.push(id);
    }
    let (status, bytes) = send_publish_request(client, reqwest::Method::PUT, &target, json_body, auth, allow).await?;
    if status.is_success() {
        let parsed: serde_json::Value =
            serde_json::from_slice(&bytes).map_err(|e| CommandError::new(ErrorCode::Network, format!("Invalid update response: {e}")))?;
        let resp_id = parsed.get("id").and_then(serde_json::Value::as_str).unwrap_or(id).to_owned();
        let url = parsed
            .get("url")
            .and_then(serde_json::Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| CommandError::new(ErrorCode::Network, "Update response missing list URL"))?
            .to_owned();
        let kpin_url = parsed.get("kpin_url").and_then(serde_json::Value::as_str).map(str::to_owned);
        let fallback_vis = match visibility {
            PublishVisibility::Unlisted => "unlisted",
            PublishVisibility::Community => "community",
            PublishVisibility::Author => "author",
        };
        let vis_str = parsed
            .get("visibility")
            .and_then(serde_json::Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(fallback_vis)
            .to_owned();
        let tier = parsed.get("tier").and_then(serde_json::Value::as_str).map(str::to_owned);
        return Ok(PublishedList {
            id: resp_id,
            url,
            kpin_url,
            visibility: vis_str,
            tier,
            delete_token: String::new(),
        });
    }
    let body_str = String::from_utf8_lossy(&bytes);
    Err(map_publish_http_error(status, &body_str))
}

/// Validates and updates an existing published `.kpin` list via `PUT <endpoint>/<id>`.
pub async fn update_to_endpoint(
    client: &reqwest::Client,
    endpoint: &Url,
    id: &str,
    text: &str,
    visibility: PublishVisibility,
    auth: Option<&PublishAuthHeaders>,
    allow: fn(IpAddr) -> bool,
) -> Result<PublishedList, CommandError> {
    if !valid_published_id(id) {
        return Err(CommandError::new(ErrorCode::InvalidRequest, "Invalid published list id"));
    }
    let body = prepare_publish_body(text, visibility)?;
    update_prepared_to_endpoint(client, endpoint, id, body, visibility, auth, allow).await
}

/// Publishes a bundle `.kpin` text to `addme.dev` and returns the short link + delete token.
#[tauri::command]
pub async fn publish_bundle_link(
    app: AppHandle,
    text: String,
    visibility: PublishVisibility,
) -> Result<PublishedList, CommandError> {
    let json_body = tauri::async_runtime::spawn_blocking(move || prepare_publish_body(&text, visibility))
        .await
        .map_err(CommandError::internal)??;
    let endpoint = Url::parse(DEFAULT_PUBLISH_ENDPOINT).map_err(CommandError::internal)?;
    if endpoint.scheme() != "https" {
        return Err(CommandError::new(ErrorCode::InvalidRequest, "Publish endpoint must use HTTPS"));
    }
    let client = build_publish_client()?;
    let auth = resolve_auth(&app, visibility, false, false).await?;
    match publish_prepared_to_endpoint(&client, &endpoint, json_body.clone(), auth.as_ref(), crate::net_guard::public_ip).await {
        Ok(res) => Ok(res),
        Err(err) if err.detail == Some(ErrorDetail::PublishAuthRequired) => {
            if let Some(prev) = &auth {
                if prev.from_supporter {
                    if let Ok(Some(refreshed)) = refresh_supporter_auth(&app).await {
                        return publish_prepared_to_endpoint(&client, &endpoint, json_body, Some(&refreshed), crate::net_guard::public_ip).await;
                    }
                } else {
                    clear_addme_auth_if_matches_async(&app, prev.bearer.clone()).await;
                }
            }
            Err(err)
        }
        Err(err) => Err(err),
    }
}

/// Updates an existing published `.kpin` list on `addme.dev` in place (`PUT /pin/api/lists/:id`).
#[tauri::command]
pub async fn update_bundle_link(
    app: AppHandle,
    id: String,
    text: String,
    visibility: PublishVisibility,
) -> Result<PublishedList, CommandError> {
    if !valid_published_id(&id) {
        return Err(CommandError::new(ErrorCode::InvalidRequest, "Invalid published list id"));
    }
    let json_body = tauri::async_runtime::spawn_blocking(move || prepare_publish_body(&text, visibility))
        .await
        .map_err(CommandError::internal)??;
    let endpoint = Url::parse(DEFAULT_PUBLISH_ENDPOINT).map_err(CommandError::internal)?;
    if endpoint.scheme() != "https" {
        return Err(CommandError::new(ErrorCode::InvalidRequest, "Publish endpoint must use HTTPS"));
    }
    let client = build_publish_client()?;
    let auth = resolve_auth(&app, visibility, false, true).await?;
    match update_prepared_to_endpoint(&client, &endpoint, &id, json_body.clone(), visibility, auth.as_ref(), crate::net_guard::public_ip).await {
        Ok(res) => Ok(res),
        Err(err) if err.detail == Some(ErrorDetail::PublishAuthRequired) => {
            if let Some(prev) = &auth {
                if prev.from_supporter {
                    if let Ok(Some(refreshed)) = refresh_supporter_auth(&app).await {
                        return update_prepared_to_endpoint(&client, &endpoint, &id, json_body, visibility, Some(&refreshed), crate::net_guard::public_ip).await;
                    }
                } else {
                    clear_addme_auth_if_matches_async(&app, prev.bearer.clone()).await;
                }
            }
            Err(err)
        }
        Err(err) => Err(err),
    }
}

fn valid_published_id(id: &str) -> bool {
    (2..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn valid_draft_id(id: &str) -> bool {
    (1..=80).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn valid_delete_token(token: &str) -> bool {
    (1..=256).contains(&token.len()) && token.bytes().all(|b| b.is_ascii_graphic())
}

/// Deletes a previously published shortlink via `DELETE <endpoint>/<id>` with `X-Delete-Token` or owner auth.
pub async fn delete_from_endpoint(
    client: &reqwest::Client,
    endpoint: &Url,
    id: &str,
    delete_token: &str,
    allow: fn(IpAddr) -> bool,
) -> Result<(), CommandError> {
    delete_from_endpoint_with_auth(client, endpoint, id, delete_token, None, allow).await
}

async fn delete_from_endpoint_with_auth(
    client: &reqwest::Client,
    endpoint: &Url,
    id: &str,
    delete_token: &str,
    auth: Option<&PublishAuthHeaders>,
    allow: fn(IpAddr) -> bool,
) -> Result<(), CommandError> {
    let has_token = !delete_token.trim().is_empty();
    if !valid_published_id(id) || (has_token && !valid_delete_token(delete_token)) || (!has_token && auth.is_none()) {
        return Err(CommandError::new(ErrorCode::InvalidRequest, "Invalid published list id or delete token"));
    }
    let mut target = endpoint.clone();
    {
        let mut segments = target.path_segments_mut().map_err(|_| CommandError::new(ErrorCode::InvalidRequest, "Invalid delete endpoint"))?;
        segments.pop_if_empty();
        segments.push(id);
    }
    crate::metadata::check_address(&target, allow).await.map_err(|err| {
        let message = match err {
            crate::metadata::FetchError::Refused => "Delete endpoint address was refused",
            crate::metadata::FetchError::Timeout => "Delete endpoint timed out",
            crate::metadata::FetchError::Failed => "Delete endpoint could not be reached",
        };
        CommandError::new(ErrorCode::Network, message)
    })?;
    let mut req = client.delete(target).header(reqwest::header::ACCEPT, "application/json");
    if has_token {
        req = req.header("X-Delete-Token", delete_token);
    } else if let Some(a) = auth {
        req = req.header(reqwest::header::AUTHORIZATION, format!("Bearer {}", a.bearer));
        if let Some(lease) = &a.lease {
            req = req.header("X-Koona-Lease", lease);
        }
    }
    let response = req
        .send()
        .await
        .map_err(|e| CommandError::new(ErrorCode::Network, format!("Delete request failed: {e}")))?;
    let status = response.status();
    let bytes = read_bounded_response(response, PUBLISH_RESPONSE_MAX_BYTES).await?;
    if status.is_success() || status.as_u16() == 404 {
        return Ok(());
    }
    let body = String::from_utf8_lossy(&bytes);
    let msg = serde_json::from_str::<serde_json::Value>(&body)
        .ok()
        .and_then(|v| {
            v.get("message")
                .or_else(|| v.get("error"))
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned)
        })
        .unwrap_or_else(|| format!("Delete failed with HTTP {}", status.as_u16()));
    match status.as_u16() {
        401 => Err(CommandError::detailed(ErrorCode::InvalidRequest, ErrorDetail::PublishAuthRequired, msg)),
        429 => Err(CommandError::detailed(ErrorCode::InvalidRequest, ErrorDetail::PublishRateLimited, msg)),
        400 | 403 => Err(CommandError::new(ErrorCode::InvalidRequest, msg)),
        _ => Err(CommandError::new(ErrorCode::Network, msg)),
    }
}

const DRAFT_MAX_BYTES: usize = 2 * 1024 * 1024;

fn now_utc_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

pub(crate) fn list_published_lists_rows(conn: &Connection) -> rusqlite::Result<Vec<PublishedListRecord>> {
    let mut stmt = conn.prepare_cached(
        "SELECT id, url, kpin_url, visibility, tier, title, delete_token, model_json, published_at, updated_at
         FROM published_lists
         ORDER BY updated_at DESC, published_at DESC",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(PublishedListRecord {
            id: r.get(0)?,
            url: r.get(1)?,
            kpin_url: r.get(2)?,
            visibility: r.get(3)?,
            tier: r.get(4)?,
            title: r.get(5)?,
            delete_token: r.get(6)?,
            model_json: r.get(7)?,
            published_at: r.get(8)?,
            updated_at: r.get(9)?,
        })
    })?;
    rows.collect()
}

pub(crate) fn get_published_list_row(conn: &Connection, id: &str) -> rusqlite::Result<Option<PublishedListRecord>> {
    conn.prepare_cached(
        "SELECT id, url, kpin_url, visibility, tier, title, delete_token, model_json, published_at, updated_at
         FROM published_lists WHERE id = ?1",
    )?
    .query_row([id], |r| {
        Ok(PublishedListRecord {
            id: r.get(0)?,
            url: r.get(1)?,
            kpin_url: r.get(2)?,
            visibility: r.get(3)?,
            tier: r.get(4)?,
            title: r.get(5)?,
            delete_token: r.get(6)?,
            model_json: r.get(7)?,
            published_at: r.get(8)?,
            updated_at: r.get(9)?,
        })
    })
    .optional()
}

pub(crate) fn save_published_list_row(conn: &Connection, rec: &PublishedListRecord) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO published_lists
            (id, url, kpin_url, visibility, tier, title, delete_token, model_json, published_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT(id) DO UPDATE SET
            url = excluded.url,
            kpin_url = COALESCE(NULLIF(excluded.kpin_url, ''), published_lists.kpin_url),
            visibility = excluded.visibility,
            tier = excluded.tier,
            title = excluded.title,
            delete_token = COALESCE(NULLIF(excluded.delete_token, ''), published_lists.delete_token),
            model_json = excluded.model_json,
            updated_at = excluded.updated_at",
        rusqlite::params![
            rec.id,
            rec.url,
            rec.kpin_url,
            rec.visibility,
            rec.tier,
            rec.title,
            rec.delete_token,
            rec.model_json,
            rec.published_at,
            rec.updated_at,
        ],
    )?;
    Ok(())
}

pub(crate) fn delete_published_list_row(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    tx.execute("DELETE FROM published_lists WHERE id = ?1", [id])?;
    tx.execute("UPDATE bundle_drafts SET editing_id = NULL WHERE editing_id = ?1", [id])?;
    tx.commit()?;
    Ok(())
}

pub(crate) fn list_bundle_drafts_rows(conn: &Connection) -> rusqlite::Result<Vec<BundleDraftRecord>> {
    let mut stmt = conn.prepare_cached(
        "SELECT id, title, item_count, model_json, editing_id, is_active, updated_at
         FROM bundle_drafts
         ORDER BY is_active DESC, updated_at DESC",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(BundleDraftRecord {
            id: r.get(0)?,
            title: r.get(1)?,
            item_count: u32::try_from(r.get::<_, i64>(2)?.max(0)).unwrap_or(u32::MAX),
            model_json: r.get(3)?,
            editing_id: r.get(4)?,
            is_active: r.get::<_, i64>(5)? != 0,
            updated_at: r.get(6)?,
        })
    })?;
    rows.collect()
}

pub(crate) fn save_bundle_draft_row(conn: &Connection, rec: &BundleDraftRecord) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    if rec.is_active {
        tx.execute("UPDATE bundle_drafts SET is_active = 0 WHERE id != ?1", [&rec.id])?;
    }
    tx.execute(
        "INSERT INTO bundle_drafts (id, title, item_count, model_json, editing_id, is_active, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            item_count = excluded.item_count,
            model_json = excluded.model_json,
            editing_id = excluded.editing_id,
            is_active = excluded.is_active,
            updated_at = excluded.updated_at",
        rusqlite::params![
            rec.id,
            rec.title,
            rec.item_count,
            rec.model_json,
            rec.editing_id,
            if rec.is_active { 1i64 } else { 0i64 },
            rec.updated_at,
        ],
    )?;
    tx.commit()?;
    Ok(())
}

pub(crate) fn delete_bundle_draft_row(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM bundle_drafts WHERE id = ?1", [id])?;
    Ok(())
}

#[tauri::command]
pub async fn list_published_lists(state: State<'_, Arc<DbState>>) -> Result<Vec<PublishedListRecord>, CommandError> {
    blocking(&state, |conn| Ok(list_published_lists_rows(conn)?)).await
}

#[tauri::command]
pub async fn save_published_list(
    state: State<'_, Arc<DbState>>,
    mut record: PublishedListRecord,
) -> Result<PublishedListRecord, CommandError> {
    if !valid_published_id(&record.id) {
        return Err(CommandError::new(ErrorCode::InvalidRequest, "Invalid published list id"));
    }
    if !matches!(record.visibility.as_str(), "unlisted" | "community" | "author") {
        return Err(CommandError::new(ErrorCode::InvalidRequest, "Invalid published list visibility"));
    }
    if !(record.url.starts_with("https://") || record.url.starts_with("http://")) {
        return Err(CommandError::new(ErrorCode::InvalidRequest, "Invalid published list URL"));
    }
    if record.model_json.len() > DRAFT_MAX_BYTES {
        return Err(CommandError::new(ErrorCode::InvalidRequest, "Published list draft exceeds size limit"));
    }
    let trimmed_tier = record.tier.trim().to_owned();
    record.tier = if trimmed_tier.is_empty() {
        if record.visibility == "author" { "author".to_owned() } else { "community".to_owned() }
    } else {
        trimmed_tier
    };
    record.delete_token = record.delete_token.and_then(|t| {
        let trimmed = t.trim().to_owned();
        if trimmed.is_empty() { None } else { Some(trimmed) }
    });
    let now = now_utc_iso();
    if record.published_at.trim().is_empty() {
        record.published_at = now.clone();
    }
    record.updated_at = now;
    blocking(&state, move |conn| {
        save_published_list_row(conn, &record)?;
        Ok(get_published_list_row(conn, &record.id)?.unwrap_or(record))
    })
    .await
}

#[tauri::command]
pub async fn remove_published_list(state: State<'_, Arc<DbState>>, id: String) -> Result<(), CommandError> {
    if !valid_published_id(&id) {
        return Err(CommandError::new(ErrorCode::InvalidRequest, "Invalid published list id"));
    }
    blocking(&state, move |conn| {
        delete_published_list_row(conn, &id)?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn list_bundle_drafts(state: State<'_, Arc<DbState>>) -> Result<Vec<BundleDraftRecord>, CommandError> {
    blocking(&state, |conn| Ok(list_bundle_drafts_rows(conn)?)).await
}

#[tauri::command]
pub async fn save_bundle_draft(
    state: State<'_, Arc<DbState>>,
    mut record: BundleDraftRecord,
) -> Result<BundleDraftRecord, CommandError> {
    if !valid_draft_id(&record.id) {
        return Err(CommandError::new(ErrorCode::InvalidRequest, "Invalid bundle draft id"));
    }
    if record.model_json.len() > DRAFT_MAX_BYTES {
        return Err(CommandError::new(ErrorCode::InvalidRequest, "Bundle draft exceeds size limit"));
    }
    record.editing_id = match record.editing_id {
        Some(ref id) if !id.trim().is_empty() => {
            let trimmed = id.trim();
            if !valid_published_id(trimmed) {
                return Err(CommandError::new(ErrorCode::InvalidRequest, "Invalid editing published list id"));
            }
            Some(trimmed.to_owned())
        }
        _ => None,
    };
    record.updated_at = now_utc_iso();
    blocking(&state, move |conn| {
        save_bundle_draft_row(conn, &record)?;
        Ok(record)
    })
    .await
}

#[tauri::command]
pub async fn delete_bundle_draft(state: State<'_, Arc<DbState>>, id: String) -> Result<(), CommandError> {
    if !valid_draft_id(&id) {
        return Err(CommandError::new(ErrorCode::InvalidRequest, "Invalid bundle draft id"));
    }
    blocking(&state, move |conn| {
        delete_bundle_draft_row(conn, &id)?;
        Ok(())
    })
    .await
}

/// Deletes a published `.kpin` shortlink on `addme.dev` using its `delete_token` or owner auth.
#[tauri::command]
pub async fn delete_bundle_link(
    app: AppHandle,
    state: State<'_, Arc<DbState>>,
    id: String,
    delete_token: String,
) -> Result<(), CommandError> {
    if !valid_published_id(&id) {
        return Err(CommandError::new(ErrorCode::InvalidRequest, "Invalid published list id"));
    }
    let delete_token = delete_token.trim().to_owned();
    let endpoint = Url::parse(DEFAULT_PUBLISH_ENDPOINT).map_err(CommandError::internal)?;
    if endpoint.scheme() != "https" {
        return Err(CommandError::new(ErrorCode::InvalidRequest, "Publish endpoint must use HTTPS"));
    }
    let client = build_publish_client()?;
    let auth = if delete_token.is_empty() {
        resolve_auth(&app, PublishVisibility::Community, false, true).await?
    } else {
        None
    };
    let outcome = match delete_from_endpoint_with_auth(&client, &endpoint, &id, &delete_token, auth.as_ref(), crate::net_guard::public_ip).await {
        Ok(()) => Ok(()),
        Err(err)
            if err.detail == Some(ErrorDetail::PublishAuthRequired)
                || (delete_token.is_empty()
                    && err.code == ErrorCode::InvalidRequest
                    && auth.as_ref().is_some_and(|a| a.from_supporter)
                    && !err.message.to_ascii_lowercase().contains("banned")) =>
        {
            if let Some(prev) = &auth {
                if prev.from_supporter {
                    if let Ok(Some(refreshed)) = refresh_supporter_auth(&app).await {
                        delete_from_endpoint_with_auth(&client, &endpoint, &id, &delete_token, Some(&refreshed), crate::net_guard::public_ip).await
                    } else {
                        Err(err)
                    }
                } else if err.detail == Some(ErrorDetail::PublishAuthRequired) {
                    clear_addme_auth_if_matches_async(&app, prev.bearer.clone()).await;
                    Err(err)
                } else {
                    Err(err)
                }
            } else {
                Err(err)
            }
        }
        Err(err) => Err(err),
    };
    outcome?;
    let id_for_db = id;
    blocking(&state, move |conn| {
        delete_published_list_row(conn, &id_for_db)?;
        Ok(())
    })
    .await?;
    Ok(())
}

/// Returns the current `addme.dev` publishing auth status (Supporter credentials take precedence).
#[tauri::command]
pub async fn get_addme_auth_status(app: AppHandle) -> Result<AddmeAuthStatus, CommandError> {
    let is_supporter = crate::billing::has_plan(&app);
    if is_supporter {
        if let Some(email) = crate::billing::signed_in_email(&app) {
            return Ok(AddmeAuthStatus {
                signed_in: true,
                email: Some(email),
                source: "supporter".to_owned(),
                is_supporter: true,
            });
        }
    }
    if let Some(stored) = read_addme_auth_async(&app).await {
        return Ok(AddmeAuthStatus {
            signed_in: true,
            email: Some(stored.email),
            source: "addme".to_owned(),
            is_supporter,
        });
    }
    Ok(AddmeAuthStatus {
        signed_in: false,
        email: None,
        source: "none".to_owned(),
        is_supporter,
    })
}

/// Requests a 6-digit email OTP directly from `addme.dev` for free Community publishing.
#[tauri::command]
pub async fn send_addme_auth_code(email: String) -> Result<(), CommandError> {
    let trimmed = email.trim().to_lowercase();
    if !crate::feedback::email_shape(&trimmed) {
        return Err(CommandError::detailed(ErrorCode::InvalidRequest, ErrorDetail::InvalidEmail, "Enter a valid email address"));
    }
    let endpoint = Url::parse(&format!("{DEFAULT_ADDME_AUTH_ORIGIN}/pin/api/auth/code")).map_err(CommandError::internal)?;
    let client = build_publish_client()?;
    let body = serde_json::json!({ "email": trimmed }).to_string();
    let (status, bytes) = send_publish_request(&client, reqwest::Method::POST, &endpoint, body, None, crate::net_guard::public_ip).await?;
    if status.is_success() {
        return Ok(());
    }
    let text = String::from_utf8_lossy(&bytes);
    if status.as_u16() == 400 {
        let code = serde_json::from_slice::<serde_json::Value>(&bytes)
            .ok()
            .and_then(|v| v.get("error").and_then(serde_json::Value::as_str).map(str::to_owned));
        if matches!(code.as_deref(), Some("invalid_email") | Some("disposable_email")) {
            return Err(CommandError::detailed(ErrorCode::InvalidRequest, ErrorDetail::InvalidEmail, "Invalid email address"));
        }
    }
    Err(map_publish_http_error(status, &text))
}

/// Verifies a 6-digit `addme.dev` email OTP and stores the isolated bearer token in `addme-auth.json`.
#[tauri::command]
pub async fn verify_addme_auth_code(app: AppHandle, email: String, code: String) -> Result<AddmeAuthStatus, CommandError> {
    let trimmed_email = email.trim().to_lowercase();
    let trimmed_code = code.trim();
    if trimmed_email.is_empty() || trimmed_code.is_empty() {
        return Err(CommandError::detailed(ErrorCode::InvalidRequest, ErrorDetail::WrongCode, "Enter the 6-digit code"));
    }
    let endpoint = Url::parse(&format!("{DEFAULT_ADDME_AUTH_ORIGIN}/pin/api/auth/verify")).map_err(CommandError::internal)?;
    let client = build_publish_client()?;
    let body = serde_json::json!({ "email": trimmed_email, "code": trimmed_code, "mode": "bearer" }).to_string();
    let (status, bytes) = send_publish_request(&client, reqwest::Method::POST, &endpoint, body, None, crate::net_guard::public_ip).await?;
    if !status.is_success() {
        let text = String::from_utf8_lossy(&bytes);
        if status.as_u16() == 400 {
            return Err(CommandError::detailed(ErrorCode::InvalidRequest, ErrorDetail::WrongCode, "Invalid or expired code"));
        }
        return Err(map_publish_http_error(status, &text));
    }
    let parsed: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|e| CommandError::new(ErrorCode::Network, format!("Invalid auth response: {e}")))?;
    let token = parsed
        .get("token")
        .and_then(serde_json::Value::as_str)
        .filter(|t| !t.is_empty())
        .ok_or_else(|| CommandError::new(ErrorCode::Network, "Auth response missing bearer token"))?;
    let resolved_email = parsed
        .get("user")
        .and_then(|u| u.get("email"))
        .and_then(serde_json::Value::as_str)
        .unwrap_or(&trimmed_email)
        .to_owned();
    write_addme_auth_async(&app, StoredAddmeAuth { email: resolved_email, token: token.to_owned() }).await?;
    get_addme_auth_status(app).await
}

/// Signs out of the isolated `addme.dev` author session (never affects Koona Pin Supporter).
#[tauri::command]
pub async fn sign_out_addme_auth(app: AppHandle) -> Result<(), CommandError> {
    if let Some(stored) = read_addme_auth_async(&app).await {
        if let (Ok(client), Ok(endpoint)) = (build_publish_client(), Url::parse(&format!("{DEFAULT_ADDME_AUTH_ORIGIN}/pin/api/auth/logout"))) {
            let auth = PublishAuthHeaders { bearer: stored.token, lease: None, from_supporter: false };
            let _ = send_publish_request(&client, reqwest::Method::POST, &endpoint, "{}".to_owned(), Some(&auth), crate::net_guard::public_ip).await;
        }
    }
    clear_addme_auth_async(&app).await;
    Ok(())
}

/// The bundle's list: what the panel checks its limits by and Save and Copy use.
#[tauri::command]
pub async fn build_bundle_list(app: AppHandle, state: State<'_, Arc<DbState>>, model: BundleModel) -> Result<BundleBuild, CommandError> {
    let has_feeds = model.sections.iter().any(|s| s.items.iter().any(|i| matches!(i, BundleItem::Feed { .. })));
    let followed: Vec<FeedRow> = if has_feeds {
        crate::feeds::all_feeds(&app, &state).await?.iter().map(FeedRow::from).collect()
    } else {
        Vec::new()
    };
    let generator = format!("Koona Pin {}", app.package_info().version);
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    blocking(&state, move |conn| {
        let language = crate::sorting::stored_language(conn).unwrap_or_default();
        Ok(build(conn, &model, &followed, &generator, &language, &today)?)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lists::ListError;
    use crate::lists::{apply::apply, format::parse, tests::database, ExistingLinks, ListCollection, ListImportOptions};
    use serde_json::Value;

    const VALID: &str = include_str!("../../../docs/kpin/conformance/lists/valid.kpin");
    const GENERATOR: &str = "Koona Pin 2.5.0";

    /// The links of `valid.kpin` in a collection «Rust», with its sections as tags.
    fn library() -> (Connection, i64) {
        let c = database();
        let options = ListImportOptions {
            collection: ListCollection::New { name: "Rust".into() },
            to_inbox: false,
            sections_as_tags: true,
            sections_as_subcollections: false,
            existing_links: ExistingLinks::Leave,
            follow_feeds: Vec::new(),
            leave_out: Vec::new(),
        };
        let id = apply(&c, &parse(VALID).unwrap(), &options, |_, _| {}).unwrap().report.collection_id.unwrap();
        (c, id)
    }

    fn id_of(c: &Connection, url: &str) -> i64 {
        c.query_row("SELECT id FROM bookmarks WHERE url = ?1", [url], |r| r.get(0)).unwrap()
    }

    fn feeds() -> Vec<FeedRow> {
        vec![
            FeedRow { uid: "f1".into(), url: "https://blog.rust-lang.org/feed.xml".into(), title: Some("Rust Blog".into()), site: Some("https://blog.rust-lang.org".into()) },
            FeedRow { uid: "f2".into(), url: "https://without.boats/index.xml".into(), title: None, site: None },
        ]
    }

    fn bookmark(id: i64) -> BundleItem {
        BundleItem::Bookmark { id, use_note: false, custom_note: None, custom_description: None }
    }

    fn model(sections: Vec<BundleSection>) -> BundleModel {
        BundleModel {
            title: "  Rust reading  ".into(),
            description: "Blogs and books.".into(),
            icon: None,
            author_name: " Koona ".into(),
            author_url: None,
            author_bio: None,
            author_links: None,
            homepage: None,
            license: None,
            feeds_section: "Feeds".into(),
            links_word: "links".into(),
            sections,
        }
    }

    fn section(name: &str, origin: BundleOrigin, items: Vec<BundleItem>) -> BundleSection {
        BundleSection { name: name.into(), custom_name: None, description: None, icon: None, origin, items }
    }

    fn built(c: &Connection, model: &BundleModel) -> BundleBuild {
        build(c, model, &feeds(), GENERATOR, "en", "2026-10-18").unwrap()
    }

    fn json(text: &str) -> Value {
        serde_json::from_str(text).unwrap()
    }

    fn names(value: &Value) -> Vec<String> {
        value["sections"].as_array().map_or_else(Vec::new, |s| s.iter().map(|s| s["name"].as_str().unwrap().to_owned()).collect())
    }

    /// Everything of `valid.kpin`: the collection, a loose link and both feeds.
    fn everything(c: &Connection, rust: i64) -> BundleModel {
        let loose = id_of(c, "https://this-week-in-rust.org/");
        let in_rust = [id_of(c, "https://doc.rust-lang.org/nomicon/"), id_of(c, "https://tokio.rs/")];
        model(vec![
            section("Links", BundleOrigin::Links, vec![bookmark(loose)]),
            section("Rust", BundleOrigin::Collection { id: rust }, in_rust.into_iter().map(bookmark).collect()),
            section("Feeds", BundleOrigin::Feeds, vec![BundleItem::Feed { uid: "f1".into() }, BundleItem::Feed { uid: "f2".into() }]),
        ])
    }

    #[test]
    fn links_are_the_top_level_and_feeds_have_their_section() {
        let (c, rust) = library();
        let mut m = everything(&c, rust);
        m.feeds_section = "Ленты".into();
        let b = built(&c, &m);
        assert_eq!((b.items, b.left), (5, 0));
        let value = json(&b.text);
        assert_eq!(names(&value), ["Rust", "Ленты"], "no section named Links");
        assert_eq!(value["items"].as_array().unwrap().len(), 1);
        assert_eq!(value["items"][0]["url"], "https://this-week-in-rust.org/");
        assert_eq!(value["sections"][1]["items"].as_array().unwrap().len(), 2);
        // A model without a feeds name still names them.
        m.feeds_section = "  ".into();
        assert_eq!(names(&json(&built(&c, &m).text)), ["Rust", "Feeds"]);
    }

    #[test]
    fn the_file_defaults_to_cc_by_supports_cc0_and_omitted_license_and_is_dated() {
        let (c, rust) = library();
        let value = json(&built(&c, &everything(&c, rust)).text);
        assert_eq!((&value["format"], &value["app"], &value["kind"], &value["version"]), (&"koona".into(), &"pin".into(), &"list".into(), &"1.0".into()));
        assert_eq!(value["license"], "CC-BY-4.0");
        assert_eq!(value["id"], "rust-reading");
        assert_eq!(value["title"], "Rust reading");
        assert_eq!(value["description"], "Blogs and books.");
        assert_eq!(value["author"], serde_json::json!({ "name": "Koona" }));
        assert_eq!((&value["language"], &value["updated"], &value["generator"]), (&"en".into(), &"2026-10-18".into(), &GENERATOR.into()));
        // Explicit CC0-1.0, empty/whitespace string (all rights reserved), control cleanup, and 64-char cap.
        let mut cc0 = everything(&c, rust);
        cc0.license = Some("CC0-1.0".into());
        assert_eq!(json(&built(&c, &cc0).text)["license"], "CC0-1.0");
        let mut none = everything(&c, rust);
        none.license = Some("".into());
        assert!(json(&built(&c, &none).text).get("license").is_none());
        let mut blank = everything(&c, rust);
        blank.license = Some(" \t\n ".into());
        assert!(json(&built(&c, &blank).text).get("license").is_none());
        let mut dirty = everything(&c, rust);
        dirty.license = Some(format!("CC-BY\n-4.0\t{}", "x".repeat(80)));
        let cleaned = json(&built(&c, &dirty).text)["license"].as_str().unwrap().to_owned();
        assert!(!cleaned.contains('\n') && !cleaned.contains('\t'));
        assert_eq!(cleaned.chars().count(), LICENSE_LEN);
        // Non-Latin titles without transliteration (e.g. CJK) have no `id`; unknown languages are dropped.
        let mut m = everything(&c, rust);
        m.title = "Блоги".into();
        let cyrillic = json(&built(&c, &m).text);
        assert_eq!(cyrillic["id"], "blogi");
        m.title = "日本語".into();
        m.author_name = "".into();
        let value = json(&build(&c, &m, &feeds(), GENERATOR, "not a language", "2026-10-18").unwrap().text);
        for key in ["id", "language", "author"] {
            assert!(value.get(key).is_none(), "{key}");
        }
        assert_eq!(value["license"], "CC-BY-4.0");
    }

    /// A list made from a parent (2.19.0): the interface adds the links a
    /// collection shows, and a parent shows those of the collections inside
    /// it. The section stays flat, in the parent's name.
    #[test]
    fn a_list_made_from_a_collection_carries_the_links_of_the_collections_inside_it() {
        let (c, rust) = library();
        let inside = crate::db::create_collection_under(&c, "Async", Some(rust), None, None).unwrap();
        c.execute(
            "INSERT INTO bookmarks (uid, url, title, domain, created_at, updated_at, collection_id) VALUES ('t', 'https://tokio.rs/tutorial', 'Tokio tutorial', 'tokio.rs', 'x', 'x', ?1)",
            [inside.id],
        )
        .unwrap();
        let ids = |only_collection: bool| -> Vec<BundleItem> {
            let query = crate::db::BookmarkQuery { collection_id: Some(rust), only_collection, ..Default::default() };
            crate::db::get_bookmarks(&c, &query).unwrap().items.iter().map(|b| bookmark(b.id)).collect()
        };
        let urls = |items: Vec<BundleItem>| {
            let value = json(&built(&c, &model(vec![section("Rust", BundleOrigin::Collection { id: rust }, items)])).text);
            let mut urls: Vec<String> = value["sections"][0]["items"].as_array().unwrap().iter().map(|i| i["url"].as_str().unwrap().to_owned()).collect();
            urls.sort();
            (names(&value), urls)
        };
        let (sections, with_children) = urls(ids(false));
        assert_eq!(sections, ["Rust"]);
        assert!(with_children.contains(&"https://tokio.rs/tutorial".to_owned()), "{with_children:?}");
        let (_, own) = urls(ids(true));
        assert_eq!(own.len() + 1, with_children.len());
        assert!(!own.contains(&"https://tokio.rs/tutorial".to_owned()));
    }

    #[test]
    fn a_collection_takes_its_current_name_or_keeps_the_stored_one() {
        let (c, rust) = library();
        c.execute("UPDATE collections SET name = 'Rust, renamed' WHERE id = ?1", [rust]).unwrap();
        assert_eq!(names(&json(&built(&c, &everything(&c, rust)).text)), ["Rust, renamed", "Feeds"]);
        // Deleted: the name it had when it was added, its links as they are.
        crate::db::delete_collection(&c, rust).unwrap();
        let b = built(&c, &everything(&c, rust));
        assert_eq!(names(&json(&b.text)), ["Rust", "Feeds"]);
        assert_eq!((b.items, b.left), (5, 0));
    }

    #[test]
    fn a_trashed_or_deleted_item_is_left_out_and_counted() {
        let (c, rust) = library();
        crate::db::trash_bookmark(&c, id_of(&c, "https://tokio.rs/")).unwrap();
        let nomicon = id_of(&c, "https://doc.rust-lang.org/nomicon/");
        let mut m = everything(&c, rust);
        c.execute("DELETE FROM bookmarks WHERE id = ?1", [nomicon]).unwrap();
        // An unfollowed feed is gone as well.
        m.sections[2].items.push(BundleItem::Feed { uid: "gone".into() });
        let b = built(&c, &m);
        assert_eq!((b.items, b.left), (3, 3));
        let list = parse(&b.text).unwrap();
        assert!(list.links.iter().all(|l| l.url != "https://tokio.rs/" && l.url != "https://doc.rust-lang.org/nomicon/"));
        // The collection's section had nothing left: it is not written.
        assert_eq!(names(&json(&b.text)), ["Feeds"]);
    }

    #[test]
    fn a_note_goes_in_only_when_asked_for() {
        let (c, rust) = library();
        c.execute("UPDATE bookmarks SET notes = 'My private thought', description = 'Async runtime.' WHERE url = 'https://tokio.rs/'", []).unwrap();
        let tokio = id_of(&c, "https://tokio.rs/");
        let nomicon = id_of(&c, "https://doc.rust-lang.org/nomicon/");
        let with = |use_note: bool| {
            let m = model(vec![section(
                "Links",
                BundleOrigin::Links,
                vec![
                    BundleItem::Bookmark { id: tokio, use_note, custom_note: None, custom_description: None },
                    BundleItem::Bookmark { id: nomicon, use_note: true, custom_note: None, custom_description: None },
                ],
            )]);
            parse(&built(&c, &m).text).unwrap()
        };
        let off = with(false);
        assert_eq!(off.meta.version, "1.0");
        assert_eq!(off.links[0].description.as_deref(), Some("Async runtime."));
        assert_eq!(off.links[0].note, None);
        let on = with(true);
        assert_eq!(on.meta.version, "1.1");
        assert_eq!(on.links[0].description.as_deref(), Some("Async runtime."));
        assert_eq!(on.links[0].note.as_deref(), Some("My private thought"));
        assert_eq!(on.links[1].description.as_deref(), Some("The dark arts of unsafe Rust."));
        assert_eq!(on.links[1].note, None);
        // Its tags and title come as the library has them now.
        assert_eq!(on.links[1].tags, ["book", "compiler and language", "unsafe"]);
        assert_eq!(on.links[1].title.as_deref(), Some("The Rustonomicon"));
        let _ = rust;
    }

    #[test]
    fn an_address_is_kept_once_in_the_first_section_it_is_in() {
        let (c, rust) = library();
        let tokio = id_of(&c, "https://tokio.rs/");
        // Another bookmark with the same page by `url_key`.
        c.execute("INSERT INTO bookmarks (uid, url, title, domain, created_at, updated_at) VALUES ('w', 'https://www.tokio.rs/?utm_source=x', 'Tokio again', 'tokio.rs', 'x', 'x')", []).unwrap();
        let again = id_of(&c, "https://www.tokio.rs/?utm_source=x");
        let m = model(vec![
            section("Links", BundleOrigin::Links, vec![bookmark(tokio)]),
            section("Rust", BundleOrigin::Collection { id: rust }, vec![bookmark(again), bookmark(tokio), bookmark(id_of(&c, "https://doc.rust-lang.org/nomicon/"))]),
            section("Feeds", BundleOrigin::Feeds, vec![BundleItem::Feed { uid: "f1".into() }, BundleItem::Feed { uid: "f1".into() }]),
        ]);
        let b = built(&c, &m);
        assert_eq!((b.items, b.left), (3, 0));
        let value = json(&b.text);
        assert_eq!(value["items"][0]["url"], "https://tokio.rs/");
        assert_eq!(value["sections"][0]["items"].as_array().unwrap().len(), 1);
        let list = parse(&b.text).unwrap();
        assert_eq!((list.links.len(), list.feeds.len(), list.repeated), (2, 1, 0));
    }

    #[test]
    fn past_a_limit_the_bundle_is_too_big() {
        let c = database();
        let insert = |n: usize, long: bool| -> Vec<i64> {
            let tx = c.unchecked_transaction().unwrap();
            let mut ids = Vec::new();
            let description = if long { "d".repeat(DESCRIPTION_LEN) } else { String::new() };
            for i in 0..n {
                tx.execute(
                    "INSERT INTO bookmarks (uid, url, title, description, domain, created_at, updated_at) VALUES (?1, ?2, 't', ?3, 'example.com', 'x', 'x')",
                    rusqlite::params![format!("u{long}{i}"), format!("https://example.com/{long}/{i}"), description],
                )
                .unwrap();
                ids.push(tx.last_insert_rowid());
            }
            tx.commit().unwrap();
            ids
        };
        let links = |ids: &[i64]| model(vec![section("Links", BundleOrigin::Links, ids.iter().copied().map(bookmark).collect())]);
        let ids = insert(MAX_ITEMS + 1, false);
        assert_eq!(built(&c, &links(&ids[..MAX_ITEMS])).items as usize, MAX_ITEMS);
        let over = |m: &BundleModel| build(&c, m, &[], GENERATOR, "en", "2026-10-18").unwrap();
        assert_eq!(built(&c, &links(&ids[..MAX_ITEMS])).too_big, None);
        let items = over(&links(&ids));
        assert!(items.text.is_empty() && items.too_big.is_some_and(|b| b as usize <= MAX_BYTES), "items");
        // Sections: 200 named ones are fine, 201 are not.
        let sectioned = |n: usize| model((0..n).map(|i| section(&format!("S{i}"), BundleOrigin::Tag { name: format!("s{i}") }, vec![bookmark(ids[i])])).collect());
        assert_eq!(over(&sectioned(MAX_SECTIONS)).too_big, None);
        assert!(over(&sectioned(MAX_SECTIONS + 1)).too_big.is_some(), "sections");
        // Bytes: 1,100 links with long descriptions are past 2 MB.
        let long = insert(1_100, true);
        // The size comes back, for «2.3 MB of 2 MB».
        let bytes = over(&links(&long));
        assert!(bytes.text.is_empty() && bytes.too_big.is_some_and(|b| b as usize > MAX_BYTES), "bytes");
    }

    #[test]
    fn a_section_named_as_the_feeds_one_keeps_its_links_apart() {
        let (c, rust) = library();
        c.execute("UPDATE collections SET name = 'FEEDS' WHERE id = ?1", [rust]).unwrap();
        let tokio = id_of(&c, "https://tokio.rs/");
        let mut m = everything(&c, rust);
        m.sections.push(section("feeds", BundleOrigin::Tag { name: "feeds".into() }, vec![bookmark(tokio), bookmark(id_of(&c, "https://doc.rust-lang.org/nomicon/"))]));
        let value = json(&built(&c, &m).text);
        // The tag's links were all in the collection already: it has none left.
        assert_eq!(names(&value), ["FEEDS · links", "Feeds"]);
        assert_eq!(value["sections"][1]["items"].as_array().unwrap().len(), 2, "only the feeds");
        // Without feeds in the bundle the name stays as it is.
        m.sections.retain(|s| s.origin != BundleOrigin::Feeds);
        assert_eq!(names(&json(&built(&c, &m).text)), ["FEEDS"]);
    }

    #[test]
    fn feeds_are_written_last_whatever_the_order() {
        let (c, rust) = library();
        let mut m = everything(&c, rust);
        m.sections.reverse();
        let value = json(&built(&c, &m).text);
        assert_eq!(names(&value), ["Rust", "Feeds"]);
        assert_eq!(value["items"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn a_tag_section_takes_the_tags_name() {
        let (c, _) = library();
        let tokio = id_of(&c, "https://tokio.rs/");
        let m = model(vec![section("Runtime, as added", BundleOrigin::Tag { name: "runtime".into() }, vec![bookmark(tokio)])]);
        let value = json(&built(&c, &m).text);
        assert_eq!(names(&value), ["runtime"]);
        assert!(value["items"].as_array().unwrap().is_empty());
        let blank = model(vec![section("runtime", BundleOrigin::Tag { name: "  ".into() }, vec![bookmark(tokio)])]);
        assert_eq!(names(&json(&built(&c, &blank).text)), ["runtime"]);
    }

    #[test]
    fn an_emptied_section_is_left_out_and_the_rest_stays() {
        let (c, rust) = library();
        crate::db::trash_bookmark(&c, id_of(&c, "https://tokio.rs/")).unwrap();
        crate::db::trash_bookmark(&c, id_of(&c, "https://doc.rust-lang.org/nomicon/")).unwrap();
        let mut m = everything(&c, rust);
        m.sections.retain(|s| s.origin != BundleOrigin::Feeds);
        let b = built(&c, &m);
        assert_eq!((b.items, b.left), (1, 2));
        let value = json(&b.text);
        assert!(value.get("sections").is_none(), "{value}");
        assert_eq!(value["items"][0]["url"], "https://this-week-in-rust.org/");
        assert_eq!(parse(&b.text).unwrap().sections, 0);
    }

    #[test]
    fn without_a_title_the_build_is_a_draft_save_refuses() {
        let (c, rust) = library();
        let mut m = everything(&c, rust);
        m.title = "   ".into();
        let b = built(&c, &m);
        assert_eq!(b.items, 5);
        let value = json(&b.text);
        assert_eq!(value["title"], "");
        assert!(value.get("id").is_none());
        assert_eq!(parse(&b.text).err(), Some(ListError::NotAList));
    }

    #[test]
    fn the_model_reads_as_the_interface_sends_it() {
        let m: BundleModel = serde_json::from_value(serde_json::json!({
            "title": "T", "description": "", "author_name": "", "feeds_section": "Feeds", "links_word": "links",
            "sections": [
                { "name": "Links", "origin": { "kind": "links" }, "items": [{ "kind": "bookmark", "id": 1, "use_note": true }] },
                { "name": "Dev", "origin": { "kind": "collection", "id": 4 }, "items": [] },
                { "name": "crypto", "origin": { "kind": "tag", "name": "crypto" }, "items": [] },
                { "name": "Feeds", "origin": { "kind": "feeds" }, "items": [{ "kind": "feed", "uid": "abc" }] }
            ]
        }))
        .unwrap();
        assert_eq!(m.sections[0].items[0], BundleItem::Bookmark { id: 1, use_note: true, custom_note: None, custom_description: None });
        assert_eq!(m.sections[1].origin, BundleOrigin::Collection { id: 4 });
        assert_eq!(m.sections[2].origin, BundleOrigin::Tag { name: "crypto".into() });
        assert_eq!(m.sections[3].items[0], BundleItem::Feed { uid: "abc".into() });
    }

    #[test]
    fn a_bundle_reads_back_and_imports_into_an_empty_library_as_the_same_items() {
        let (c, rust) = library();
        let b = built(&c, &everything(&c, rust));
        let list = parse(&b.text).unwrap();
        assert_eq!((list.links.len(), list.feeds.len(), list.sections), (3, 2, 2));
        assert_eq!((list.repeated, list.not_web, list.invalid, list.skipped_items, list.skipped_details), (0, 0, 0, 0, 0));
        let fresh = database();
        let preview = crate::lists::preview::preview(&fresh, &list, "rust-reading.kpin").unwrap();
        assert_eq!((preview.new_links, preview.new_feeds.len()), (3, 2));
        let options = ListImportOptions {
            collection: ListCollection::None,
            to_inbox: false,
            sections_as_tags: false,
            sections_as_subcollections: false,
            existing_links: ExistingLinks::Leave,
            follow_feeds: preview.new_feeds.iter().map(|f| f.url.clone()).collect(),
            leave_out: Vec::new(),
        };
        let report = apply(&fresh, &list, &options, |_, _| {}).unwrap().report;
        assert_eq!((report.added, report.feeds_followed), (3, 2));
        let items = |c: &Connection| -> Vec<(String, Option<String>, Option<String>)> {
            c.prepare("SELECT url, title, description FROM bookmarks WHERE deleted_at IS NULL ORDER BY url")
                .unwrap()
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .unwrap()
                .map(Result::unwrap)
                .collect()
        };
        assert_eq!(items(&fresh), items(&c));
        let tags = |c: &Connection| -> Vec<(String, String)> {
            c.prepare("SELECT b.url, t.name FROM bookmark_tags bt JOIN bookmarks b ON b.id = bt.bookmark_id JOIN tags t ON t.id = bt.tag_id ORDER BY 1, 2")
                .unwrap()
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .unwrap()
                .map(Result::unwrap)
                .collect()
        };
        assert_eq!(tags(&fresh), tags(&c));
        let followed: Vec<String> = fresh.prepare("SELECT url FROM feeds ORDER BY url").unwrap().query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
        assert_eq!(followed, ["https://blog.rust-lang.org/feed.xml", "https://without.boats/index.xml"]);
    }

    #[test]
    fn feeds_stay_inside_named_sections_and_v1_1_version_triggers_dynamically() {
        let (c, rust) = library();
        let tokio = id_of(&c, "https://tokio.rs/");
        c.execute("UPDATE bookmarks SET site_name = 'Tokio Project' WHERE id = ?1", [tokio]).unwrap();
        let mut s = section("Rust", BundleOrigin::Collection { id: rust }, vec![bookmark(tokio), BundleItem::Feed { uid: "f1".into() }]);
        s.description = Some("Curated Rust links and feed.".into());
        s.icon = Some("\u{1F980}".into());
        let mut m = model(vec![s]);
        m.author_bio = Some("Curator".into());
        m.author_url = Some("https://example.org/".into());
        m.homepage = Some("https://addme.dev/pin".into());
        let built = built(&c, &m);
        let list = parse(&built.text).unwrap();
        assert_eq!(list.meta.version, "1.1");
        assert_eq!(list.meta.author_bio.as_deref(), Some("Curator"));
        assert_eq!(list.section_details[0].description.as_deref(), Some("Curated Rust links and feed."));
        assert_eq!(list.section_details[0].icon.as_deref(), Some("\u{1F980}"));
        assert_eq!(list.links[0].site_name.as_deref(), Some("Tokio Project"));
        assert_eq!(list.feeds.len(), 1);
        assert_eq!(list.feeds[0].section.as_deref(), Some("Rust"));
    }

    async fn mock_server(status_line: &'static str, body: &'static str) -> (u16, tokio::task::JoinHandle<String>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let task = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut raw = Vec::new();
            let mut chunk = [0u8; 4096];
            let mut header_end = None;
            let mut content_len = 0usize;
            loop {
                let n = socket.read(&mut chunk).await.unwrap();
                if n == 0 {
                    break;
                }
                raw.extend_from_slice(&chunk[..n]);
                if header_end.is_none() {
                    if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                        header_end = Some(pos + 4);
                        let headers = String::from_utf8_lossy(&raw[..pos]);
                        for line in headers.lines() {
                            if let Some((k, v)) = line.split_once(':') {
                                if k.trim().eq_ignore_ascii_case("content-length") {
                                    content_len = v.trim().parse().unwrap_or(0);
                                }
                            }
                        }
                    }
                }
                if let Some(end) = header_end {
                    if raw.len() >= end + content_len {
                        break;
                    }
                }
            }
            let req = String::from_utf8_lossy(&raw).to_string();
            let resp = format!(
                "HTTP/1.1 {status_line}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            socket.write_all(resp.as_bytes()).await.unwrap();
            req
        });
        (port, task)
    }

    #[tokio::test]
    async fn publish_to_endpoint_sends_valid_kpin_and_maps_status_codes() {
        let client = crate::http::builder().build().unwrap();
        let allow_all = |_: IpAddr| true;

        // Invalid kpin is rejected before touching the network.
        let bad = publish_to_endpoint(&client, &Url::parse("http://127.0.0.1:9/pin/api/lists").unwrap(), "not json", PublishVisibility::Unlisted, allow_all).await;
        assert!(bad.is_err());

        // Raw JSON carrying embedded URL credentials or skipped items is rejected before publish.
        let with_creds = r#"{"format":"koona","app":"pin","kind":"list","version":"1.0","title":"Creds","items":[{"type":"link","url":"https://user:pass@example.org/secret"}]}"#;
        assert!(prepare_publish_body(with_creds, PublishVisibility::Unlisted).is_err());
        let with_skipped = r#"{"format":"koona","app":"pin","kind":"list","version":"1.0","title":"Mixed","items":[{"type":"link","url":"https://example.org/ok"},{"type":"link","url":"javascript:alert(1)"}]}"#;
        assert!(prepare_publish_body(with_skipped, PublishVisibility::Unlisted).is_err());

        // 201 Created success.
        let (port, req_task) = mock_server(
            "201 Created",
            r#"{"id":"abc123","url":"https://addme.dev/p/abc123","kpin_url":"https://addme.dev/p/abc123.kpin","visibility":"unlisted","encrypted":false,"delete_token":"tok123"}"#,
        )
        .await;
        let ok = publish_to_endpoint(&client, &Url::parse(&format!("http://127.0.0.1:{port}/pin/api/lists")).unwrap(), VALID, PublishVisibility::Unlisted, allow_all)
            .await
            .unwrap();
        assert_eq!(ok.id, "abc123");
        assert_eq!(ok.kpin_url.as_deref(), Some("https://addme.dev/p/abc123.kpin"));
        let sent_req = req_task.await.unwrap();
        assert!(sent_req.contains("POST /pin/api/lists"));
        let (_, body_part) = sent_req.split_once("\r\n\r\n").unwrap();
        let payload: serde_json::Value = serde_json::from_str(body_part).unwrap();
        assert!(payload["kpin"].is_object());
        assert_eq!(payload["kpin"]["format"], "koona");
        assert_eq!(payload["visibility"], "unlisted");

        // 429 Rate limited maps to InvalidRequest + PublishRateLimited detail.
        let (port, _) = mock_server("429 Too Many Requests", r#"{"error":"rate_limited","message":"Too many publishes"}"#).await;
        let err = publish_to_endpoint(&client, &Url::parse(&format!("http://127.0.0.1:{port}/pin/api/lists")).unwrap(), VALID, PublishVisibility::Community, allow_all)
            .await
            .unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidRequest);
        assert_eq!(err.detail, Some(ErrorDetail::PublishRateLimited));
        assert_eq!(err.message, "Too many publishes");

        // 413 / 422 map to dedicated ErrorDetail variants.
        let (port, _) = mock_server("413 Payload Too Large", r#"{"error":"too_large"}"#).await;
        let err413 = publish_to_endpoint(&client, &Url::parse(&format!("http://127.0.0.1:{port}/pin/api/lists")).unwrap(), VALID, PublishVisibility::Unlisted, allow_all)
            .await
            .unwrap_err();
        assert_eq!(err413.detail, Some(ErrorDetail::PublishTooLarge));

        let (port, _) = mock_server("422 Unprocessable Entity", r#"{"error":"spam_rejected"}"#).await;
        let err422 = publish_to_endpoint(&client, &Url::parse(&format!("http://127.0.0.1:{port}/pin/api/lists")).unwrap(), VALID, PublishVisibility::Community, allow_all)
            .await
            .unwrap_err();
        assert_eq!(err422.detail, Some(ErrorDetail::PublishRejected));

        // delete_from_endpoint rejects malformed id/token before touching network, sends X-Delete-Token, and handles 200/403.
        assert!(delete_from_endpoint(&client, &Url::parse("http://127.0.0.1:9/pin/api/lists").unwrap(), "../bad", "tok123", allow_all).await.is_err());
        assert!(delete_from_endpoint(&client, &Url::parse("http://127.0.0.1:9/pin/api/lists").unwrap(), "abc123", "bad\r\ntok", allow_all).await.is_err());

        let (port, del_task) = mock_server("200 OK", r#"{"ok":true}"#).await;
        delete_from_endpoint(&client, &Url::parse(&format!("http://127.0.0.1:{port}/pin/api/lists")).unwrap(), "abc123", "tok123", allow_all)
            .await
            .unwrap();
        let del_req = del_task.await.unwrap();
        assert!(del_req.starts_with("DELETE /pin/api/lists/abc123 "));
        assert!(del_req.to_ascii_lowercase().contains("x-delete-token: tok123"));

        let (port, _) = mock_server("403 Forbidden", r#"{"error":"forbidden"}"#).await;
        let del_err = delete_from_endpoint(&client, &Url::parse(&format!("http://127.0.0.1:{port}/pin/api/lists")).unwrap(), "abc123", "wrong", allow_all)
            .await
            .unwrap_err();
        assert_eq!(del_err.code, ErrorCode::InvalidRequest);

        // Phase 2: 401 -> PublishAuthRequired, 403 supporter_required -> PublishSupporterRequired, 409 author_limit_reached -> PublishAuthorLimit.
        let (port, _) = mock_server("401 Unauthorized", r#"{"error":"auth_required","message":"Sign in"}"#).await;
        let err401 = publish_to_endpoint(&client, &Url::parse(&format!("http://127.0.0.1:{port}/pin/api/lists")).unwrap(), VALID, PublishVisibility::Community, allow_all)
            .await
            .unwrap_err();
        assert_eq!(err401.detail, Some(ErrorDetail::PublishAuthRequired));

        let (port, _) = mock_server("403 Forbidden", r#"{"error":"supporter_required","message":"Supporter needed"}"#).await;
        let err_sup = publish_to_endpoint(&client, &Url::parse(&format!("http://127.0.0.1:{port}/pin/api/lists")).unwrap(), VALID, PublishVisibility::Author, allow_all)
            .await
            .unwrap_err();
        assert_eq!(err_sup.detail, Some(ErrorDetail::PublishSupporterRequired));

        let (port, _) = mock_server("409 Conflict", r#"{"error":"author_limit_reached","message":"Limit 5"}"#).await;
        let err409 = publish_to_endpoint(&client, &Url::parse(&format!("http://127.0.0.1:{port}/pin/api/lists")).unwrap(), VALID, PublishVisibility::Author, allow_all)
            .await
            .unwrap_err();
        assert_eq!(err409.code, ErrorCode::Conflict);
        assert_eq!(err409.detail, Some(ErrorDetail::PublishAuthorLimit));

        // PUT update_to_endpoint sends Authorization + X-Koona-Lease and returns updated PublishedList.
        let (port, put_task) = mock_server(
            "200 OK",
            r#"{"ok":true,"id":"abc123","url":"https://addme.dev/p/abc123","kpin_url":"https://addme.dev/p/abc123.kpin","updated_at":1234}"#,
        )
        .await;
        let auth = PublishAuthHeaders { bearer: "jwt-tok".into(), lease: Some("lease-b64".into()), from_supporter: true };
        let updated = update_to_endpoint(
            &client,
            &Url::parse(&format!("http://127.0.0.1:{port}/pin/api/lists")).unwrap(),
            "abc123",
            VALID,
            PublishVisibility::Author,
            Some(&auth),
            allow_all,
        )
        .await
        .unwrap();
        assert_eq!(updated.id, "abc123");
        assert_eq!(updated.visibility, "author");
        let put_req = put_task.await.unwrap();
        assert!(put_req.starts_with("PUT /pin/api/lists/abc123 "));
        assert!(put_req.to_ascii_lowercase().contains("authorization: bearer jwt-tok"));
        assert!(put_req.to_ascii_lowercase().contains("x-koona-lease: lease-b64"));
    }

    #[test]
    fn phase2_curation_overrides_section_rename_and_author_links() {
        let (c, rust) = library();
        let book_id = id_of(&c, "https://tokio.rs/");
        let blog_id = id_of(&c, "https://doc.rust-lang.org/nomicon/");
        c.execute(
            "UPDATE bookmarks SET description = 'Scraped junk', notes = 'Private note' WHERE id = ?1",
            [book_id],
        )
        .unwrap();
        let mut m = model(vec![
            BundleSection {
                name: "Rust".into(),
                custom_name: Some("Core Rust Reads".into()),
                description: Some("Hand-picked essentials.".into()),
                icon: Some("\u{1F980}".into()),
                origin: BundleOrigin::Collection { id: rust },
                items: vec![
                    BundleItem::Bookmark {
                        id: book_id,
                        use_note: false,
                        custom_note: Some("Start with chapters 4 and 10.".into()),
                        custom_description: Some("".into()),
                    },
                    BundleItem::Bookmark {
                        id: blog_id,
                        use_note: false,
                        custom_note: None,
                        custom_description: Some("Clean custom summary.".into()),
                    },
                ],
            },
            BundleSection {
                name: "Feeds".into(),
                custom_name: Some("Blogs".into()),
                description: Some("Weekly RSS.".into()),
                icon: None,
                origin: BundleOrigin::Feeds,
                items: vec![BundleItem::Feed { uid: "f1".into() }],
            },
        ]);
        m.author_links = Some(vec![
            AuthorLinkInput { label: Some("GitHub".into()), url: "https://github.com/koona".into() },
            AuthorLinkInput { label: Some("Bad".into()), url: "javascript:alert(1)".into() },
            AuthorLinkInput { label: Some("Site".into()), url: "https://koona.app".into() },
        ]);
        let res = built(&c, &m);
        let parsed: Value = serde_json::from_str(&res.text).unwrap();
        assert_eq!(parsed["version"], "1.1");
        assert_eq!(parsed["author"]["links"].as_array().unwrap().len(), 2);
        assert_eq!(parsed["sections"][0]["name"], "Core Rust Reads");
        assert_eq!(parsed["sections"][0]["description"], "Hand-picked essentials.");
        assert_eq!(parsed["sections"][0]["icon"], "\u{1F980}");
        let first_item = &parsed["sections"][0]["items"][0];
        assert!(first_item.get("description").is_none());
        assert_eq!(first_item["note"], "Start with chapters 4 and 10.");
        let second_item = &parsed["sections"][0]["items"][1];
        assert_eq!(second_item["description"], "Clean custom summary.");
        assert_eq!(parsed["sections"][1]["name"], "Blogs");
        assert_eq!(parsed["sections"][1]["description"], "Weekly RSS.");
    }

    #[test]
    fn phase2_edge_cases_dedup_custom_note_override_and_feeds_collision() {
        let (c, rust) = library();
        let book_id = id_of(&c, "https://tokio.rs/");
        c.execute("UPDATE bookmarks SET notes = 'Private note' WHERE id = ?1", [book_id]).unwrap();

        // 1. Canonical author_links dedup + 5-item cap with invalid URLs interspersed + custom_note overrides use_note: true.
        let long_name = "a".repeat(SECTION_LEN);
        let mut m = model(vec![
            BundleSection {
                name: "Rust".into(),
                custom_name: Some(long_name.clone()),
                description: None,
                icon: None,
                origin: BundleOrigin::Collection { id: rust },
                items: vec![BundleItem::Bookmark {
                    id: book_id,
                    use_note: true,
                    custom_note: Some("Curator note wins.".into()),
                    custom_description: None,
                }],
            },
            // Empty Feeds section must not pollute feed_custom_name/icon/description.
            BundleSection {
                name: "Feeds".into(),
                custom_name: Some("Ignored Empty Feeds".into()),
                description: Some("Ignored desc".into()),
                icon: Some("\u{1F4E1}".into()),
                origin: BundleOrigin::Feeds,
                items: vec![BundleItem::Feed { uid: "missing-uid".into() }],
            },
            BundleSection {
                name: "Feeds".into(),
                custom_name: Some(long_name.clone()),
                description: Some("Real feeds desc".into()),
                icon: None,
                origin: BundleOrigin::Feeds,
                items: vec![BundleItem::Feed { uid: "f1".into() }],
            },
        ]);
        m.author_links = Some(vec![
            AuthorLinkInput { label: Some("One".into()), url: "https://Example.com".into() },
            AuthorLinkInput { label: Some("Dup".into()), url: "https://example.com/".into() },
            AuthorLinkInput { label: Some("Bad".into()), url: "ftp://bad.example".into() },
            AuthorLinkInput { label: Some("Two".into()), url: "https://two.example".into() },
            AuthorLinkInput { label: Some("Three".into()), url: "https://three.example".into() },
            AuthorLinkInput { label: Some("Four".into()), url: "https://four.example".into() },
            AuthorLinkInput { label: Some("Five".into()), url: "https://five.example".into() },
            AuthorLinkInput { label: Some("Six".into()), url: "https://six.example".into() },
        ]);
        let res = built(&c, &m);
        let parsed: Value = serde_json::from_str(&res.text).unwrap();
        let links = parsed["author"]["links"].as_array().unwrap();
        assert_eq!(links.len(), AUTHOR_LINKS_MAX);
        assert_eq!(links[0]["label"], "One");
        assert_eq!(links[4]["label"], "Five");
        assert_eq!(parsed["sections"][0]["items"][0]["note"], "Curator note wins.");
        // 120-char collision keeps sections apart and stays within SECTION_LEN.
        let sec0 = parsed["sections"][0]["name"].as_str().unwrap();
        let sec1 = parsed["sections"][1]["name"].as_str().unwrap();
        assert_ne!(sec0, sec1);
        assert!(sec0.ends_with(" · links"));
        assert!(sec0.chars().count() <= SECTION_LEN);
        assert_eq!(sec1, long_name);
        assert_eq!(parsed["sections"][1]["description"], "Real feeds desc");
        assert!(parsed["sections"][1].get("icon").is_none());
    }

    #[tokio::test]
    async fn update_and_delete_auth_error_paths() {
        let client = crate::http::builder().build().unwrap();
        let allow_all = |_: IpAddr| true;
        let auth = PublishAuthHeaders { bearer: "jwt-tok".into(), lease: Some("lease-b64".into()), from_supporter: true };

        // PublishedList::tier omits key when None.
        let serialized = serde_json::to_value(PublishedList {
            id: "abc123".into(),
            url: "https://addme.dev/p/abc123".into(),
            kpin_url: None,
            visibility: "unlisted".into(),
            tier: None,
            delete_token: String::new(),
        })
        .unwrap();
        assert!(serialized.get("tier").is_none());

        // update_to_endpoint error paths: 401, 403, 404, 429, and 200 with missing url.
        let (port, _) = mock_server("401 Unauthorized", r#"{"error":"auth_required"}"#).await;
        let err = update_to_endpoint(&client, &Url::parse(&format!("http://127.0.0.1:{port}/pin/api/lists")).unwrap(), "abc123", VALID, PublishVisibility::Community, Some(&auth), allow_all)
            .await
            .unwrap_err();
        assert_eq!(err.detail, Some(ErrorDetail::PublishAuthRequired));

        let (port, _) = mock_server("403 Forbidden", r#"{"error":"forbidden"}"#).await;
        let err = update_to_endpoint(&client, &Url::parse(&format!("http://127.0.0.1:{port}/pin/api/lists")).unwrap(), "abc123", VALID, PublishVisibility::Community, Some(&auth), allow_all)
            .await
            .unwrap_err();
        assert_eq!(err.detail, Some(ErrorDetail::PublishRejected));

        let (port, _) = mock_server("404 Not Found", r#"{"error":"not_found"}"#).await;
        let err = update_to_endpoint(&client, &Url::parse(&format!("http://127.0.0.1:{port}/pin/api/lists")).unwrap(), "abc123", VALID, PublishVisibility::Community, Some(&auth), allow_all)
            .await
            .unwrap_err();
        assert_eq!(err.code, ErrorCode::NotFound);

        let (port, _) = mock_server(
            "200 OK",
            r#"{"ok":true,"id":"abc123","url":"https://addme.dev/p/abc123","visibility":"community","tier":"author"}"#,
        )
        .await;
        let ok_res = update_to_endpoint(&client, &Url::parse(&format!("http://127.0.0.1:{port}/pin/api/lists")).unwrap(), "abc123", VALID, PublishVisibility::Author, Some(&auth), allow_all)
            .await
            .unwrap();
        assert_eq!(ok_res.visibility, "community");
        assert_eq!(ok_res.tier.as_deref(), Some("author"));

        let (port, _) = mock_server("429 Too Many Requests", r#"{"error":"rate_limited"}"#).await;
        let err = update_to_endpoint(&client, &Url::parse(&format!("http://127.0.0.1:{port}/pin/api/lists")).unwrap(), "abc123", VALID, PublishVisibility::Community, Some(&auth), allow_all)
            .await
            .unwrap_err();
        assert_eq!(err.detail, Some(ErrorDetail::PublishRateLimited));

        let (port, _) = mock_server("200 OK", r#"{"ok":true,"id":"abc123"}"#).await;
        let err = update_to_endpoint(&client, &Url::parse(&format!("http://127.0.0.1:{port}/pin/api/lists")).unwrap(), "abc123", VALID, PublishVisibility::Community, Some(&auth), allow_all)
            .await
            .unwrap_err();
        assert_eq!(err.code, ErrorCode::Network);

        // delete_from_endpoint_with_auth: empty token + None -> InvalidRequest; empty token + auth -> Bearer+Lease; 401 -> PublishAuthRequired.
        let err = delete_from_endpoint_with_auth(&client, &Url::parse("http://127.0.0.1:9/pin/api/lists").unwrap(), "abc123", "", None, allow_all)
            .await
            .unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidRequest);

        let (port, del_task) = mock_server("200 OK", r#"{"ok":true}"#).await;
        delete_from_endpoint_with_auth(&client, &Url::parse(&format!("http://127.0.0.1:{port}/pin/api/lists")).unwrap(), "abc123", "", Some(&auth), allow_all)
            .await
            .unwrap();
        let req = del_task.await.unwrap().to_ascii_lowercase();
        assert!(req.contains("authorization: bearer jwt-tok"));
        assert!(req.contains("x-koona-lease: lease-b64"));

        let (port, _) = mock_server("401 Unauthorized", r#"{"error":"auth_required"}"#).await;
        let err = delete_from_endpoint_with_auth(&client, &Url::parse(&format!("http://127.0.0.1:{port}/pin/api/lists")).unwrap(), "abc123", "", Some(&auth), allow_all)
            .await
            .unwrap_err();
        assert_eq!(err.detail, Some(ErrorDetail::PublishAuthRequired));
    }

    #[test]
    fn addme_auth_file_roundtrip_and_token_matched_clear() {
        let dir = std::env::temp_dir().join(format!("koona-addme-auth-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join(ADDME_AUTH_FILE);
        let _ = std::fs::remove_file(&path);

        write_addme_auth_sync(&path, &StoredAddmeAuth { email: "a@example.com".into(), token: "tok-1".into() }).unwrap();
        let read = read_addme_auth_sync(&path).unwrap();
        assert_eq!(read.email, "a@example.com");
        assert_eq!(read.token, "tok-1");

        // Mismatched token must not clear a fresher session.
        clear_addme_auth_if_matches_sync(&path, "stale-tok");
        assert_eq!(read_addme_auth_sync(&path).unwrap().token, "tok-1");

        // Matching token clears the file.
        clear_addme_auth_if_matches_sync(&path, "tok-1");
        assert!(read_addme_auth_sync(&path).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn published_lists_and_bundle_drafts_sqlite_crud() {
        let conn = database();
        assert!(list_published_lists_rows(&conn).unwrap().is_empty());
        assert!(list_bundle_drafts_rows(&conn).unwrap().is_empty());

        let first = PublishedListRecord {
            id: "list-a".into(),
            url: "https://addme.dev/p/list-a".into(),
            kpin_url: Some("https://addme.dev/p/list-a.kpin".into()),
            visibility: "community".into(),
            tier: "community".into(),
            title: "First list".into(),
            delete_token: Some("secret-tok".into()),
            model_json: r#"{"v":1}"#.into(),
            published_at: "2026-12-12T10:00:00.000Z".into(),
            updated_at: "2026-12-12T10:00:00.000Z".into(),
        };
        save_published_list_row(&conn, &first).unwrap();

        let second = PublishedListRecord {
            id: "list-b".into(),
            url: "https://addme.dev/p/list-b".into(),
            kpin_url: None,
            visibility: "author".into(),
            tier: "author".into(),
            title: "Second list".into(),
            delete_token: None,
            model_json: r#"{"v":1}"#.into(),
            published_at: "2026-12-12T11:00:00.000Z".into(),
            updated_at: "2026-12-12T11:00:00.000Z".into(),
        };
        save_published_list_row(&conn, &second).unwrap();
        let all = list_published_lists_rows(&conn).unwrap();
        assert_eq!(all.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), vec!["list-b", "list-a"]);

        // Upsert on conflict preserves existing `delete_token` when update sends None/empty, and moves row to top by `updated_at`.
        let updated_first = PublishedListRecord {
            title: "First list (v2)".into(),
            delete_token: None,
            updated_at: "2026-12-12T12:00:00.000Z".into(),
            ..first
        };
        save_published_list_row(&conn, &updated_first).unwrap();
        let all = list_published_lists_rows(&conn).unwrap();
        assert_eq!(all.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), vec!["list-a", "list-b"]);
        assert_eq!(all[0].title, "First list (v2)");
        assert_eq!(all[0].delete_token.as_deref(), Some("secret-tok"));

        delete_published_list_row(&conn, "list-a").unwrap();
        assert_eq!(list_published_lists_rows(&conn).unwrap().len(), 1);

        // Multi-draft save, `is_active` exclusivity switching, listing order, editing_id clearing, and deletion.
        let d1 = BundleDraftRecord {
            id: "draft-1".into(),
            title: "Draft 1".into(),
            item_count: 2,
            model_json: r#"{"v":1,"title":"Draft 1"}"#.into(),
            editing_id: None,
            is_active: true,
            updated_at: "2026-12-12T10:00:00.000Z".into(),
        };
        save_bundle_draft_row(&conn, &d1).unwrap();
        let d2 = BundleDraftRecord {
            id: "draft-2".into(),
            title: "Draft 2".into(),
            item_count: 4,
            model_json: r#"{"v":1,"title":"Draft 2"}"#.into(),
            editing_id: Some("list-b".into()),
            is_active: true,
            updated_at: "2026-12-12T10:05:00.000Z".into(),
        };
        save_bundle_draft_row(&conn, &d2).unwrap();
        let drafts = list_bundle_drafts_rows(&conn).unwrap();
        assert_eq!(drafts.iter().map(|d| d.id.as_str()).collect::<Vec<_>>(), vec!["draft-2", "draft-1"]);
        assert!(drafts[0].is_active);
        assert!(!drafts[1].is_active);
        assert_eq!(drafts[0].editing_id.as_deref(), Some("list-b"));

        // Deleting a published list atomically clears matching `editing_id` references on drafts.
        delete_published_list_row(&conn, "list-b").unwrap();
        assert!(list_bundle_drafts_rows(&conn).unwrap()[0].editing_id.is_none());

        // Max-length 64-char published_id + "edit-<64-char>" draft ID (69 chars) must be accepted.
        let max_pub_id = "a".repeat(64);
        let edit_draft_id = format!("edit-{max_pub_id}");
        assert!(valid_published_id(&max_pub_id));
        assert!(valid_draft_id(&edit_draft_id));
        let d3 = BundleDraftRecord {
            id: edit_draft_id.clone(),
            title: "Max len".into(),
            item_count: 1,
            model_json: r#"{"v":1}"#.into(),
            editing_id: Some(max_pub_id),
            is_active: true,
            updated_at: "2026-12-12T10:10:00.000Z".into(),
        };
        save_bundle_draft_row(&conn, &d3).unwrap();
        assert_eq!(list_bundle_drafts_rows(&conn).unwrap()[0].id, edit_draft_id);

        delete_bundle_draft_row(&conn, &edit_draft_id).unwrap();
        delete_bundle_draft_row(&conn, "draft-2").unwrap();
        let remaining = list_bundle_drafts_rows(&conn).unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].id, "draft-1");
    }
}
