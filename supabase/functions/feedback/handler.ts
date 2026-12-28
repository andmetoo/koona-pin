// The Edge Function `feedback` without Deno (NP-088, Р-9): checks a message
// from the app (JSON) or from the form on koona.app/pin (a plain HTML form),
// stores the row within the hourly limit and notifies the owner.
// `index.ts` wires the real database and Telegram; tests pass fakes.

// The form lives at koona.app/pin; browsers send only the origin, without the path (Р-47).
export const ORIGIN = "https://koona.app";
export const SITE = `${ORIGIN}/pin`;
export const MAX_MESSAGE = 5000;
export const MAX_REPORT = 10000;
export const PER_HOUR = 5;
// Bytes. A site form body is percent-encoded: 5000 emoji are 60 000 bytes, CJK 45 000.
export const MAX_BODY = 128 * 1024;
/** The hidden field of the site form; a name no autofill fills, unlike «website». */
export const TRAP = "hp_7q";

export type Kind = "bug" | "idea" | "question";
export type InputKind = Kind | "delete_data";
export type AppId = "koona" | "pin" | "notes" | "books" | "lightcal" | "packtrail";
export type ReturnTo = "pin-feedback" | "contact" | "books-delete" | "notes-support";
export type FeedbackMeta = {
  app: AppId;
  rawKind: InputKind;
  rawMessage: string;
  returnTo: ReturnTo;
};
export type EmailMessage = {
  subject: string;
  text: string;
  replyTo?: string;
};
export type Row = {
  kind: Kind;
  message: string;
  email: string | null;
  app_version: string | null;
  os: string | null;
  language: string | null;
  report: string | null;
  source: "app" | "site";
};
export type Deps = {
  /** Salted hash of the sender's address. */
  hash: (address: string) => Promise<string>;
  /**
   * Stores the row if the sender has a place left in the hourly limit; false when
   * none is left. One transaction: a failed insert does not use up a place.
   */
  submit: (addressHash: string, perHour: number, row: Row) => Promise<boolean>;
  /** Best effort: a failed notification does not fail the request. */
  notify: (text: string) => Promise<void>;
  /** Optional best-effort email delivery (EmailFlare /v1/send) to support@koona.app. */
  sendEmail?: (email: EmailMessage) => Promise<void>;
};

type Failure = "invalid" | "rate_limited" | "server";
type Parsed = { row: Row; meta: FeedbackMeta; trap: boolean } | { invalid: string; tooLong?: true };

const inputKinds: InputKind[] = ["bug", "idea", "question", "delete_data"];
const appIds: AppId[] = ["koona", "pin", "notes", "books", "lightcal", "packtrail"];
const returnTargets: ReturnTo[] = ["pin-feedback", "contact", "books-delete", "notes-support"];
// A practical check, not RFC 5322: something@something.tld without spaces.
const emailShape = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function text(value: unknown, max: number): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  // Characters as the app and Postgres count them, not UTF-16 units: an emoji is one.
  return [...trimmed].length <= max ? trimmed : undefined;
}

function parseReturnTo(value: unknown): ReturnTo {
  return typeof value === "string" && returnTargets.includes(value as ReturnTo) ? (value as ReturnTo) : "pin-feedback";
}

/** The fields of either form, checked; the name of the first bad field otherwise. */
export function parse(fields: Record<string, unknown>, source: "app" | "site"): Parsed {
  const rawKind = fields.kind;
  if (typeof rawKind !== "string" || !inputKinds.includes(rawKind as InputKind)) return { invalid: "kind" };
  const rawApp = fields.app;
  let app: AppId = "pin";
  if (rawApp !== undefined && rawApp !== null && rawApp !== "") {
    if (typeof rawApp !== "string" || !appIds.includes(rawApp as AppId)) return { invalid: "app" };
    app = rawApp as AppId;
  }
  const prefix = rawKind === "delete_data" ? `[${app} · delete_data] ` : app !== "pin" ? `[${app}] ` : "";
  const maxUserMessage = MAX_MESSAGE - [...prefix].length;
  const rawMessage = text(fields.message, maxUserMessage);
  if (rawMessage === null) return { invalid: "message" };
  if (rawMessage === undefined) return { invalid: "message", ...(typeof fields.message === "string" ? { tooLong: true } : {}) };
  const email = text(fields.email, 254);
  if (email === undefined || (email !== null && !emailShape.test(email))) return { invalid: "email" };
  if (rawKind === "delete_data" && !email) return { invalid: "email" };
  const language = text(source === "site" ? fields.lang : fields.language, 10);
  if (language === undefined) return { invalid: "language" };
  // The site has no report, version or OS: only the app knows them.
  const report = source === "app" ? text(fields.report, MAX_REPORT) : null;
  if (report === undefined) return { invalid: "report" };
  const app_version = source === "app" ? text(fields.app_version, 40) : null;
  if (app_version === undefined) return { invalid: "app_version" };
  const os = source === "app" ? text(fields.os, 100) : null;
  if (os === undefined) return { invalid: "os" };
  const trap = source === "site" && typeof fields[TRAP] === "string" && fields[TRAP] !== "";
  const dbKind: Kind = rawKind === "delete_data" ? "question" : (rawKind as Kind);
  const returnTo = source === "site" ? parseReturnTo(fields.return_to) : "pin-feedback";
  return {
    row: { kind: dbKind, message: `${prefix}${rawMessage}`, email, app_version, os, language, report, source },
    meta: { app, rawKind: rawKind as InputKind, rawMessage, returnTo },
    trap,
  };
}

