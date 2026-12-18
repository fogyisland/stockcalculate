/**
 * 梅花易数起卦算法 (Plum Blossom Numerology - 字占起卦)
 *
 * Public API:
 *   - divine(input): given a text + 时辰序数, return the full 5-hexagram result
 *   - shiChenFromHour(hour): map a 24h hour to shiChen name + ordinal 1-12
 *   - charCount(text): count CJK Unified Ideographs (汉字)
 *   - firstCharStroke(text, strokes): stroke count of the first CJK char
 */

import hexagramsData from "./hexagrams.json";
import strokes from "./chinese-strokes.json";
import type { Hexagram, Element } from "./types";
import {
  TRIGRAM_ELEMENTS,
  PALACE_ELEMENTS,
  SHENG,
  KE,
} from "./palaces";

// 12 时辰 in 24h format (Asia/Shanghai). 边界小时归属前一时辰;
// 23:00-00:59 = 子, 01:00-02:59 = 丑, ...
export const SHI_CHEN: { name: string; num: number }[] = [
  { name: "子", num: 1 }, // 23:00-00:59
  { name: "丑", num: 2 }, // 01:00-02:59
  { name: "寅", num: 3 }, // 03:00-04:59
  { name: "卯", num: 4 }, // 05:00-06:59
  { name: "辰", num: 5 }, // 07:00-08:59
  { name: "巳", num: 6 }, // 09:00-10:59
  { name: "午", num: 7 }, // 11:00-12:59
  { name: "未", num: 8 }, // 13:00-14:59
  { name: "申", num: 9 }, // 15:00-16:59
  { name: "酉", num: 10 }, // 17:00-18:59
  { name: "戌", num: 11 }, // 19:00-20:59
  { name: "亥", num: 12 }, // 21:00-22:59
];

const HEXAGRAMS: Hexagram[] = hexagramsData as Hexagram[];
const STROKE_MAP: Record<string, number> = strokes as Record<string, number>;

// Build lookup tables from hexagrams.json
// upper-lower pairs are unique across all 64 hexagrams (verified empirically).
const HEXAGRAM_BY_UL = new Map<string, Hexagram>();
for (const h of HEXAGRAMS) {
  HEXAGRAM_BY_UL.set(`${h.upperTrigram},${h.lowerTrigram}`, h);
}

// Trigram number → 3 lines (from bottom 初 to top 上). Canonical mapping
// derived from the 8 纯卦 in hexagrams.json.
//
//   1=乾 [1,1,1]   2=兑 [0,1,1]   3=离 [1,0,1]   4=震 [1,0,0]
//   5=巽 [1,1,0]   6=坎 [0,1,0]   7=艮 [0,0,1]   8=坤 [0,0,0]
const TRIGRAM_LINES: Record<number, number[]> = {
  1: [1, 1, 1],
  2: [0, 1, 1],
  3: [1, 0, 1],
  4: [1, 0, 0],
  5: [1, 1, 0],
  6: [0, 1, 0],
  7: [0, 0, 1],
  8: [0, 0, 0],
};

// Reverse: 3 lines → trigram number. Each pattern maps to exactly one trigram.
const TRIGRAM_BY_LINES = new Map<string, number>();
for (const [numStr, lines] of Object.entries(TRIGRAM_LINES)) {
  TRIGRAM_BY_LINES.set(lines.join(","), Number(numStr));
}

export interface DivineInput {
  /** 占问文本 (建议包含可数的汉字段落). */
  text: string;
  /** 时辰序数 1-12 (子=1, 丑=2, ..., 亥=12). */
  shiChenNum: number;
}

export interface DivineResult {
  /** 本卦 */
  ben: Hexagram;
  /** 互卦 */
  hu: Hexagram;
  /** 变卦 */
  bian: Hexagram;
  /** 错卦 */
  cuo: Hexagram;
  /** 综卦 */
  zong: Hexagram;
  /** 动爻位 1-6 (初=1, 上=6) */
  movingLine: number;
  /** 上卦 1-8 */
  upperTrigram: number;
  /** 下卦 1-8 */
  lowerTrigram: number;
  /** 体卦 (动爻所在对侧卦) */
  ti: "上卦" | "下卦";
  /** 用卦 (动爻所在侧卦) */
  yong: "上卦" | "下卦";
  tiElement: Element;
  yongElement: Element;
  /** 体用生克关系 */
  relation: "体克用" | "用克体" | "体生用" | "用生体" | "体用比和";
  /** 喜用五行 */
  xiYongElement: Element;
  meta: {
    charCount: number;
    firstCharStroke: number;
    currentShiChen: string;
  };
}

// ─── helpers ──────────────────────────────────────────────────────────────

/** Count CJK Unified Ideographs (基本汉字) in text. */
export function charCount(text: string): number {
  const m = text.match(/[一-龥]/g);
  return m ? m.length : 0;
}

/**
 * Stroke count of the first CJK char in text.
 * Falls back to `charCodeAt(0) % 32 + 1` (range 1-32) if not found.
 */
export function firstCharStroke(
  text: string,
  strokesMap: Record<string, number> = STROKE_MAP,
): number {
  const m = text.match(/[一-龥]/);
  if (!m) return 0;
  const ch = m[0];
  const known = strokesMap[ch];
  if (typeof known === "number" && known > 0) return known;
  return ch.charCodeAt(0) % 32 + 1;
}

