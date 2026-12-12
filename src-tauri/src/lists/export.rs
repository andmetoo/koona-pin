//! Writing a list: the file a builder writes ([`super::bundle`] builds the
//! bundle into it), the list's `id`, and «Save .kpin…», which checks the text
//! as a reader would and writes it through the system Save dialog.

use super::format::{self, ID_LEN};
use crate::{
    commands::{ExportOutcome, LastExport},
    error::CommandError,
};
use icu_normalizer::DecomposingNormalizerBorrowed;
use icu_properties::props::GeneralCategory;
use icu_properties::CodePointMapData;
use serde::Serialize;
use tauri::{AppHandle, State};

/// Default file format version when no `.kpin 1.1` field is present.
pub const WRITER_VERSION: &str = "1.0";
/// Extended file format version when `.kpin 1.1` fields are used.
pub const WRITER_VERSION_1_1: &str = "1.1";

/// A followed feed as the builder writes it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FeedRow {
    pub uid: String,
    pub url: String,
    /// The name the person sees: their own, else the feed's.
    pub title: Option<String>,
    pub site: Option<String>,
}

impl From<&crate::feeds::Feed> for FeedRow {
    fn from(feed: &crate::feeds::Feed) -> Self {
        FeedRow {
            uid: feed.uid.clone(),
            url: feed.url.clone(),
            title: feed.title.clone().or_else(|| feed.feed_title.clone()),
            site: feed.site_url.clone(),
        }
    }
}

/// The file a builder writes; [`super::bundle`] writes it too.
#[derive(Serialize)]
pub(super) struct ListFile {
    pub(super) format: &'static str,
    pub(super) app: &'static str,
    pub(super) kind: &'static str,
    pub(super) version: &'static str,
    pub(super) generator: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) id: Option<String>,
    pub(super) title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) icon: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) author: Option<Author>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(super) authors: Vec<Author>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) license: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) language: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) updated: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) homepage: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) origin: Option<Origin>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) self_url: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(super) sections: Vec<Section>,
    pub(super) items: Vec<Item>,
}

#[derive(Serialize)]
pub(super) struct AuthorLink {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) label: Option<String>,
    pub(super) url: String,
}

#[derive(Serialize)]
pub(super) struct Author {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) bio: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(super) links: Vec<AuthorLink>,
}

#[derive(Serialize)]
pub(super) struct Origin {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) title: Option<String>,
    pub(super) url: String,
}

#[derive(Serialize)]
pub(super) struct Section {
    pub(super) name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) icon: Option<String>,
    pub(super) items: Vec<Item>,
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(super) enum Item {
    Link {
        url: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        description: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        note: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        site_name: Option<String>,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        tags: Vec<String>,
    },
    Feed {
        url: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        site: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        description: Option<String>,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        tags: Vec<String>,
    },
}

/// Whether `file` uses any `.kpin 1.1` envelope, author, section or item field.
pub(super) fn uses_v1_1(file: &ListFile) -> bool {
    let has_v1_1_author = |a: &Author| a.bio.is_some() || !a.links.is_empty();
    let has_v1_1_item = |i: &Item| match i {
        Item::Link { note, site_name, .. } => note.is_some() || site_name.is_some(),
        Item::Feed { description, tags, .. } => description.is_some() || !tags.is_empty(),
    };
    file.icon.is_some()
        || !file.authors.is_empty()
        || file.origin.is_some()
        || file.self_url.is_some()
        || file.author.as_ref().is_some_and(has_v1_1_author)
        || file.items.iter().any(has_v1_1_item)
        || file.sections.iter().any(|s| s.description.is_some() || s.icon.is_some() || s.items.iter().any(has_v1_1_item))
}

/// Stamps `1.1` when any `.kpin 1.1` field is populated, or `1.0` otherwise.
pub(super) fn version_for(file: &ListFile) -> &'static str {
    if uses_v1_1(file) { WRITER_VERSION_1_1 } else { WRITER_VERSION }
}