const kindName: Record<InputKind, string> = { bug: "Bug", idea: "Idea", question: "Question", delete_data: "Delete data" };
const appName: Record<AppId, string> = { koona: "Koona", pin: "Koona Pin", notes: "Ko Notes", books: "Koona Books", lightcal: "Lightcal", packtrail: "PackTrail" };

/**
 * What the owner reads in Telegram (Р-9): the type, the versions and the length —
 * not the text, the address or the report. Telegram keeps chats for ever; the text
 * stays only in the table, which forgets it after 12 months.
 */
export function notification(row: Row, meta?: Pick<FeedbackMeta, "app" | "rawKind" | "rawMessage">): string {
  const kindLabel = kindName[meta?.rawKind ?? row.kind];
  const appLabel = meta && meta.app !== "pin" ? appName[meta.app] : null;
  const charCount = [...(meta?.rawMessage ?? row.message)].length;
  const head = [appLabel, kindLabel, row.source, row.app_version, row.os, row.language].filter(Boolean).join(" · ");
  const extras = [`${charCount} characters`, row.email && "email for a reply", row.report && "report attached"].filter(Boolean).join(" · ");
  return `${head}\n${extras}`;
}

/** Plain-text support email delivered to support@koona.app via EmailFlare /v1/send. */
export function composeEmail(row: Row, meta: Pick<FeedbackMeta, "app" | "rawKind" | "rawMessage">): EmailMessage {
  const subject = `[${appName[meta.app]} · ${kindName[meta.rawKind]}]`;
  const lines = [
    `App: ${appName[meta.app]}`,
    `Kind: ${kindName[meta.rawKind]}`,
    `Source: ${row.source}`,
    row.language ? `Language: ${row.language}` : null,
    row.app_version ? `Version: ${row.app_version}` : null,
    row.os ? `OS: ${row.os}` : null,
    row.email ? `Reply-To: ${row.email}` : "Reply-To: (not provided)",
    "",
    meta.rawMessage,
    row.report ? `\n--- Diagnostic report ---\n${row.report}` : null,
  ].filter((line): line is string => line !== null);
  return {
    subject,
    text: lines.join("\n"),
    ...(row.email ? { replyTo: row.email } : {}),
  };
}

/**
 * The sender's address for the limit, and the header it came from (the name is
 * logged to check the deployment; the address never is). Only CF-Connecting-IP is
 * trusted: Cloudflare in front of Supabase sets it itself. X-Real-IP and every entry
 * of X-Forwarded-For can be written by the client or be a shared proxy hop, so
 * without CF-Connecting-IP all senders share one limit — loud in the log and caught
 * by the check in supabase/README.md, rather than a silent hole.
 */
export function senderAddress(headers: Headers): { address: string; from: string } {
  const address = headers.get("cf-connecting-ip")?.trim();
  return address ? { address, from: "cf-connecting-ip" } : { address: "unknown", from: "none" };
}
/** Languages of the site and their paths (NP-107, NP-090); the form sends its page's `lang`. */
const SITE_PATHS: Record<string, string> = {
  en: "", ru: "/ru", de: "/de", es: "/es", fr: "/fr", it: "/it", pl: "/pl", "pt-BR": "/pt-br", "sr-Latn": "/sr", tr: "/tr", uk: "/uk",
  "zh-CN": "/zh-cn", ja: "/ja", ko: "/ko",
};
const DIR_TO_LANG: Record<string, string> = Object.fromEntries(Object.entries(SITE_PATHS).map(([lang, dir]) => [dir, lang]));

/** Infer return target and language from Referer when the body is unreadable or exceeds MAX_BODY. */
function inferReturnToFromReferer(referer: string | null): { returnTo: ReturnTo; language: string | null } {
  if (!referer) return { returnTo: "pin-feedback", language: null };
  let url: URL;
  try {
    url = new URL(referer);
  } catch {
    return { returnTo: "pin-feedback", language: null };
  }
  if (url.origin !== ORIGIN) return { returnTo: "pin-feedback", language: null };
  const p = url.pathname;
  if (p === "/contact" || p.startsWith("/contact/")) return { returnTo: "contact", language: null };
  if (p === "/books/delete-data" || p.startsWith("/books/delete-data/")) return { returnTo: "books-delete", language: null };
  const notesMatch = p.match(/^\/notes(\/[a-z-]+)?\/support(?:\/|$)/);
  if (notesMatch) return { returnTo: "notes-support", language: DIR_TO_LANG[notesMatch[1] ?? ""] ?? null };
  const pinMatch = p.match(/^\/pin(\/[a-z-]+)?\/feedback(?:\/|$)/);
  if (pinMatch) return { returnTo: "pin-feedback", language: DIR_TO_LANG[pinMatch[1] ?? ""] ?? null };
  return { returnTo: "pin-feedback", language: null };
}

