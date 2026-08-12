/**
 * Smoke test for divine.ts — runs 4 known cases.
 *
 * Run: npx tsx platform/src/lib/meihua/__tests__/divine.smoke.ts
 *
 * This file is a temporary verification script. Kept under __tests__/ so the
 * build does not pick it up; can be deleted after Task 8 verification.
 */

import { divine, charCount, firstCharStroke, shiChenFromHour } from "../divine";

function fmt(r: ReturnType<typeof divine>): string {
  return [
    `N=${r.meta.charCount} M=${r.meta.firstCharStroke} T=${r.meta.currentShiChen}`,
    `上${r.upperTrigram}下${r.lowerTrigram} 动${r.movingLine}爻`,
    `本=${r.ben.name} 互=${r.hu.name} 变=${r.bian.name}`,
    `错=${r.cuo.name} 综=${r.zong.name}`,
    `体=${r.ti}(${r.tiElement}) 用=${r.yong}(${r.yongElement})`,
    `关系=${r.relation} → 喜用=${r.xiYongElement}`,
  ].join(" | ");
}

function expect(label: string, cond: boolean, detail?: string): void {
  if (cond) {
    console.log(`  PASS  ${label}`);
  } else {
    console.log(`  FAIL  ${label}${detail ? ` :: ${detail}` : ""}`);
    process.exitCode = 1;
  }
}

console.log("\n=== Case 1: '你好' (N=2, M=7 stroke for 你, T=1 子) ===");
{
  // 你 stroke lookup: find in strokes map if present; if not present fallback
  const expectedM = firstCharStroke("你");
  console.log(`  你 stroke (lookup or fallback) = ${expectedM}`);
  const r = divine({ text: "你好", shiChenNum: 1 });
  console.log("  " + fmt(r));
  // N=2 → 上卦 = 2 mod 8 = 2 (兑); M (you) varies; T=1
  expect("upper=2 (兑)", r.upperTrigram === 2);
  // moving = (2 + M + 1) mod 6, 0→6
  const expectedMoving = (2 + expectedM + 1) % 6 || 6;
  expect(`moving=${expectedMoving}`, r.movingLine === expectedMoving, `got ${r.movingLine}`);
}

console.log("\n=== Case 2: '今天天气不错' (N=6, M=4 stroke for 今, T=7 午) ===");
{
  // 今 stroke = 4 (in map). N=6 → 上卦 6(坎). M=4 → 下卦 4(震).
  // Moving = (6+4+7) % 6 = 17 % 6 = 5 → 五爻动.
  const r = divine({ text: "今天天气不错", shiChenNum: 7 });
  console.log("  " + fmt(r));
  expect("upper=6 (坎)", r.upperTrigram === 6);
  expect("lower=4 (震)", r.lowerTrigram === 4);
  expect("moving=5", r.movingLine === 5);
  expect("ben = 水雷屯", r.ben.name === "水雷屯");
  // 屯: lower=震(4)=木, upper=坎(6)=水. 动爻=5 → 5 在上卦 → 用=上, 体=下.
  // 体=木, 用=水. 水生木 → 用生体 → 喜用 = 用 = 水.
  expect("yong=上卦 (动爻 5)", r.yong === "上卦");
  expect("ti=下卦", r.ti === "下卦");
  expect("ti=木, yong=水", r.tiElement === "木" && r.yongElement === "水");
  expect("relation=用生体", r.relation === "用生体");
  expect("xiYong=水", r.xiYongElement === "水");
}

console.log("\n=== Case 3: ASCII only 'hello' (N=0, M=0 fallback) ===");
{
  const r = divine({ text: "hello", shiChenNum: 1 });
  console.log("  " + fmt(r));
  expect("charCount=0", r.meta.charCount === 0);
  expect("doesn't throw", true);
  // upper=8 (坤), lower=8 (坤) → 坤为地
  expect("upper=8 (坤)", r.upperTrigram === 8);
  expect("lower=8 (坤)", r.lowerTrigram === 8);
  expect("ben=坤为地", r.ben.name === "坤为地");
}

console.log("\n=== Case 4: empty string ===");
{
  const r = divine({ text: "", shiChenNum: 12 });
  console.log("  " + fmt(r));
  expect("charCount=0", r.meta.charCount === 0);
  expect("ben exists", !!r.ben);
}

console.log("\n=== Case 5: helpers ===");
{
  expect("charCount strips ASCII", charCount("hello 你好 world") === 2);
  expect("firstCharStroke skips ASCII", firstCharStroke("hello你好") === firstCharStroke("你好"));
  const r1 = shiChenFromHour(0);
  const r2 = shiChenFromHour(23);
  const r3 = shiChenFromHour(11);
  const r4 = shiChenFromHour(7);
  expect("hour 0 → 子", r1.name === "子" && r1.num === 1);
  expect("hour 23 → 子", r2.name === "子" && r2.num === 1);
  expect("hour 11 → 午", r3.name === "午" && r3.num === 7);
  expect("hour 7 → 辰", r4.name === "辰" && r4.num === 5);
}

console.log(`\n${process.exitCode ? "FAILED" : "ALL PASS"}`);
