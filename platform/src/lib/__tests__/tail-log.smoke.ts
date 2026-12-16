import { promises as fs } from "fs";
import path from "path";
import os from "os";
import { readIndexedLogPage } from "../tail-log";

let failures = 0;
function check(label: string, condition: boolean): void {
  if (condition) console.log(`  PASS  ${label}`);
  else {
    failures += 1;
    console.log(`  FAIL  ${label}`);
  }
}

async function main(): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "stock-tail-log-"));
  const file = path.join(dir, "download.log");
  try {
    await fs.writeFile(file, "first\r\nsecond\r\n第三行\nlast", "utf-8");
    let page = await readIndexedLogPage(file, 0, 100);
    check(
      "initial scan preserves CRLF, UTF-8 and incomplete final line",
      JSON.stringify(page.lines) === JSON.stringify(["first", "second", "第三行", "last"]) &&
        page.total === 4,
    );
    page = await readIndexedLogPage(file, 1, 2);
    check("random page uses byte offsets", JSON.stringify(page.lines) === JSON.stringify(["second", "第三行"]));
    await fs.appendFile(file, "\nfifth\n\nsixth\n", "utf-8");
    page = await readIndexedLogPage(file, 3, 10);
    check(
      "append continues partial line and skips empty lines",
      JSON.stringify(page.lines) === JSON.stringify(["last", "fifth", "sixth"]) && page.total === 6,
    );
    page = await readIndexedLogPage(file, 99, 10);
    check("offset past end yields empty page with total", page.lines.length === 0 && page.total === 6);
    await fs.writeFile(file, "replacement\n", "utf-8");
    page = await readIndexedLogPage(file, 0, 10);
    check(
      "truncate resets stale index",
      JSON.stringify(page.lines) === JSON.stringify(["replacement"]) && page.total === 1,
    );
    await fs.appendFile(file, "final", "utf-8");
    const [a, b] = await Promise.all([
      readIndexedLogPage(file, 0, 1),
      readIndexedLogPage(file, 1, 1),
    ]);
    check("different concurrent pages remain distinct", a.lines[0] === "replacement" && b.lines[0] === "final");
    // Rewrite the file with different content that is longer than the indexed
    // size. Fingerprint validation must detect it and rescan instead of treating
    // the new bytes as an append.
    await fs.writeFile(file, "brand-new-line\nanother-brand-new-line\n", "utf-8");
    page = await readIndexedLogPage(file, 0, 10);
    check(
      "rewritten longer file is rescanned",
      JSON.stringify(page.lines) ===
        JSON.stringify(["brand-new-line", "another-brand-new-line"]) && page.total === 2,
    );
    await fs.rm(file, { force: true });
    page = await readIndexedLogPage(file, 0, 10);
    check("missing file yields empty page", page.lines.length === 0 && page.total === 0);
    await fs.writeFile(file, "x\n", "utf-8");
    page = await readIndexedLogPage(file, 0, 10);
    check("recreated file is indexed", JSON.stringify(page.lines) === JSON.stringify(["x"]));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
  if (failures > 0) process.exit(1);
  console.log("tail-log smoke checks passed.");
}

main().catch((err) => {
  console.error("tail-log smoke failed:", err);
  process.exit(1);
});
