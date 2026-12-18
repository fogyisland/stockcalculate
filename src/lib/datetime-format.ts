/**
 * Shared date/time formatting helpers for the dashboard pages.
 *
 * Every helper degrades to a dash ("—") when the value is missing or cannot
 * be parsed, so a null field or a non-ISO string can never surface as
 * "Invalid Date" in the UI.
 */

export const EMPTY_DATE_TEXT = "—";

export function parseDate(
  value: string | number | Date | null | undefined,
): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === "number" && !Number.isFinite(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "2026/12/16 20:45:46" — or "—" when the value is missing/invalid. */
export function formatDateTime(
  value: string | number | Date | null | undefined,
  locale = "zh-CN",
): string {
  const date = parseDate(value);
  if (!date) return EMPTY_DATE_TEXT;
  return date.toLocaleString(locale, { hour12: false });
}

/** "2026/12/16" — or "—" when the value is missing/invalid. */
export function formatDate(
  value: string | number | Date | null | undefined,
  locale = "zh-CN",
): string {
  const date = parseDate(value);
  if (!date) return EMPTY_DATE_TEXT;
  return date.toLocaleDateString(locale);
}
