/**
 * 八宫八卦 → 五行 mapping for the 梅花易数 screener.
 *
 * Spec rules (verbatim):
 *   - 乾/兑=金
 *   - 坎=水
 *   - 艮/坤=土
 *   - 震/巽=木
 *   - 离=火
 */

import type { Element, Palace } from "./types";

export const PALACE_ELEMENTS: Record<Palace, Element> = {
  乾: "金",
  坎: "水",
  艮: "土",
  震: "木",
  巽: "木",
  离: "火",
  坤: "土",
  兑: "金",
};

/**
 * Trigram → Element mapping by 先天八卦数 (《梅花易数》).
 *   1=乾(天) 2=兑(泽) 3=离(火) 4=震(雷)
 *   5=巽(风) 6=坎(水) 7=艮(山) 8=坤(地)
 */
export const TRIGRAM_ELEMENTS: Record<number, Element> = {
  1: "金", // 乾
  2: "金", // 兑
  3: "火", // 离
  4: "木", // 震
  5: "木", // 巽
  6: "水", // 坎
  7: "土", // 艮
  8: "土", // 坤
};

/** 五行相生：A 生 B。 */
export const SHENG: Record<Element, Element> = {
  金: "水",
  水: "木",
  木: "火",
  火: "土",
  土: "金",
};

/** 五行相克：A 克 B。 */
export const KE: Record<Element, Element> = {
  金: "木",
  木: "土",
  土: "水",
  水: "火",
  火: "金",
};
