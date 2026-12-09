import type { TFunction } from "i18next";

const DAY = 24 * 60 * 60 * 1000;
const formatters = new Map<string, Intl.DateTimeFormat>();

function getFormatter(key: string, make: () => Intl.DateTimeFormat): Intl.DateTimeFormat {
  let cached = formatters.get(key);
  if (!cached) {
    if (formatters.size >= 32) formatters.clear();
    cached = make();
    formatters.set(key, cached);
  }
  return cached;
}

/**
 * When a bookmark was saved, as FL1's source line says it: "Saved today, 9:12", "Saved yesterday,
 * 18:40", else "Saved 12 Mar" (with the year when it is not this one). Nothing for a bad date.
 */
export function savedLine(at: string, t: TFunction, language: string, now = Date.now()): string {
  const time = Date.parse(at);
  if (Number.isNaN(time)) return "";
  const date = new Date(time);
  const today = new Date(now);
  const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const tz = today.getTimezoneOffset();
  const clock = getFormatter(`time:${language}:${tz}`, () => new Intl.DateTimeFormat(language, { hour: "numeric", minute: "2-digit" })).format(date);
  if (time >= midnight && time < midnight + DAY) return t("phone.detail.savedToday", { time: clock });
  if (time >= midnight - DAY && time < midnight) return t("phone.detail.savedYesterday", { time: clock });
  const sameYear = date.getFullYear() === today.getFullYear();
  const day = getFormatter(`day:${language}:${sameYear ? "y" : "n"}:${tz}`, () =>
    new Intl.DateTimeFormat(language, { day: "numeric", month: "short", year: sameYear ? undefined : "numeric" }),
  ).format(date);
  return t("phone.detail.savedOn", { date: day });
}
