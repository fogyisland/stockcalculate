import path from "path";

/**
 * 应用根目录（== 仓库根目录）。
 *
 * 扁平化结构后 `package.json` / `src/` / `prisma/` / `scripts/` / `data/`
 * 同处一层，服务进程的工作目录即应用根。
 *
 * 优先使用 `server.ts` 注入的绝对路径（基于入口文件位置推导，与启动目录无关）；
 * 构建期（`next build`）没有该变量时回退到进程工作目录 —— 两种情况下都指向
 * 应用根，因此 `data/`、`scripts/`、`prisma/` 的相对定位始终成立。
 */
export const APP_ROOT = process.env.APP_ROOT?.trim() || process.cwd();

/** 数据资产目录（`data/`）：日线、复权因子、模型产物、回测结果、运行时设置。 */
export const DATA_DIR = path.join(APP_ROOT, "data");

/** Python 脚本目录（`scripts/`）：因子流水线、报告生成、行情守护进程。 */
export const SCRIPTS_DIR = path.join(APP_ROOT, "scripts");

/** Prisma 目录（`prisma/`）：schema、migrations、seed 快照。 */
export const PRISMA_DIR = path.join(APP_ROOT, "prisma");
