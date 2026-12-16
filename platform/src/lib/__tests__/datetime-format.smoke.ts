/**
 * Smoke test for the shared date/time formatting helpers.
 * Run: npx tsx --test platform/src/lib/__tests__/datetime-format.smoke.ts
 */
import {
  EMPTY_DATE_TEXT,
  formatDate,
  formatDateTime,
  parseDate,
} from "../datetime-format";

let failures = 0;
function check(label: string, condition: boolean, detail?: string): void {
  if (condition) {
    console.log(`  PASS  ${label}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${label}${detail ? ` :: ${detail}` : ""}`);
  }
}

console.log("\n=== parseDate ===");
{
  check("null -> null", parseDate(null) === null);
  check("undefined -> null", parseDate(undefined) === null);
  check("empty string -> null", parseDate("") === null);
  check("garbage -> null", parseDate("not-a-date") === null);
  check("NaN number -> null", parseDate(Number.NaN) === null);
  check("invalid Date object -> null", parseDate(new Date("nope")) === null);
  check("ISO string parses", parseDate("2026-12-16T12:45:46.182Z")?.getUTCFullYear() === 2026);
  check("Date object passes through", parseDate(new Date(0))?.getTime() === 0);
}

console.log("\n=== formatDateTime ===");
{
  check("missing value renders dash", formatDateTime(null) === EMPTY_DATE_TEXT);
  check("undefined renders dash", formatDateTime(undefined) === EMPTY_DATE_TEXT);
  check("garbage renders dash", formatDateTime("queuedAt-undefined") === EMPTY_DATE_TEXT);
  const formatted = formatDateTime("2026-12-16T12:45:46.182Z");
  check("valid ISO renders a timestamp", /\d{4}\/\d{2}\/\d{2}/.test(formatted), formatted);
  check("no 'Invalid Date' leaks", !formatted.includes("Invalid"), formatted);
  check("missing value has no 'Invalid Date'", !formatDateTime(undefined).includes("Invalid"));
}

console.log("\n=== formatDate ===");
{
  check("missing value renders dash", formatDate(null) === EMPTY_DATE_TEXT);
  const formatted = formatDate("2026-12-16T12:45:46.182Z");
  check("valid ISO renders a date", /\d{4}\/\d{2}\/\d{2}/.test(formatted), formatted);
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nAll datetime format checks passed");