fn translit_cyrillic(c: char) -> Option<&'static str> {
    Some(match c {
        '\u{0430}' => "a",
        '\u{0431}' => "b",
        '\u{0432}' => "v",
        '\u{0433}' => "g",
        '\u{0434}' => "d",
        '\u{0435}' => "e",
        '\u{0451}' => "yo",
        '\u{0436}' => "zh",
        '\u{0437}' => "z",
        '\u{0438}' => "i",
        '\u{0439}' => "y",
        '\u{043A}' => "k",
        '\u{043B}' => "l",
        '\u{043C}' => "m",
        '\u{043D}' => "n",
        '\u{043E}' => "o",
        '\u{043F}' => "p",
        '\u{0440}' => "r",
        '\u{0441}' => "s",
        '\u{0442}' => "t",
        '\u{0443}' => "u",
        '\u{0444}' => "f",
        '\u{0445}' => "kh",
        '\u{0446}' => "ts",
        '\u{0447}' => "ch",
        '\u{0448}' => "sh",
        '\u{0449}' => "shch",
        '\u{044A}' | '\u{044C}' => "",
        '\u{044B}' => "y",
        '\u{044D}' => "e",
        '\u{044E}' => "yu",
        '\u{044F}' => "ya",
        '\u{0454}' => "ye",
        '\u{0456}' => "i",
        '\u{0457}' => "yi",
        '\u{0491}' => "g",
        '\u{045E}' => "u",
        '\u{0452}' => "dj",
        '\u{0458}' => "j",
        '\u{0459}' => "lj",
        '\u{045A}' => "nj",
        '\u{045B}' => "c",
        '\u{045F}' => "dz",
        _ => return None,
    })
}

fn is_combining_mark(c: char) -> bool {
    matches!(
        CodePointMapData::<GeneralCategory>::new().get(c),
        GeneralCategory::NonspacingMark | GeneralCategory::SpacingMark | GeneralCategory::EnclosingMark
    )
}

/// The list's `id`: lowercase ASCII letters and digits, with Cyrillic
/// transliteration and Latin diacritic folding, anything else a dash, at most 64 characters.
pub fn slug(raw: &str) -> Option<String> {
    let nfd = DecomposingNormalizerBorrowed::new_nfd();
    let mut slug = String::new();
    let push_sep = |out: &mut String| {
        if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
    };
    for c in raw.trim().chars().flat_map(char::to_lowercase) {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            slug.push(c);
        } else if let Some(t) = translit_cyrillic(c) {
            slug.push_str(t);
        } else if is_combining_mark(c) {
            continue;
        } else {
            let mut wrote = false;
            let mut saw_other = false;
            for d in nfd.normalize_iter([c].into_iter()) {
                if d.is_ascii_lowercase() || d.is_ascii_digit() {
                    slug.push(d);
                    wrote = true;
                } else if !is_combining_mark(d) {
                    saw_other = true;
                }
            }
            if !wrote && saw_other {
                push_sep(&mut slug);
            }
        }
    }
    let capped: String = slug.chars().take(ID_LEN).collect();
    let capped = capped.trim_end_matches('-');
    (!capped.is_empty()).then(|| capped.to_owned())
}

/// The name Save offers: the list's id, else `list`, with `.kpin`.
pub fn file_name(id: &str) -> String {
    format!("{}.kpin", slug(id).unwrap_or_else(|| "list".to_owned()))
}

/// Names Windows keeps for devices, whatever the extension.
const RESERVED: [&str; 4] = ["con", "prn", "aux", "nul"];

