// Formatting for dates, places and counts. Pure functions (unit tested).
const DAY = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const DAY_MONTH = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const FULL = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const MONTH = new Intl.DateTimeFormat("en-GB", { month: "long", timeZone: "UTC" });

// Dates from the API are local calendar dates ("2026-07-14"). They are read
// as UTC and formatted as UTC, so the browser's time zone can never shift a
// photo to the previous or next day.
const asDate = (iso) => new Date(`${iso.slice(0, 10)}T00:00:00Z`);

export const formatDay = (iso) => DAY.format(asDate(iso)).replace(",", "");
export const formatDate = (iso) => FULL.format(asDate(iso));
export const monthName = (iso) => MONTH.format(asDate(iso));

/** "12–19 Jun 2026", "28 Jun – 3 Jul 2026", "30 Dec 2025 – 2 Jan 2026" */
export function formatDateRange(start, end) {
  if (!start && !end) return "";
  if (!start || !end || start === end) return formatDate(start || end);
  const a = asDate(start);
  const b = asDate(end);
  if (a.getUTCFullYear() !== b.getUTCFullYear()) return `${formatDate(start)} – ${formatDate(end)}`;
  if (a.getUTCMonth() !== b.getUTCMonth()) return `${DAY_MONTH.format(a)} – ${formatDate(end)}`;
  return `${a.getUTCDate()}–${formatDate(end)}`;
}

/** "18:30" from "2026-07-14T18:30:00" (local time where the photo was taken). */
export const formatTime = (iso) => (iso && iso.length >= 16 ? iso.slice(11, 16) : "");

export function formatCoords(lat, lon) {
  if (lat == null || lon == null) return "";
  const ns = lat >= 0 ? "N" : "S";
  const ew = lon >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(4)}°${ns} · ${Math.abs(lon).toFixed(4)}°${ew}`;
}

/** plural(1, "photo") -> "1 photo", plural(3, "city", "cities") -> "3 cities" */
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function formatBytes(bytes) {
  return bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}
