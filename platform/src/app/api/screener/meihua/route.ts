import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { withApiErrorMapping } from "@/lib/api-error";
import { dataService } from "@/lib/data-service";
import { divine, shiChenFromHour } from "@/lib/meihua/divine";
import { scoreIndustry } from "@/lib/meihua/industry-element";
import { TRIGRAM_ELEMENTS } from "@/lib/meihua/palaces";
import type { Element, Hexagram } from "@/lib/meihua/types";

export const runtime = "nodejs";

class BadRequest extends Error {}

/** Hexagram record returned in the response — same fields as `Hexagram` plus `element`. */
interface HexagramBlock extends Hexagram {
  element: Element;
}

/** Map a `Hexagram` to its block shape (with `element` derived from upper trigram). */
function toBlock(h: Hexagram): HexagramBlock {
  return { ...h, element: TRIGRAM_ELEMENTS[h.upperTrigram] };
}

/** Current Asia/Shanghai hour as integer 0-23. */
function shanghaiHour(): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai",
    hour: "numeric",
    hour12: false,
  }).formatToParts(new Date());
  const hourPart = parts.find((p) => p.type === "hour");
  const n = Number(hourPart?.value ?? "0");
  // `hour12: false` returns "24" for midnight in some ICU builds; normalise.
  return n === 24 ? 0 : n;
}

/** Sort stocks within an industry by last_close DESC (nulls last), then code ASC. */
function pickTopStocks(
  stocks: Array<{ code: string; name: string; market: string; last_close: number | null }>,
  limit: number,
): Array<{ code: string; name: string; market: string; last_close: number | null }> {
  return [...stocks]
    .sort((a, b) => {
      if (a.last_close === null && b.last_close === null) return a.code.localeCompare(b.code);
      if (a.last_close === null) return 1;
      if (b.last_close === null) return -1;
      if (b.last_close !== a.last_close) return b.last_close - a.last_close;
      return a.code.localeCompare(b.code);
    })
    .slice(0, limit);
}

export const POST = withApiErrorMapping(async (req: NextRequest) => {
  await requirePermission("screener:run");

  let text: string;
  try {
    const body = await req.json();
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      throw new BadRequest("invalid body");
    }
    const raw = (body as Record<string, unknown>).text;
    if (typeof raw !== "string" || raw.trim() === "") {
      throw new BadRequest("text must be a non-empty string");
    }
    text = raw;
  } catch (e) {
    const msg = e instanceof BadRequest ? e.message : "invalid JSON body";
    return NextResponse.json({ error: msg }, { status: 400 });
  }

  try {
    const shiChen = shiChenFromHour(shanghaiHour());
    const result = divine({ text, shiChenNum: shiChen.num });

    // Pull all active stocks via searchStocks — sort by code ASC, pageSize large.
    // ~5k rows; log a warning if total exceeds pageSize so we notice pagination drift.
    const PAGE_SIZE = 100000;
    const { total, items } = await dataService.searchStocks(
      { status: "在市" },
      { field: "code", dir: "ASC" },
      1,
      PAGE_SIZE,
    );
    if (total > PAGE_SIZE) {
      console.warn(
        `screener/meihua: active stock count ${total} exceeds pageSize ${PAGE_SIZE}; results truncated`,
      );
    }

    // Group by industry, dropping rows with no industry.
    const byIndustry = new Map<string, typeof items>();
    for (const row of items) {
      const ind = row.industry?.trim() ?? "";
      if (ind === "") continue;
      const bucket = byIndustry.get(ind);
      if (bucket) {
        bucket.push(row);
      } else {
        byIndustry.set(ind, [row]);
      }
    }

    // Score each industry, keep score >= 3 ("吉方行业").
    const candidates = [];
    for (const [industry, stocks] of byIndustry) {
      const { element, score } = scoreIndustry(industry, result.xiYongElement);
      if (score < 3) continue;
      candidates.push({
        industry,
        element,
        score,
        stockTotal: stocks.length,
        stocks: pickTopStocks(stocks, 5),
      });
    }

    // Sort industries by score DESC, then by total stock count DESC.
    candidates.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.stockTotal - a.stockTotal;
    });

    return NextResponse.json({
      hexagrams: {
        ben: toBlock(result.ben),
        hu: toBlock(result.hu),
        bian: toBlock(result.bian),
        cuo: toBlock(result.cuo),
        zong: toBlock(result.zong),
      },
      tiYong: {
        ti: {
          side: result.ti,
          trigram: result.ti === "上卦" ? result.upperTrigram : result.lowerTrigram,
          element: result.tiElement,
        },
        yong: {
          side: result.yong,
          trigram: result.yong === "上卦" ? result.upperTrigram : result.lowerTrigram,
          element: result.yongElement,
        },
        relation: result.relation,
        xiYong: result.xiYongElement,
      },
      candidates,
      meta: {
        charCount: result.meta.charCount,
        firstCharStroke: result.meta.firstCharStroke,
        currentShiChen: result.meta.currentShiChen,
        currentShiChenNum: shiChen.num,
        movingLine: result.movingLine,
      },
    });
  } catch (e) {
    console.error("screener/meihua failed:", e);
    return NextResponse.json({ error: "meihua query failed", code: "internal" }, { status: 500 });
  }
});