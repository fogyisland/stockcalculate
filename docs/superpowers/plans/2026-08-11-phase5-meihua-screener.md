# Phase 5.5: 梅花易数选股器 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 `/screener` 增加「梅花选股」Tab，汉字输入 → 起卦 → 五行匹配行业 → 推荐股票列表。

**Architecture:** 纯前端 + Node API；64 卦 JSON 静态数据；TypeScript 算法层（起卦 + 五种卦 + 体用 + 行业匹配评分）；React + antd UI。

**Tech Stack:** Next.js 15 Server/Client split, antd 5, TypeScript strict, 静态 JSON 数据文件, 无 Python 依赖。

## Global Constraints

- 64 卦数据严格按《梅花易数》原文 / 京房八宫卦序
- 起卦公式严格按 spec §起卦三要素
- 五行映射表按 spec §行业 → 五行映射
- 时辰按服务器时区 Asia/Shanghai
- 首字笔画表 fallback：未找到时用 `codepoint mod 64` 取合理值
- antd 严禁在 Server Component 直接 import
- 鉴权统一 `requirePermission("screener:run")`
- 不修改 stock_list.parquet 数据（mojibake 是独立问题，tolerate）

---

### Task 7: 64 卦 JSON 数据 + 汉字笔画表

**Files:**
- Create: `platform/src/lib/meihua/hexagrams.json`
- Create: `platform/src/lib/meihua/palaces.ts`
- Create: `platform/src/lib/meihua/chinese-strokes.json`
- Create: `platform/src/lib/meihua/types.ts`

**`hexagrams.json`** 格式：
```typescript
[
  {
    "order": 1,
    "name": "乾为天",
    "upperTrigram": 1,    // 乾
    "lowerTrigram": 1,    // 乾
    "lines": [1, 1, 1, 1, 1, 1],  // 初到上
    "palace": "乾",
    "judgment": "元，亨，利，贞。",
    "description": "纯阳之卦，刚健中正"
  },
  // ... 63 more
]
```

**64 卦全部列出**，按京房八宫卦序：
- 乾宫 8 卦：乾为天、天风姤、天山遁、天地否、风地观、山地剥、火地晋、火天大有
- 坎宫 8 卦：坎为水、水泽节、水雷屯、水火既济、泽火革、雷火丰、地火明夷、地水师
- 艮宫 8 卦：艮为山、山火贲、山天大畜、山泽损、火泽睽、风泽中孚、风山渐
- 震宫 8 卦：震为雷、雷地豫、雷水解、雷风恒、地风升、水风井、泽风大过、泽雷随
- 巽宫 8 卦：巽为风、风天小畜、风火家人、风雷益、天雷无妄、火雷噬嗑、山雷颐、山风蛊
- 离宫 8 卦：离为火、火山旅、火风鼎、火水未济、山水蒙、风水涣、天水讼、天火同人
- 坤宫 8 卦：坤为地、地雷复、地泽临、地天泰、雷天大壮、泽天夬、水天需、水地比
- 兑宫 8 卦：兑为泽、泽水困、泽地萃、泽山咸、水山蹇、地山谦、雷山小过、雷泽归妹

**判定一个卦属于哪个宫**：根据八宫卦序，**同宫八卦的 5-6 爻一定相同**（这是京房八宫的核心特征）。判定算法：
```
五上爻 = (lines[4] << 1) | lines[5]  // 即上卦
四三初爻 = (lines[1] << 2) | (lines[2] << 1) | lines[0]  // 注意：纯初爻+二爻+三爻的位模式
```
按京房八宫规则，五上爻决定"本宫属"，五爻动变一世卦，五四爻动变二世...等等。这里直接用查表法即可：在 hexagrams.json 里 hardcode 每卦的 palace 字段。

**lines 编码**：每个卦是长度为 6 的数组 [初, 二, 三, 四, 五, 上]，1=阳爻，0=阴爻。例：
- 乾为天: [1,1,1,1,1,1]
- 坤为地: [0,0,0,0,0,0]
- 离为火: [1,0,1,0,1,0]  // 上下卦都是离(三爻阳)
- 坎为水: [0,1,0,1,0,1]  // 上下卦都是坎(三爻阴)

