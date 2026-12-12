const MAX_ITEMS = 5000;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_PACK_UNCOMPRESSED = 256 * 1024;
const MAX_VIEWER_URL = 3800;
const TITLE_LEN = 120;
const ITEM_TITLE_LEN = 500;
const ID_LEN = 64;

const CYRILLIC_TRANSLIT = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "yo", ж: "zh", з: "z",
  и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r",
  с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch",
  ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
  є: "ye", і: "i", ї: "yi", ґ: "g", ў: "u", ђ: "dj", ј: "j", љ: "lj", њ: "nj", ћ: "c", џ: "dz",
};

const oneLine = (text, max) => (text ?? "").replace(/\s+/g, " ").trim().slice(0, max).trimEnd();

function slugify(title) {
  let slug = "";
  const pushSep = () => {
    if (slug && !slug.endsWith("-")) slug += "-";
  };
  for (const c of (title ?? "").trim().toLowerCase()) {
    if (/[a-z0-9]/.test(c)) {
      slug += c;
    } else if (c in CYRILLIC_TRANSLIT) {
      slug += CYRILLIC_TRANSLIT[c];
    } else if (/^\p{M}$/u.test(c)) {
      continue;
    } else {
      let wrote = false;
      let sawOther = false;
      for (const d of c.normalize("NFD")) {
        if (/[a-z0-9]/.test(d)) {
          slug += d;
          wrote = true;
        } else if (!/^\p{M}$/u.test(d)) {
          sawOther = true;
        }
      }
      if (!wrote && sawOther) pushSep();
    }
  }
  return slug.slice(0, ID_LEN).replace(/-+$/, "");
}

function todayDate(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Filters browser tabs to unique HTTP/HTTPS links, strips URL credentials, and normalizes titles.
 */
export function collectHttpTabs(tabs) {
  const seen = new Set();
  const items = [];
  for (const tab of tabs ?? []) {
    if (!tab?.url) continue;
    let parsed;
    try {
      parsed = new URL(tab.url);
    } catch {
      continue;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
    parsed.username = "";
    parsed.password = "";
    const href = parsed.href;
    if (href.length > 2048 || seen.has(href)) continue;
    seen.add(href);
    const title = oneLine(tab.title, ITEM_TITLE_LEN);
    items.push({ type: "link", url: href, ...(title ? { title } : {}) });
    if (items.length >= MAX_ITEMS) break;
  }
  return items;
}

/**
 * Packs open tabs into a `.kpin 1.1` JSON string and safe `.kpin` filename.
 */
export function buildTabsKpin(tabs, { title = "Open tabs", language = "en", version = "0.0.0", today = todayDate() } = {}) {
  const items = collectHttpTabs(tabs);
  const cleanTitle = oneLine(title, TITLE_LEN) || "Open tabs";
  const slug = slugify(cleanTitle) || "open-tabs";
  const filename = `${slug}.kpin`;
  if (!items.length) return { count: 0, json: "", filename, bytes: 0, tooBig: false };
  const payload = {
    format: "koona",
    app: "pin",
    kind: "list",
    version: "1.1",
    generator: `Koona Pin Extension ${version}`,
    id: slug,
    title: cleanTitle,
    license: "CC0-1.0",
    language: language || "en",
    updated: today,
    items,
  };
  const json = `${JSON.stringify(payload, null, 2)}\n`;
  const bytes = new TextEncoder().encode(json).length;
  return { count: items.length, json, filename, bytes, tooBig: bytes > MAX_BYTES };
}

function bytesToBase64Url(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Compresses `.kpin` JSON into an `https://addme.dev/pin/open#pack=1.<base64url>` viewer link when it fits.
 */
export async function packTabsViewerUrl(json, viewerBase = "https://addme.dev/pin/open") {
  if (!json || typeof CompressionStream !== "function") return null;
  let compact;
  try {
    compact = JSON.stringify(JSON.parse(json));
  } catch {
    return null;
  }
  const utf8 = new TextEncoder().encode(compact);
  if (utf8.length > MAX_PACK_UNCOMPRESSED) return null;
  const input = new Blob([utf8]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  const compressed = new Uint8Array(await new Response(input).arrayBuffer());
  const url = `${viewerBase}#pack=1.${bytesToBase64Url(compressed)}`;
  return url.length <= MAX_VIEWER_URL ? url : null;
}
