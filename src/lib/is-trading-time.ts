/**
 * A-share trading hours. Mon-Fri 9:30-11:30 / 13:00-15:00 Asia/Shanghai.
 * Holidays not recognized — non-trading days will simply yield prev_close
 * quotes from akshare, which the UI flags.
 */
const SHANGHAI_TZ = "Asia/Shanghai";

export function isTradingTime(now: Date = new Date()): boolean {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: SHANGHAI_TZ,
    hour12: false,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
  const parts = fmt.formatToParts(now);
  const weekday = parts.find((p) => p.type === "weekday")?.value;
  if (weekday !== "Mon" && weekday !== "Tue" && weekday !== "Wed" && weekday !== "Thu" && weekday !== "Fri") {
    return false;
  }
  const hour = Number(parts.find((p) => p.type === "hour")?.value);
  const minute = Number(parts.find((p) => p.type === "minute")?.value);
  const t = hour * 60 + minute;
  const morning = 9 * 60 + 30 <= t && t <= 11 * 60 + 30;
  const afternoon = 13 * 60 <= t && t <= 15 * 60;
  return morning || afternoon;
}

export function nowShanghaiMs(): number {
  // Use Asia/Shanghai offset (UTC+8) without relying on the runtime TZ
  const now = new Date();
  const utcMs = now.getTime() + now.getTimezoneOffset() * 60_000;
  return utcMs + 8 * 60 * 60 * 1000;
}
