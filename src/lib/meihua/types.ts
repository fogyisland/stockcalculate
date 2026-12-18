/**
 * 梅花易数 (Plum Blossom Numerology) - shared types.
 *
 * 64 hexagrams are stored in hexagrams.json with their trigrams, line bit-array,
 * palace (京房八宫), and classical text.
 */

export type Element = "金" | "木" | "水" | "火" | "土";

export type Palace = "乾" | "坎" | "艮" | "震" | "巽" | "离" | "坤" | "兑";

/**
 * Six lines indexed from bottom (初) to top (上).
 * value 1 = yang (阳), 0 = yin (阴).
 *
 *   lines[0] = 初爻 (bottom)
 *   lines[1] = 二爻
 *   lines[2] = 三爻
 *   lines[3] = 四爻
 *   lines[4] = 五爻
 *   lines[5] = 上爻 (top)
 */
export interface Hexagram {
  /** Order in the 京房八宫 sequence (1..64). */
  order: number;
  /** Chinese name, e.g. "乾为天". */
  name: string;
  /** Upper trigram number (1..8). See TRIGRAM_ELEMENTS. */
  upperTrigram: number;
  /** Lower trigram number (1..8). */
  lowerTrigram: number;
  /** Six lines from bottom (初) to top (上); 1=yang, 0=yin. */
  lines: number[];
  /** 京房八宫 palace. */
  palace: Palace;
  /** Classical judgment (卦辞) from the 《周易》. */
  judgment: string;
  /** Short modern interpretation (<=30 chars). */
  description: string;
}
