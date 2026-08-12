/**
 * Smoke test for industry-element.ts.
 *
 * Run: npx tsx platform/src/lib/meihua/__tests__/industry-element.smoke.ts
 *
 * Verifies:
 *   - 5 industry → element mappings
 *   - 4 scoreIndustry cases (xiYong=水 × 4 industries)
 *   - keyword fallback (银行 → 金)
 *   - default fallback → 土
 */

import { getIndustryElement, scoreIndustry, INDUSTRY_ELEMENTS } from "../industry-element";

function expect(label: string, cond: boolean, detail?: string): void {
  if (cond) {
    console.log(`  PASS  ${label}`);
  } else {
    console.log(`  FAIL  ${label}${detail ? ` :: ${detail}` : ""}`);
    process.exitCode = 1;
  }
}

console.log("\n=== Industry → Element mapping (5 cases) ===");
{
  expect("农林牧渔 → 木", getIndustryElement("农林牧渔") === "木");
  expect("银行 → 金", getIndustryElement("银行") === "金");
  expect("医药生物 → 木", getIndustryElement("医药生物") === "木");
  expect("计算机 → 火", getIndustryElement("计算机") === "火");
  expect("建筑装饰 → 土", getIndustryElement("建筑装饰") === "土");
}

console.log("\n=== scoreIndustry cases (xiYong=水) ===");
{
  // 1) 钢铁(金): SHENG[金]===水 → 行业生xiYong → score=3 (相生)
  const r1 = scoreIndustry("钢铁", "水");
  expect("钢铁 / 水 → 3 (金生水)", r1.score === 3 && r1.element === "金");

  // 2) 农林牧渔(木): SHENG[水]===木 → xiYong生行业 → score=3
  const r2 = scoreIndustry("农林牧渔", "水");
  expect("农林牧渔 / 水 → 3 (水生木)", r2.score === 3 && r2.element === "木");

  // 3) 电子(火): KE[水]===火 → xiYong克行业 → score=1
  const r3 = scoreIndustry("电子", "水");
  expect("电子 / 水 → 1 (水克火)", r3.score === 1 && r3.element === "火");

  // 4) 基础化工(土): KE[土]===水 → 行业克xiYong → score=0
  const r4 = scoreIndustry("基础化工", "水");
  expect("基础化工 / 水 → 0 (土克水)", r4.score === 0 && r4.element === "土");
}

console.log("\n=== Keyword fallback + default ===");
{
  // 银行 直接命中主表 — 但保险应该走兜底
  expect("保险 (fallback) → 金", getIndustryElement("保险") === "金");
  // 默认兜底
  expect("未知行业 → 土", getIndustryElement("外星科技") === "土");
  // 包含子串
  expect("生物医药 (substring) → 木", getIndustryElement("生物医药") === "木");
}

console.log("\n=== INDUSTRY_ELEMENTS size ===");
{
  expect("~27 industries", Object.keys(INDUSTRY_ELEMENTS).length >= 25,
    `got ${Object.keys(INDUSTRY_ELEMENTS).length}`);
}

console.log(`\n${process.exitCode ? "FAILED" : "ALL PASS"}`);