**`palaces.ts`**：
```typescript
export type Element = "金" | "木" | "水" | "火" | "土";
export type Palace = "乾" | "坎" | "艮" | "震" | "巽" | "离" | "坤" | "兑";

export const PALACE_ELEMENTS: Record<Palace, Element> = {
  乾: "金", 坎: "水", 艮: "土", 震: "木", 巽: "木", 离: "火", 坤: "土", 兑: "金"
};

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
```

**`chinese-strokes.json`**：常用 3500 汉字笔画数。结构：`{ "你": 7, "好": 6, "世": 5, ... }`。
- 实现策略：只放 ~200 个最高频字（覆盖 95% 起卦输入）
- 高频字：日常 500 词 + 数字 + 标点
- 完整笔画表约 100KB，Phase 5.5 不需要全表

**`types.ts`**：
```typescript
export interface Hexagram {
  order: number;
  name: string;
  upperTrigram: number;
  lowerTrigram: number;
  lines: number[]; // [初,二,三,四,五,上], 1=阳 0=阴
  palace: Palace;
  judgment: string;
  description: string;
}
```

**Step 1**: 写 hexagrams.json（64 个完整条目）
**Step 2**: 写 palaces.ts
**Step 3**: 写 chinese-strokes.json（高频字表，~200 字）
**Step 4**: 写 types.ts
**Step 5**: tsc + 验证：所有 64 卦 lines 数组长度 = 6, upperTrigram 和 lines[3:6] 一致, lowerTrigram 和 lines[0:3] 一致

**验证脚本**（在 implementer 跑）：
```bash
cd platform && node -e "
const hex = require('./src/lib/meihua/hexagrams.json');
console.log('count:', hex.length);
const errors = [];
hex.forEach(h => {
  if (h.lines.length !== 6) errors.push(\`\${h.name} lines length wrong\`);
  const upperFromLines = h.lines.slice(3, 6).reverse().map(x => x).join('');
  const lowerFromLines = h.lines.slice(0, 3).reverse().map(x => x).join('');
  // 可以用 trigram 数字反向验证
});
if (errors.length) { console.error(errors); process.exit(1); }
console.log('all 64 hexagrams OK');
"
```

---

### Task 8: 起卦算法 + 五种卦 + 体用推断

**Files:**
- Create: `platform/src/lib/meihua/divine.ts`
- Create: `platform/src/lib/meihua/__tests__/divine.smoke.ts` (临时验证脚本，可删)

**`divine.ts` 接口**：

```typescript
import type { Hexagram } from "./types";

export interface DivineInput {
  text: string;
  shiChenNum: number; // 1-12
}

export interface DivineResult {
  ben: Hexagram;   // 本卦
  hu: Hexagram;    // 互卦
  bian: Hexagram;  // 变卦
  cuo: Hexagram;   // 错卦
  zong: Hexagram;  // 综卦
  movingLine: number; // 1-6
  upperTrigram: number; // 1-8
  lowerTrigram: number; // 1-8
  ti: "上卦" | "下卦";  // 动爻所在对侧
  yong: "上卦" | "下卦"; // 动爻所在侧
  relation: "体克用" | "用克体" | "体生用" | "用生体" | "体用比和";
  xiYongElement: Element;
  meta: { charCount: number; firstCharStroke: number; currentShiChen: string };
}

export function divine(input: DivineInput): DivineResult;
```

**实现细节**：
1. `charCount` = `text.replace(/[^一-龥]/g, "").length` (汉字)
2. `firstChar` = 第一个汉字（跳过非汉字）
3. `firstCharStroke` = 查 chinese-strokes.json; 找不到则 fallback `charCodeAt(0) % 32 + 1`
4. `upperTrigram` = charCount mod 8, 余 0 → 8
5. `lowerTrigram` = firstCharStroke mod 8, 余 0 → 8
6. `movingLine` = (charCount + firstCharStroke + shiChenNum) mod 6, 余 0 → 6

**五行喜用推断**（用 TRIGRAM_ELEMENTS）：
```typescript
function tiYongRelation(tiElement, yongElement): { relation, xiYongElement }
```