/** Where the site form goes next: a static page of the site in its language, else English. */
export function sitePage(
  language: string | null,
  outcome: "sent" | "limit" | "long" | "origin" | "error",
  returnTo: ReturnTo = "pin-feedback",
): string {
  // The field comes from the browser: only own keys, so «constructor» and the like stay English.
  const langPath = language && Object.hasOwn(SITE_PATHS, language) ? SITE_PATHS[language] : "";
  if (returnTo === "contact") return `${ORIGIN}/contact/${outcome}`;
  if (returnTo === "books-delete") return `${ORIGIN}/books/delete-data/${outcome}`;
  if (returnTo === "notes-support") return `${ORIGIN}/notes${langPath}/support/${outcome}`;
  return `${SITE}${langPath}/feedback/${outcome}`;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function reply(
  source: "app" | "site",
  language: string | null,
  failure?: Failure,
  field?: string,
  returnTo: ReturnTo = "pin-feedback",
  tooLong = false,
): Response {
  if (source === "site") {
    // An over-limit message and a hidden or foreign origin have pages that say why;
    // empty messages and other validation failures go to «error».
    const outcome = !failure
      ? "sent"
      : failure === "rate_limited"
        ? "limit"
        : field === "message" && tooLong
          ? "long"
          : field === "origin"
            ? "origin"
            : "error";
    return new Response(null, { status: 303, headers: { location: sitePage(language, outcome, returnTo) } });
  }
  if (!failure) return json(200, { ok: true });
  const status = failure === "invalid" ? 400 : failure === "rate_limited" ? 429 : 500;
  return json(status, field ? { error: failure, field } : { error: failure });
}

/**
 * The body, read as it arrives and given up on (`null`) as soon as it passes `limit` bytes: a
 * chunked upload names no length, and reading it all first would hold any size in memory.
 */
export async function readAtMost(request: Request, limit: number): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

export async function handle(request: Request, deps: Deps): Promise<Response> {
  if (request.method !== "POST") return json(405, { error: "method" });
  const type = request.headers.get("content-type") ?? "";
  const site = type.startsWith("application/x-www-form-urlencoded");
  if (!site && !type.startsWith("application/json")) return json(415, { error: "content_type" });
  const source = site ? "site" : "app";
  const fallback = site ? inferReturnToFromReferer(request.headers.get("referer")) : { returnTo: "pin-feedback" as ReturnTo, language: null };
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_BODY) return reply(source, fallback.language, "invalid", "body", fallback.returnTo);

  let fields: Record<string, unknown>;
  try {
    const bytes = await readAtMost(request, MAX_BODY);
    if (!bytes) return reply(source, fallback.language, "invalid", "body", fallback.returnTo);
    const body = new TextDecoder().decode(bytes);
    fields = site ? Object.fromEntries(new URLSearchParams(body)) : JSON.parse(body);
    if (typeof fields !== "object" || fields === null || Array.isArray(fields)) throw new Error("not an object");
  } catch {
    return reply(source, fallback.language, "invalid", "body", fallback.returnTo);
  }
  const language = typeof fields.lang === "string" ? fields.lang : null;
  const returnTo = source === "site" ? parseReturnTo(fields.return_to) : "pin-feedback";
  // A browser posting from anywhere but the site is not our form. The form page sets
  // its own referrer policy, so the site always names itself; `null` (a hidden
  // origin) is what any foreign page can produce, and is refused too.
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== ORIGIN) {
    return site ? reply(source, language, "invalid", "origin", returnTo) : json(403, { error: "origin" });
  }
  const parsed = parse(fields, source);
  if ("invalid" in parsed) return reply(source, language, "invalid", parsed.invalid, returnTo, parsed.tooLong);
  // A bot filled the hidden field: it is told «sent», nothing is kept.
  if (parsed.trap) return reply(source, parsed.row.language, undefined, undefined, parsed.meta.returnTo);

  try {
    const sender = senderAddress(request.headers);
    if (sender.from === "none") console.error(`feedback: ${source}, no CF-Connecting-IP — every sender shares one limit`);
    else console.log(`feedback: ${source}, address from ${sender.from}`);
    const address = await deps.hash(sender.address);
    if (!(await deps.submit(address, PER_HOUR, parsed.row)))
      return reply(source, parsed.row.language, "rate_limited", undefined, parsed.meta.returnTo);
  } catch (error) {
    console.error("feedback:", error instanceof Error ? error.message : error);
    return reply(source, parsed.row.language, "server", undefined, parsed.meta.returnTo);
  }
  try {
    await deps.notify(notification(parsed.row, parsed.meta));
  } catch (error) {
    console.error("feedback notification:", error instanceof Error ? error.message : error);
  }
  if (deps.sendEmail) {
    try {
      await deps.sendEmail(composeEmail(parsed.row, parsed.meta));
    } catch (error) {
      console.error("feedback email:", error instanceof Error ? error.message : error);
    }
  }
  return reply(source, parsed.row.language, undefined, undefined, parsed.meta.returnTo);
}