/// Whether Windows takes a file whose name before its first dot is `stem`
/// for a device, trailing spaces dropped as Windows drops them: `con`,
/// `prn`, `aux`, `nul`, or `com`/`lpt` with a digit or a superscript ¹ ² ³,
/// in any case.
fn is_device(stem: &str) -> bool {
    let lower = stem.trim_end_matches(' ').to_lowercase();
    if RESERVED.contains(&lower.as_str()) {
        return true;
    }
    let chars: Vec<char> = lower.chars().collect();
    match chars.as_slice() {
        ['c', 'o', 'm', n] | ['l', 'p', 't', n] => n.is_ascii_digit() || "¹²³".contains(*n),
        _ => false,
    }
}

/// The file name the app suggests (`listText.ts` makes it from the title),
/// made safe on every system: no `/ \ : * ? " < > |`, control or invisible
/// format characters (`format::without_invisible`, as a reader drops them from text, so a flag stays whole), no trailing dots or spaces, at most 64 characters, a device
/// name of Windows given `-list` before its first dot (`con.backup` →
/// `con-list.backup`), else `list`; always with `.kpin`, in any case.
pub fn safe_file_name(name: &str) -> String {
    let cut = name.len().checked_sub(5).filter(|&at| name.is_char_boundary(at) && name[at..].eq_ignore_ascii_case(".kpin"));
    let base = cut.map_or(name, |at| &name[..at]);
    let kept: String = format::without_invisible(base).chars().filter(|c| !c.is_control() && !r#"/\:*?"<>|"#.contains(*c)).collect();
    let capped = cut_name(kept.trim_start());
    let mut base = capped.trim_end_matches(['.', ' ']).to_owned();
    if base.is_empty() {
        base = "list".to_owned();
    }
    let stem = &base[..base.find('.').unwrap_or(base.len())];
    if is_device(stem) {
        let at = stem.trim_end_matches(' ').len();
        base.insert_str(at, "-list");
        // Still at most `ID_LEN`: what is cut is past the stem and its `-list`.
        base = cut_name(&base).trim_end_matches(['.', ' ']).to_owned();
    }
    format!("{base}.kpin")
}

/// At most `ID_LEN` characters of a name; a cut through a flag drops the
/// tags it leaves without their end, as a reader's cut does.
fn cut_name(name: &str) -> String {
    let cut: String = name.chars().take(ID_LEN).collect();
    if cut.len() < name.len() {
        format::without_invisible(&cut).into_owned()
    } else {
        cut
    }
}

/// «Save .kpin…»: the text the preview shows, checked as a reader would
/// read it, through the system Save dialog, written as an export is. The
/// `name` the app suggests names the file in any script; without it, `id`.
#[tauri::command]
pub async fn save_list(
    app: AppHandle,
    last: State<'_, LastExport>,
    text: String,
    id: String,
    name: Option<String>,
) -> Result<ExportOutcome, CommandError> {
    use tauri_plugin_dialog::DialogExt;
    let checked = text.clone();
    let list = tauri::async_runtime::spawn_blocking(move || format::parse(&checked)).await.map_err(CommandError::internal)??;
    let count = (list.links.len() + list.feeds.len()) as u32;
    let dialog = app.dialog().file().set_file_name(name.as_deref().map_or_else(|| file_name(&id), safe_file_name)).add_filter("Koona list", &["kpin"]);
    let dialog = crate::commands::over_main_window(&app, dialog);
    let picked = tauri::async_runtime::spawn_blocking(move || dialog.blocking_save_file())
        .await
        .map_err(CommandError::internal)?;
    let Some(picked) = picked else {
        return Ok(ExportOutcome::Cancelled);
    };
    let path = picked.into_path().map_err(CommandError::internal)?;
    let file_name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let folder = path.parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
    let target = path.clone();
    let written = tauri::async_runtime::spawn_blocking(move || crate::export::write_atomically(&target, text.as_bytes()))
        .await
        .map_err(CommandError::internal)?;
    Ok(match written {
        Ok(()) => {
            *last.0.lock().map_err(CommandError::internal)? = Some(path);
            ExportOutcome::Saved { file_name, count }
        }
        Err(error) => ExportOutcome::Failed { file_name, folder, problem: crate::export::problem_of(&error), detail: error.to_string() },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_id_is_a_slug_of_the_title_and_names_the_file() {
        assert_eq!(slug("Rust blogs, worth following!").as_deref(), Some("rust-blogs-worth-following"));
        assert_eq!(slug("\u{0411}\u{043B}\u{043E}\u{0433}\u{0438} \u{043E} Rust").as_deref(), Some("blogi-o-rust"));
        assert_eq!(slug("\u{0411}\u{043B}\u{043E}\u{0433}\u{0438}").as_deref(), Some("blogi"));
        assert_eq!(slug("\u{0401}\u{0436}\u{0438}\u{043A}").as_deref(), Some("yozhik"));
        assert_eq!(slug("Caf\u{00E9} & R\u{00E9}sum\u{00E9}").as_deref(), Some("cafe-resume"));
        assert_eq!(slug("\u{65E5}\u{672C}\u{8A9E}"), None);
        assert_eq!(slug(&"a".repeat(100)).map(|s| s.len()), Some(ID_LEN));
        assert_eq!(file_name("Rust blogs"), "rust-blogs.kpin");
        assert_eq!(file_name(""), "list.kpin");
    }

    #[test]
    fn the_suggested_file_name_is_kept_in_any_script_and_made_safe() {
        assert_eq!(safe_file_name("мои-ссылки.kpin"), "мои-ссылки.kpin");
        assert_eq!(safe_file_name("मेरी-सूची"), "मेरी-सूची.kpin");
        assert_eq!(safe_file_name("a/b\\c:d*e?f\"g<h>i|j\u{7}k\n.kpin"), "abcdefghijk.kpin");
        assert_eq!(safe_file_name(" notes. . "), "notes.kpin");
        // A flag the reader keeps stays whole; tags anywhere else go.
        let scotland = "\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}";
        assert_eq!(safe_file_name(&format!("Scotland {scotland}")), format!("Scotland {scotland}.kpin"));
        assert_eq!(safe_file_name("a\u{E0067}\u{E0062}b\u{200B}c"), "abc.kpin");
        // A cut through the flag leaves no tags without their end.
        let cut = safe_file_name(&format!("{}{scotland}", "x".repeat(ID_LEN - 3)));
        assert_eq!(cut, format!("{}\u{1F3F4}.kpin", "x".repeat(ID_LEN - 3)));
        assert_eq!(safe_file_name("..."), "list.kpin");
        assert_eq!(safe_file_name(""), "list.kpin");
        let long = safe_file_name(&"я".repeat(100));
        assert_eq!(long.trim_end_matches(".kpin").chars().count(), ID_LEN);
        // Cyrillic titles transliterate cleanly into ASCII `id` slugs.
        assert_eq!(slug("Мои ссылки").as_deref(), Some("moi-ssylki"));
    }

    #[test]
    fn a_device_name_of_windows_gets_a_suffix() {
        for name in ["con", "PRN", "Aux", "nul.kpin", "com1", "COM0", "lpt9"] {
            let safe = safe_file_name(name);
            assert!(safe.ends_with("-list.kpin"), "{name} → {safe}");
        }
        assert_eq!(safe_file_name("CON"), "CON-list.kpin");
        for name in ["console", "com", "com10", "lptx", "nulls", "com⁴", "lpt¹¹", "backup.con"] {
            assert_eq!(safe_file_name(name), format!("{name}.kpin"));
        }
    }

    #[test]
    fn a_device_name_before_the_first_dot_or_with_a_superscript_gets_a_suffix() {
        assert_eq!(safe_file_name("con.backup"), "con-list.backup.kpin");
        assert_eq!(safe_file_name("NUL.tar.gz"), "NUL-list.tar.gz.kpin");
        assert_eq!(safe_file_name("Aux .txt"), "Aux-list .txt.kpin");
        assert_eq!(safe_file_name("COM¹"), "COM¹-list.kpin");
        assert_eq!(safe_file_name("lpt³.old"), "lpt³-list.old.kpin");
        assert_eq!(safe_file_name("com²"), "com²-list.kpin");
        // The suffix does not push the name past the cap.
        let long = safe_file_name(&format!("con.{}", "x".repeat(100)));
        assert!(long.starts_with("con-list."), "{long}");
        assert_eq!(long.trim_end_matches(".kpin").chars().count(), ID_LEN);
        let dotted = safe_file_name(&format!("con.{}.y", "x".repeat(ID_LEN - 9)));
        assert_eq!(dotted, format!("con-list.{}.kpin", "x".repeat(ID_LEN - 9)));
    }

    #[test]
    fn the_kpin_suffix_is_dropped_in_any_case() {
        assert_eq!(safe_file_name("Notes.KPIN"), "Notes.kpin");
        assert_eq!(safe_file_name("notes.Kpin"), "notes.kpin");
        assert_eq!(safe_file_name("con.KPIN"), "con-list.kpin");
        assert_eq!(safe_file_name("я.kpin"), "я.kpin");
        assert_eq!(safe_file_name("kpin"), "kpin.kpin");
    }

    #[test]
    fn invisible_format_characters_leave_the_suggested_file_name() {
        // A right-to-left override would show `evil\u{202E}nipk.exe` as `evilexe.kpin`.
        assert_eq!(safe_file_name("evil\u{202E}nipk.exe"), "evilnipk.exe.kpin");
        assert_eq!(safe_file_name("\u{FEFF}notes\u{200B}"), "notes.kpin");
        assert_eq!(safe_file_name("a\u{200C}b\u{200D}c\u{200E}d\u{200F}e\u{061C}f"), "abcdef.kpin");
        assert_eq!(safe_file_name("a\u{202A}b\u{202B}c\u{202C}d\u{202D}e"), "abcde.kpin");
        assert_eq!(safe_file_name("a\u{2060}b\u{2061}c\u{2062}d\u{2063}e\u{2064}f"), "abcdef.kpin");
        assert_eq!(safe_file_name("a\u{2066}b\u{2067}c\u{2068}d\u{2069}e"), "abcde.kpin");
        // Nothing but them, or them past a trailing dot or a device name: as if they were not there.
        assert_eq!(safe_file_name("\u{200B}\u{2066}\u{FEFF}"), "list.kpin");
        assert_eq!(safe_file_name("notes.\u{200B}"), "notes.kpin");
        assert_eq!(safe_file_name("con\u{200B}"), "con-list.kpin");
        assert_eq!(safe_file_name("soft\u{00AD}hy\u{180E}phen"), "softhyphen.kpin");
        assert_eq!(safe_file_name("a\u{206A}b\u{206B}c\u{206C}d\u{206D}e\u{206E}f\u{206F}g"), "abcdefg.kpin");
        assert_eq!(safe_file_name("a\u{FFF9}b\u{FFFA}c\u{FFFB}d"), "abcd.kpin");
        assert_eq!(safe_file_name("tag\u{E0001}\u{E0020}\u{E0061}\u{E007F}ged"), "tagged.kpin");
        // The flag of England stays whole, as a reader keeps it; another flag of tag characters keeps only its black flag.
        let england = "\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}";
        assert_eq!(safe_file_name(&format!("{england} notes")), format!("{england} notes.kpin"));
        assert_eq!(safe_file_name("\u{1F3F4}\u{E0075}\u{E0073}\u{E0063}\u{E0061}\u{E007F} notes"), "\u{1F3F4} notes.kpin");
        // A joiner inside an emoji stays, as a reader keeps it; one between letters goes.
        assert_eq!(safe_file_name("👩\u{200D}💻 notes"), "👩\u{200D}💻 notes.kpin");
        assert_eq!(safe_file_name("no\u{200D}tes"), "notes.kpin");
    }
}
