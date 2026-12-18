/**
 * 申万一级行业 → 五行 映射 + 行业匹配评分.
 *
 * Spec source: docs/superpowers/specs/2026-08-11-phase5-meihua-screener-design.md
 * §"行业 → 五行映射（申万一级行业）" and §"行业匹配评分".
 *
 * 生克表参考 ./palaces.ts:
 *   SHENG: 金→水, 水→木, 木→火, 火→土, 土→金
 *   KE:    金→木, 木→土, 土→水, 水→火, 火→金
 */

import type { Element } from "./types";
import { SHENG, KE } from "./palaces";

/**
 * 申万一级行业 → 五行 直接映射表 (~27 行业).
 * 数据源: stock_list.parquet 的 industry 字段.
 */
export const INDUSTRY_ELEMENTS: Record<string, Element> = {
  农林牧渔: "木",
  基础化工: "土",
  钢铁: "金",
  有色金属: "金",
  电子: "火",
  机械设备: "金",
  建筑装饰: "土",
  建筑材料: "土",
  医药生物: "木",
  房地产: "土",
  纺织服饰: "木",
  食品饮料: "水",
  家用电器: "火",
  商业贸易: "水",
  交通运输: "水",
  银行: "金",
  非银金融: "水",
  汽车: "金",
  公用事业: "水",
  传媒: "火",
  计算机: "火",
  通信: "火",
  煤炭: "火",
  石油石化: "火",
  电力设备: "火",
  美容护理: "木",
  环保: "木",
};

/**
 * 关键词兜底映射 — 用于 industry 字段出现 mojibake 或不在主表时.
 * 按"从最具体到最通用"顺序排列, 优先匹配更具体的关键词.
 */
const KEYWORD_FALLBACKS: ReadonlyArray<readonly [string, Element]> = [
  ["银行", "金"],
  ["保险", "金"],
  ["证券", "金"],
  ["钢铁", "金"],
  ["有色", "金"],
  ["金属", "金"],
  ["机械", "金"],
  ["汽车", "金"],
  ["医药", "木"],
  ["生物", "木"],
  ["农林", "木"],
  ["纺织", "木"],
  ["环保", "木"],
  ["美容", "木"],
  ["电子", "火"],
  ["电器", "火"],
  ["计算机", "火"],
  ["通信", "火"],
  ["传媒", "火"],
  ["煤炭", "火"],
  ["石油", "火"],
  ["电力", "火"],
  ["航空", "水"],
  ["航运", "水"],
  ["交通", "水"],
  ["物流", "水"],
  ["贸易", "水"],
  ["公用", "水"],
  ["食品", "水"],
  ["饮料", "水"],
  ["化工", "土"],
  ["建筑", "土"],
  ["地产", "土"],
  ["房地产", "土"],
  ["材料", "土"],
];

/**
 * 查询某行业对应的五行.
 * 1. 直接匹配 INDUSTRY_ELEMENTS.
 * 2. 关键词包含匹配 (mojibake 或变体兜底).
 * 3. 默认 "土".
 */
export function getIndustryElement(industry: string): Element {
  if (INDUSTRY_ELEMENTS[industry]) {
    return INDUSTRY_ELEMENTS[industry];
  }
  for (const [kw, el] of KEYWORD_FALLBACKS) {
    if (industry.includes(kw)) {
      return el;
    }
  }
  return "土";
}

/** 单行业打分结果. */
export interface IndustryScore {
  industry: string;
  element: Element;
  /** 0-5 整数分. */
  score: number;
}

/**
 * 根据喜用神五行给行业打分.
 *
 * 规则:
 *   - 同五行        → 5
 *   - 相生 (任一方向) → 3
 *   - 喜用克行业 (轻克) → 1
 *   - 行业克喜用 (被克) → 0
 */
export function scoreIndustry(industry: string, xiYongElement: Element): IndustryScore {
  const indEl = getIndustryElement(industry);

  // 1) 同五行
  if (indEl === xiYongElement) {
    return { industry, element: indEl, score: 5 };
  }

  // 2) 相生 (双向): xiYong 生 行业, 或 行业 生 xiYong
  if (SHENG[xiYongElement] === indEl || SHENG[indEl] === xiYongElement) {
    return { industry, element: indEl, score: 3 };
  }

  // 3) 喜用克行业 (轻克, 喜用旺)
  if (KE[xiYongElement] === indEl) {
    return { industry, element: indEl, score: 1 };
  }

  // 4) 行业克喜用 (被克, 不利)
  return { industry, element: indEl, score: 0 };
}