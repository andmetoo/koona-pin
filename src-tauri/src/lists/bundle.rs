//! Making a list of what the bundle holds: sections the interface keeps in
//! memory as ids, written as a `.kpin` that [`format::parse`] reads back.
//! The sections are a snapshot of what was added; a bookmark's title,
//! description and tags are read here, as the library has them now. As for
//! [`super::export`], the list never holds uids, dates of the person's own
//! activity, Inbox, Trash or reading state, and a note only when asked for.

use super::export::{self, Author, FeedRow, Item, ListFile, Section};
use super::format::{
    self, AUTHOR_LEN, BIO_LEN, DESCRIPTION_LEN, ITEM_TITLE_LEN, LICENSE_LEN, MAX_BYTES, MAX_ITEMS, MAX_SECTIONS, SECTION_LEN, SITE_NAME_LEN, TAGS_PER_ITEM, TITLE_LEN,
};
use crate::{commands::blocking, db::DbState, error::{CommandError, ErrorCode, ErrorDetail}};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::net::IpAddr;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, State};
use ts_rs::TS;
use url::Url;

pub const DEFAULT_PUBLISH_ENDPOINT: &str = "https://addme.dev/pin/api/lists";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum PublishVisibility {
    Unlisted,
    Community,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PublishedList {
    pub id: String,
    pub url: String,
    pub kpin_url: Option<String>,
    pub visibility: String,
    pub delete_token: String,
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
    Bookmark { id: i64, use_note: bool },
    Feed { uid: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS)]
#[ts(export)]
pub struct BundleSection {
    /// The name when the section was added: a collection's, if it is gone, or the tag's.
    pub name: String,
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
fn link(conn: &Connection, id: i64, use_note: bool) -> rusqlite::Result<Option<Item>> {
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
    let note = notes.as_deref().and_then(|n| format::paragraph(n, DESCRIPTION_LEN)).filter(|_| use_note);
    Ok(Some(Item::Link {
        url,
        title: title.as_deref().and_then(|t| format::line(t, ITEM_TITLE_LEN)),
        description: description.as_deref().and_then(|d| format::paragraph(d, DESCRIPTION_LEN)),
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
    for section in &model.sections {
        let name = match &section.origin {
            BundleOrigin::Links => None,
            BundleOrigin::Feeds => None,
            BundleOrigin::Collection { id } => {
                let current: Option<String> = collection_name.query_row([id], |r| r.get(0)).optional()?;
                Some(current.and_then(|n| format::line(&n, SECTION_LEN)).or_else(|| format::line(&section.name, SECTION_LEN)).unwrap_or_default())
            }
            BundleOrigin::Tag { name } => Some(format::line(name, SECTION_LEN).or_else(|| format::line(&section.name, SECTION_LEN)).unwrap_or_default()),
        };
        let mut written = Vec::new();
        for item in &section.items {
            match item {
                BundleItem::Bookmark { id, use_note } => {
                    let Some(Item::Link { url, title, description, note, site_name, tags }) = link(conn, *id, *use_note)? else {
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
            _ if section.origin == BundleOrigin::Feeds => feed_items.extend(written),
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
    let apart = |name: String| -> String {
        if feed_items.is_empty() || name.to_lowercase() != feeds_name.to_lowercase() {
            return name;
        }
        let word = format::line(&model.links_word, SECTION_LEN).unwrap_or_else(|| "links".to_owned());
        format::line(&format!("{name} · {word}"), SECTION_LEN).unwrap_or(name)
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
        sections.push(Section { name: feeds_name, description: None, icon: None, items: feed_items });
    }
    let section_count = sections.len();
    let title = format::line(&model.title, TITLE_LEN).unwrap_or_default();
    let author_name = format::line(&model.author_name, AUTHOR_LEN);
    let author_url = model.author_url.as_deref().and_then(|u| format::link_url(u).ok());
    let author_bio = model.author_bio.as_deref().and_then(|b| format::line(b, BIO_LEN));
    let author = (author_name.is_some() || author_url.is_some() || author_bio.is_some()).then(|| Author {
        name: author_name,
        url: author_url,
        bio: author_bio,
        links: Vec::new(),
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

async fn publish_prepared_to_endpoint(
    client: &reqwest::Client,
    endpoint: &Url,
    json_body: String,
    allow: fn(IpAddr) -> bool,
) -> Result<PublishedList, CommandError> {
    crate::metadata::check_address(endpoint, allow).await.map_err(|err| {
        let message = match err {
            crate::metadata::FetchError::Refused => "Publish endpoint address was refused",
            crate::metadata::FetchError::Timeout => "Publish endpoint timed out",
            crate::metadata::FetchError::Failed => "Publish endpoint could not be reached",
        };
        CommandError::new(ErrorCode::Network, message)
    })?;
    let response = client
        .post(endpoint.clone())
        .header(reqwest::header::ACCEPT, "application/json")
        .header(reqwest::header::CONTENT_TYPE, "application/json; charset=utf-8")
        .body(json_body)
        .send()
        .await
        .map_err(|e| CommandError::new(ErrorCode::Network, format!("Publish request failed: {e}")))?;
    let status = response.status();
    let bytes = read_bounded_response(response, PUBLISH_RESPONSE_MAX_BYTES).await?;
    if status.is_success() {
        return serde_json::from_slice::<PublishedList>(&bytes)
            .map_err(|e| CommandError::new(ErrorCode::Network, format!("Invalid publish response: {e}")));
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
        .unwrap_or_else(|| format!("Publish failed with HTTP {}", status.as_u16()));
    match status.as_u16() {
        413 => Err(CommandError::detailed(ErrorCode::InvalidRequest, ErrorDetail::PublishTooLarge, msg)),
        429 => Err(CommandError::detailed(ErrorCode::InvalidRequest, ErrorDetail::PublishRateLimited, msg)),
        400 | 422 => Err(CommandError::detailed(ErrorCode::InvalidRequest, ErrorDetail::PublishRejected, msg)),
        _ => Err(CommandError::new(ErrorCode::Network, msg)),
    }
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
    publish_prepared_to_endpoint(client, endpoint, body, allow).await
}

/// Publishes a bundle `.kpin` text to `addme.dev` and returns the short link + delete token.
#[tauri::command]
pub async fn publish_bundle_link(text: String, visibility: PublishVisibility) -> Result<PublishedList, CommandError> {
    let json_body = tauri::async_runtime::spawn_blocking(move || prepare_publish_body(&text, visibility))
        .await
        .map_err(CommandError::internal)??;
    let endpoint = Url::parse(DEFAULT_PUBLISH_ENDPOINT).map_err(CommandError::internal)?;
    if endpoint.scheme() != "https" {
        return Err(CommandError::new(ErrorCode::InvalidRequest, "Publish endpoint must use HTTPS"));
    }
    let limits = crate::metadata::Limits {
        allow: crate::net_guard::public_ip,
        connect_timeout: Duration::from_secs(6),
        timeout: Duration::from_secs(15),
        max_body: PUBLISH_RESPONSE_MAX_BYTES,
        max_redirects: 0,
    };
    let client = crate::metadata::guarded(&limits)
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(crate::metadata::FEED_USER_AGENT)
        .build()
        .map_err(CommandError::internal)?;
    publish_prepared_to_endpoint(&client, &endpoint, json_body, crate::net_guard::public_ip).await
}

fn valid_published_id(id: &str) -> bool {
    (2..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn valid_delete_token(token: &str) -> bool {
    (1..=256).contains(&token.len()) && token.bytes().all(|b| b.is_ascii_graphic())
}

/// Deletes a previously published shortlink via `DELETE <endpoint>/<id>` with `X-Delete-Token`.
pub async fn delete_from_endpoint(
    client: &reqwest::Client,
    endpoint: &Url,
    id: &str,
    delete_token: &str,
    allow: fn(IpAddr) -> bool,
) -> Result<(), CommandError> {
    if !valid_published_id(id) || !valid_delete_token(delete_token) {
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
    let response = client
        .delete(target)
        .header("X-Delete-Token", delete_token)
        .header(reqwest::header::ACCEPT, "application/json")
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
        429 => Err(CommandError::detailed(ErrorCode::InvalidRequest, ErrorDetail::PublishRateLimited, msg)),
        400 | 403 => Err(CommandError::new(ErrorCode::InvalidRequest, msg)),
        _ => Err(CommandError::new(ErrorCode::Network, msg)),
    }
}

/// Deletes a published `.kpin` shortlink on `addme.dev` using its secret `delete_token`.
#[tauri::command]
pub async fn delete_bundle_link(id: String, delete_token: String) -> Result<(), CommandError> {
    let endpoint = Url::parse(DEFAULT_PUBLISH_ENDPOINT).map_err(CommandError::internal)?;
    if endpoint.scheme() != "https" {
        return Err(CommandError::new(ErrorCode::InvalidRequest, "Publish endpoint must use HTTPS"));
    }
    let limits = crate::metadata::Limits {
        allow: crate::net_guard::public_ip,
        connect_timeout: Duration::from_secs(6),
        timeout: Duration::from_secs(15),
        max_body: PUBLISH_RESPONSE_MAX_BYTES,
        max_redirects: 0,
    };
    let client = crate::metadata::guarded(&limits)
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(crate::metadata::FEED_USER_AGENT)
        .build()
        .map_err(CommandError::internal)?;
    delete_from_endpoint(&client, &endpoint, &id, &delete_token, crate::net_guard::public_ip).await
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
        BundleItem::Bookmark { id, use_note: false }
    }

    fn model(sections: Vec<BundleSection>) -> BundleModel {
        BundleModel {
            title: "  Rust reading  ".into(),
            description: "Blogs and books.".into(),
            icon: None,
            author_name: " Koona ".into(),
            author_url: None,
            author_bio: None,
            homepage: None,
            license: None,
            feeds_section: "Feeds".into(),
            links_word: "links".into(),
            sections,
        }
    }

    fn section(name: &str, origin: BundleOrigin, items: Vec<BundleItem>) -> BundleSection {
        BundleSection { name: name.into(), description: None, icon: None, origin, items }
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
            let m = model(vec![section("Links", BundleOrigin::Links, vec![BundleItem::Bookmark { id: tokio, use_note }, BundleItem::Bookmark { id: nomicon, use_note: true }])]);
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
        assert_eq!(m.sections[0].items[0], BundleItem::Bookmark { id: 1, use_note: true });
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

    #[tokio::test]
    async fn publish_to_endpoint_sends_valid_kpin_and_maps_status_codes() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        async fn mock_server(status_line: &'static str, body: &'static str) -> (u16, tokio::task::JoinHandle<String>) {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let task = tokio::spawn(async move {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut buf = vec![0u8; 8192];
                let n = socket.read(&mut buf).await.unwrap();
                let req = String::from_utf8_lossy(&buf[..n]).to_string();
                let resp = format!(
                    "HTTP/1.1 {status_line}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                socket.write_all(resp.as_bytes()).await.unwrap();
                req
            });
            (port, task)
        }
        let client = reqwest::Client::new();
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
    }
}
