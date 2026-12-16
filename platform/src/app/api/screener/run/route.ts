import { NextRequest, NextResponse } from "next/server";
import { dataService, type ScreenFilter, type SortSpec } from "@/lib/data-service";
import { requirePermission } from "@/lib/auth";
import { ApiError } from "@/lib/api-error";

export const runtime = "nodejs";

/**
 * Sort fields the screener accepts. Mirrors `SORT_FIELD_MAP` in data-service —
 * validated here too so a bad field is a 400 (client error) rather than a 500
 * bubbling out of the SQL builder.
 */
const SORT_FIELDS: SortSpec["field"][] = [
  "code",
  "last_close",
  "last_pe",
  "last_pb",
  "last_turn",
  "avg_volume",
  "change_pct_20d"
];

const MARKETS = ["SH", "SZ", "BJ"] as const;

class BadRequest extends Error {}

/**
 * Coerce a JSON range into `[number?, number?]`. JSON has no `undefined`, so
 * clients send `null` (or omit an entry) for an unbounded side; both map to
 * `undefined`, which the SQL builder skips.
 */
function parseRange(
  value: unknown,
  name: string
): [number?, number?] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length !== 2) {
    throw new BadRequest(`invalid ${name}: expected [min, max]`);
  }
  const bound = (v: unknown): number | undefined => {
    if (v === undefined || v === null) return undefined;
    if (typeof v !== "number" || !Number.isFinite(v)) {
      throw new BadRequest(`invalid ${name}: bounds must be numbers`);
    }
    return v;
  };
  const lo = bound(value[0]);
  const hi = bound(value[1]);
  if (lo === undefined && hi === undefined) return undefined;
  return [lo, hi];
}

function parseFilter(raw: unknown): ScreenFilter {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new BadRequest("invalid filter");
  }
  const f = raw as Record<string, unknown>;
  const out: ScreenFilter = {};

  if (f.market !== undefined && f.market !== null) {
    if (!MARKETS.includes(f.market as (typeof MARKETS)[number])) {
      throw new BadRequest("invalid market");
    }
    out.market = f.market as ScreenFilter["market"];
  }
  if (f.industries !== undefined && f.industries !== null) {
    if (!Array.isArray(f.industries) || f.industries.some(i => typeof i !== "string")) {
      throw new BadRequest("invalid industries");
    }
    // Bound the IN-list so a crafted request can't inflate the SQL with tens of
    // thousands of placeholders (CPU/memory amplification on the shared conn).
    if (f.industries.length > 200) {
      throw new BadRequest("invalid industries: too many (max 200)");
    }
    if (f.industries.length > 0) out.industries = f.industries as string[];
  }
  if (f.status !== undefined && f.status !== null) {
    if (typeof f.status !== "string") throw new BadRequest("invalid status");
    if (f.status !== "") out.status = f.status;
  }
  if (f.nameSearch !== undefined && f.nameSearch !== null) {
    if (typeof f.nameSearch !== "string") throw new BadRequest("invalid nameSearch");
    if (f.nameSearch.trim() !== "") out.nameSearch = f.nameSearch;
  }
  if (f.isSt !== undefined && f.isSt !== null) {
    if (f.isSt !== 0 && f.isSt !== 1) throw new BadRequest("invalid isSt");
    out.isSt = f.isSt;
  }
  if (f.excludeLimit !== undefined && f.excludeLimit !== null) {
    if (typeof f.excludeLimit !== "boolean") throw new BadRequest("invalid excludeLimit");
    out.excludeLimit = f.excludeLimit;
  }

  const lastClose = parseRange(f.lastClose, "lastClose");
  if (lastClose) out.lastClose = lastClose;
  const lastPe = parseRange(f.lastPe, "lastPe");
  if (lastPe) out.lastPe = lastPe;
  const lastPb = parseRange(f.lastPb, "lastPb");
  if (lastPb) out.lastPb = lastPb;
  const lastTurn = parseRange(f.lastTurn, "lastTurn");
  if (lastTurn) out.lastTurn = lastTurn;
  const avgVolumeN = parseRange(f.avgVolumeN, "avgVolumeN");
  if (avgVolumeN) out.avgVolumeN = avgVolumeN;
  const changePctN = parseRange(f.changePctN, "changePctN");
  if (changePctN) out.changePctN = changePctN;

  return out;
}

function parseSort(raw: unknown): SortSpec {
  if (raw === undefined || raw === null) return { field: "code", dir: "ASC" };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new BadRequest("invalid sort");
  }
  const s = raw as Record<string, unknown>;
  if (!SORT_FIELDS.includes(s.field as SortSpec["field"])) {
    throw new BadRequest("invalid sort field");
  }
  if (s.dir !== "ASC" && s.dir !== "DESC") {
    throw new BadRequest("invalid sort dir");
  }
  return { field: s.field as SortSpec["field"], dir: s.dir };
}

function parseInt1(value: unknown, fallback: number, min: number, max: number, name: string): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new BadRequest(`invalid ${name}`);
  }
  return value;
}

export async function POST(req: NextRequest) {
  try {
    await requirePermission("screener:run");
  } catch (e) {
    // Map auth failures to their real status; otherwise an expired/forged
    // session or a missing permission surfaces as an unhandled 500.
    if (e instanceof ApiError) {
      return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    }
    throw e;
  }

  let filter: ScreenFilter;
  let sort: SortSpec;
  let page: number;
  let pageSize: number;
  try {
    const body = await req.json();
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      throw new BadRequest("invalid body");
    }
    filter = parseFilter(body.filter);
    sort = parseSort(body.sort);
    // Cap page well below MAX_SAFE_INTEGER: offset = (page-1)*pageSize must stay
    // an exact integer, otherwise the DOUBLE->BIGINT bind overflows to a negative
    // value and DuckDB rejects it ("LIMIT/OFFSET cannot be negative") as a 500.
    page = parseInt1(body.page, 1, 1, 100000, "page");
    pageSize = parseInt1(body.pageSize, 20, 1, 100, "pageSize");
  } catch (e) {
    const msg = e instanceof BadRequest ? e.message : "invalid JSON body";
    return NextResponse.json({ error: msg }, { status: 400 });
  }

  try {
    const { total, items } = await dataService.searchStocks(filter, sort, page, pageSize);
    return NextResponse.json({ total, items });
  } catch (e) {
    // Surface only the message — the stack can contain absolute data paths.
    const msg = e instanceof Error ? e.message : "screener query failed";
    console.error("screener/run failed:", e);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