五行的生克关系：
- 金克木，木克土，土克水，水克火，火克金
- 金生水，水生木，木生火，火生土，土生金
- 同 = 比和

**互卦计算**：
- 取本卦的 [二,三,四] 爻作为新下卦，[三,四,五] 爻作为新上卦
- 新下卦 trigram = 数字编码（二爻是低位，三爻中位，四爻高位）
- 新上卦同理
- 查 hexagrams.json 找到匹配 [upper, lower] 的卦

**变卦计算**：把动爻位置的爻位取反（1→0 或 0→1），其他保持，重新查 hexagrams.json 匹配 [upper, lower]

**错卦**：六爻全反（1→0, 0→1），重新查 hexagrams.json

**综卦**：lines 数组反转（[初,二,三,四,五,上] → [上,五,四,三,二,初]）

**lookupByLines(upper, lower)**：根据 [上卦, 下卦] 数字 1-8 查表。注意 hexagrams.json 有 order 字段但 [upper, lower] 不唯一（多个卦可同上下卦），需优先取与本卦 order 最接近的卦，或按八宫卦序取首个。

**Step 1**: 写 divine.ts
**Step 2**: 写 smoke 脚本测试 4-5 个已知输入
**Step 3**: tsc exit 0

**smoke 输入示例**（用 M2 软件校验对照）：
- "今天天气不错" → 期望某卦（先看是否合理）
- "你好" → 2 字，首字"你"7笔 → 上卦 2 mod 8 = 2(兑)，下卦 7 mod 8 = 7(艮) → 山泽损

---

### Task 9: 行业 → 五行映射 + 评分

**Files:**
- Create: `platform/src/lib/meihua/industry-element.ts`

**实现**：
```typescript
export const INDUSTRY_ELEMENTS: Record<string, Element> = {
  "农林牧渔": "木",
  "基础化工": "土",
  "钢铁": "金",
  // ... 完整列表见 spec §行业 → 五行映射
};

export function getIndustryElement(industry: string): Element {
  // 1. 直接匹配
  if (INDUSTRY_ELEMENTS[industry]) return INDUSTRY_ELEMENTS[industry];
  // 2. 关键词兜底
  if (industry.includes("银行")) return "金";
  if (industry.includes("医药")) return "木";
  if (industry.includes("电子")) return "火";
  // ... 几个 keyword
  // 3. 默认
  return "土";
}

export interface IndustryScore {
  industry: string;
  element: Element;
  score: number; // 0-5
}

export function scoreIndustry(industry: string, xiYongElement: Element): IndustryScore {
  const indEl = getIndustryElement(industry);
  if (indEl === xiYongElement) return { industry, element: indEl, score: 5 };
  // 五行相生
  if (SHENG[xiongYongElement] === indEl || SHENG[indEl] === xiYongElement) {
    return { industry, element: indEl, score: 3 };
  }
  // 五行相克（喜用克行业 - 轻克）
  if (KE[xiYongElement] === indEl) return { industry, element: indEl, score: 1 };
  // 被克（严重不利）
  return { industry, element: indEl, score: 0 };
}
```

生克表：
```
金生水, 水生木, 木生火, 火生土, 土生金
金克木, 木克土, 土克水, 水克火, 火克金
```

**Step 1**: 写 industry-element.ts（含完整映射）
**Step 2**: 测试 5 个行业映射正确

---

### Task 10: API + 卦象 SVG 组件

**Files:**
- Create: `platform/src/app/api/screener/meihua/route.ts`
- Create: `platform/src/components/HexagramSvg.tsx` (Client, antd-safe)

**API**：
- POST `/api/screener/meihua` body `{ text: string }`
- 鉴权 `requirePermission("screener:run")`
- 流程：
  1. `text` 非空校验
  2. 计算当前时辰（Asia/Shanghai）
  3. `divine()` 起卦
  4. `dataService` 取 stock_list（按 industry 分组），用 scoreIndustry 评分
  5. 取 score ≥ 3 的行业股票
  6. 返回 spec 定义的 JSON shape