/** Map a 24-hour value (0-23) to a 时辰 record. */
export function shiChenFromHour(hour: number): { name: string; num: number } {
  // Normalise: 23→0 split (23:00-00:59 = 子)
  if (hour === 23 || hour === 0) return { name: "子", num: 1 };
  return SHI_CHEN[Math.floor((hour + 1) / 2)];
}

// ─── internal helpers ─────────────────────────────────────────────────────

function mod8(v: number): number {
  const r = v % 8;
  return r === 0 ? 8 : r;
}

function mod6(v: number): number {
  const r = v % 6;
  return r === 0 ? 6 : r;
}

function trigramFromLines3(lines3: number[]): number {
  const key = lines3.join(",");
  const t = TRIGRAM_BY_LINES.get(key);
  if (t === undefined) {
    throw new Error(`Unknown trigram pattern: ${key}`);
  }
  return t;
}

function linesToHexagram(lines: number[]): Hexagram {
  if (lines.length !== 6) throw new Error("lines must be 6");
  const lower = trigramFromLines3([lines[0], lines[1], lines[2]]);
  const upper = trigramFromLines3([lines[3], lines[4], lines[5]]);
  const h = HEXAGRAM_BY_UL.get(`${upper},${lower}`);
  if (!h) {
    throw new Error(`No hexagram found for [upper=${upper}, lower=${lower}]`);
  }
  return h;
}

function tiYongRelation(
  tiEl: Element,
  yongEl: Element,
): {
  relation: DivineResult["relation"];
  xiYongElement: Element;
} {
  if (tiEl === yongEl) {
    return { relation: "体用比和", xiYongElement: tiEl };
  }
  if (KE[tiEl] === yongEl) {
    return { relation: "体克用", xiYongElement: yongEl };
  }
  if (KE[yongEl] === tiEl) {
    return { relation: "用克体", xiYongElement: tiEl };
  }
  if (SHENG[tiEl] === yongEl) {
    return { relation: "体生用", xiYongElement: tiEl };
  }
  if (SHENG[yongEl] === tiEl) {
    return { relation: "用生体", xiYongElement: yongEl };
  }
  // Should not happen for 5-element cycle; default to 比和.
  return { relation: "体用比和", xiYongElement: tiEl };
}

// ─── main ─────────────────────────────────────────────────────────────────

export function divine(input: DivineInput): DivineResult {
  if (!Number.isInteger(input.shiChenNum) || input.shiChenNum < 1 || input.shiChenNum > 12) {
    throw new Error(`shiChenNum must be 1-12, got ${input.shiChenNum}`);
  }
  const shiChenName = SHI_CHEN.find((s) => s.num === input.shiChenNum)?.name ?? "?";

  const N = charCount(input.text);
  const M = firstCharStroke(input.text);

  const upperTrigram = mod8(N);
  const lowerTrigram = mod8(M);
  const movingLine = mod6(N + M + input.shiChenNum);

  // 本卦: lookup via upper/lower.
  const ben = HEXAGRAM_BY_UL.get(`${upperTrigram},${lowerTrigram}`);
  if (!ben) {
    throw new Error(`No hexagram found for ben [${upperTrigram},${lowerTrigram}]`);
  }

  // 五种卦 (operate on the 6-line array of 本卦).
  const lines = [...ben.lines];

  // 互卦: lines[1..3] = new lower, lines[2..4] = new upper.
  const hu = linesToHexagram([
    lines[1],
    lines[2],
    lines[3],
    lines[2],
    lines[3],
    lines[4],
  ]);

  // 变卦: flip the moving line position (1-indexed).
  const bianLines = [...lines];
  bianLines[movingLine - 1] = bianLines[movingLine - 1] === 1 ? 0 : 1;
  const bian = linesToHexagram(bianLines);

  // 错卦: flip all 6 lines.
  const cuo = linesToHexagram(lines.map((x) => (x === 1 ? 0 : 1)));

  // 综卦: reverse line order (上下颠倒).
  const zong = linesToHexagram([...lines].reverse());

  // 体用: 动爻所在卦 = 用卦; 对侧 = 体卦.
  // 动爻 1-3 在下卦, 4-6 在上卦.
  const yongSide: "上卦" | "下卦" = movingLine >= 4 ? "上卦" : "下卦";
  const tiSide: "上卦" | "下卦" = yongSide === "上卦" ? "下卦" : "上卦";

  const tiNum = tiSide === "上卦" ? upperTrigram : lowerTrigram;
  const yongNum = yongSide === "上卦" ? upperTrigram : lowerTrigram;

  const tiElement: Element = TRIGRAM_ELEMENTS[tiNum];
  const yongElement: Element = TRIGRAM_ELEMENTS[yongNum];
  // PALACE_ELEMENTS import kept to mirror spec; palace-element is identical
  // to trigram-element here (乾金/兑金/离火/震木/巽木/坎水/艮土/坤土).
  void PALACE_ELEMENTS;

  const { relation, xiYongElement } = tiYongRelation(tiElement, yongElement);

  return {
    ben,
    hu,
    bian,
    cuo,
    zong,
    movingLine,
    upperTrigram,
    lowerTrigram,
    ti: tiSide,
    yong: yongSide,
    tiElement,
    yongElement,
    relation,
    xiYongElement,
    meta: {
      charCount: N,
      firstCharStroke: M,
      currentShiChen: shiChenName,
    },
  };
}
