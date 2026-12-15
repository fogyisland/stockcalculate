/**
 * Smoke test for platform network settings logic + TTL cache helper.
 * Run: npx tsx --test platform/src/lib/__tests__/network-settings.smoke.ts
 */
import {
  normalizeNetworkSettings,
  resolveEffectiveProxyUrl,
  validateNetworkSettingsInput,
} from "../network-settings-logic";
import { TtlCache } from "../ttl-cache";

let failures = 0;
function check(label: string, condition: boolean, detail?: string): void {
  if (condition) {
    console.log(`  PASS  ${label}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${label}${detail ? ` :: ${detail}` : ""}`);
  }
}

console.log("\n=== network settings normalization ===");
{
  const fallback = normalizeNetworkSettings(null);
  check("null -> defaults", fallback.proxyUrl === "");

  const bad = normalizeNetworkSettings({ proxyUrl: "not-a-url" });
  check("invalid proxy -> empty", bad.proxyUrl === "");

  const trimmed = normalizeNetworkSettings({ proxyUrl: "  http://127.0.0.1:10808  " });
  check("valid proxy trimmed", trimmed.proxyUrl === "http://127.0.0.1:10808");
}

console.log("\n=== network settings strict validation ===");
{
  const ok = validateNetworkSettingsInput({ proxyUrl: "" });
  check("empty proxy accepted", ok.ok && ok.value.proxyUrl === "");

  const okProxy = validateNetworkSettingsInput({ proxyUrl: "socks5://127.0.0.1:1080" });
  check("socks5 accepted", okProxy.ok && okProxy.value.proxyUrl === "socks5://127.0.0.1:1080");

  const missing = validateNetworkSettingsInput({});
  check("missing proxyUrl rejected", !missing.ok);

  const badType = validateNetworkSettingsInput({ proxyUrl: 123 });
  check("non-string rejected", !badType.ok);

  const badProxy = validateNetworkSettingsInput({ proxyUrl: "127.0.0.1:10808" });
  check("proxy without scheme rejected", !badProxy.ok);
}

console.log("\n=== effective proxy precedence ===");
{
  check(
    "daemon override wins",
    resolveEffectiveProxyUrl("http://127.0.0.1:7890", "http://127.0.0.1:10808") ===
      "http://127.0.0.1:7890",
  );
  check(
    "global used when daemon empty",
    resolveEffectiveProxyUrl("", "http://127.0.0.1:10808") === "http://127.0.0.1:10808",
  );
  check(
    "empty everywhere inherits env",
    resolveEffectiveProxyUrl(null, null) === "",
  );
}

async function testTtlCache(): Promise<void> {
  console.log("\n=== ttl cache ===");
  let loads = 0;
  const cache = new TtlCache<number>(4);
  const loader = async (): Promise<number> => {
    loads += 1;
    return loads;
  };
  const [a, b] = await Promise.all([
    cache.get("k", 60_000, loader),
    cache.get("k", 60_000, loader),
  ]);
  check("in-flight requests deduplicated", a === 1 && b === 1 && loads === 1);
  const c = await cache.get("k", 60_000, loader);
  check("cached value reused", c === 1 && loads === 1);
  cache.invalidate("k");
  const d = await cache.get("k", 60_000, loader);
  check("invalidate forces reload", d === 2 && loads === 2);
}

testTtlCache()
  .then(() => {
    if (failures > 0) {
      console.error(`\n${failures} check(s) failed`);
      process.exit(1);
    }
    console.log("\nAll network settings smoke checks passed.");
  })
  .catch((err: unknown) => {
    console.error("network settings smoke test crashed:", err);
    process.exit(1);
  });