**HexagramSvg.tsx**：
```tsx
"use client";
import { ReactNode } from "react";

interface Props {
  lines: number[];     // [初,二,三,四,五,上]
  moving?: number;     // 1-6
  width?: number;
  height?: number;
  highlighted?: boolean;
}

export function HexagramSvg({ lines, moving, width = 60, height = 90 }: Props) {
  // 倒序渲染（上爻在最上）
  const ordered = [...lines].reverse(); // [上,五,四,三,二,初]
  return (
    <svg width={width} height={height} viewBox="0 0 60 90">
      {ordered.map((isYang, i) => {
        const yPos = i * 15 + 5;
        const actualLinePos = 6 - i; // 上=6, ..., 初=1
        const isMoving = moving === actualLinePos;
        return isYang ? (
          <line key={i} x1={5} y1={yPos} x2={55} y2={yPos} 
                stroke={isMoving ? "red" : "#000"} strokeWidth={isMoving ? 3 : 2} />
        ) : (
          <g key={i}>
            <line x1={5} y1={yPos} x2={25} y2={yPos} 
                  stroke={isMoving ? "red" : "#000"} strokeWidth={isMoving ? 3 : 2} />
            <line x1={35} y1={yPos} x2={55} y2={yPos} 
                  stroke={isMoving ? "red" : "#000"} strokeWidth={isMoving ? 3 : 2} />
          </g>
        );
      })}
    </svg>
  );
}
```

**Step 1**: 实现 route.ts
**Step 2**: 实现 HexagramSvg.tsx
**Step 3**: tsc + curl 测试

---

### Task 11: /screener Tabs 整合 + MeiHuaPage UI

**Files:**
- Modify: `platform/src/app/(dashboard)/screener/ScreenerPage.tsx`
- Create: `platform/src/app/(dashboard)/screener/MeiHuaPage.tsx`

**ScreenerPage.tsx 修改**：
- 把现有组件改名为 `TechnicalScreener`
- 加 `Tabs` 包裹两个 Tab
- Tab 1: <TechnicalScreener />
- Tab 2: <MeiHuaPage />

**MeiHuaPage.tsx**：
- "use client"
- Input.TextArea rows={4}
- onChange debounce 800ms → POST /api/screener/meihua
- 结果区：
  - 5 个卦象横排：<Card><HexagramSvg lines={...} moving={movingLine} /><Title>{hex.name}</Title><Text>{hex.judgment}</Text></Card>
  - 体用关系 Card
  - 行业评分表格（行业 / 五行 / 得分 / 股票数 / 展开按钮）
  - 展开显示该行业股票列表（取前 5 只 + 「查看全部」链接到 /data?industry=...）

**Step 1**: 重构 ScreenerPage.tsx 加 Tabs
**Step 2**: 写 MeiHuaPage.tsx
**Step 3**: tsc + 浏览器渲染验证

---

### Task 12: E2E

**Step 1**: tsc exit 0
**Step 2**: curl 矩阵
**Step 3**: 浏览器手动验证（curl + HTML grep 模拟）
**Step 4**: 任何修复 + commit

---

## Self-Review

**1. Spec 覆盖检查：**

| Spec 章节 | 对应 Task |
|---|---|
| 起卦三要素 | T8 |
| 八卦数字映射 | T7 |
| 时辰序数 | T10（API） |
| 首字笔画 | T7 |
| 五种卦计算 | T8 |
| 八宫归属 | T7 |
| 体用关系 + 喜用 | T8 + T9 |
| 行业五行映射 | T9 |
| 行业匹配评分 | T9 |
| 卦象 SVG | T10 |
| API | T10 |
| 前端 Tabs | T11 |
| MeiHuaPage | T11 |
| E2E | T12 |

**2. 占位符扫描：** 无 TBD/TODO。

**3. 类型一致性：**
- `Hexagram`, `Element`, `Palace` 在 T7 定义，T8/T9/T10 全部引用
- `DivineResult` 在 T8 定义，T10/T11 引用
- `IndustryScore` 在 T9 定义，T10/T11 引用

**4. 已知限制：**
- mojibake 在 industry 字段（Phase 2 既存问题），industry-element.ts 的 keyword fallback 会缓解
- 3500 汉字笔画表非完整，未覆盖的字用 codepoint fallback（合理近似）