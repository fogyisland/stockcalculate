/**
 * Smoke test for platform network settings logic + TTL cache helper.
 * Run: npx tsx --test src/lib/__tests__/network-settings.smoke.ts
 */
import {
  composeProxyUrl,
  maskProxyUrl,
  normalizeNetworkSettings,
  proxyRuntimeKey,
  resolveDaemonOverrideProxyUrl,
  resolveDaemonProxyRuntime,
  resolveEffectiveProxyUrl,
  resolveGlobalProxyUrl,
  resolveProxyForScope,
  validateNetworkSettingsInput,
} from "../network-settings-logic";
import {
  DEFAULT_PROXY_SCOPE,
  type NetworkSettings,
} from "../network-settings-types";
import { applyProxyEnv } from "../network-settings-store";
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
  check(
    "legacy file gets default auth + scope",
    trimmed.username === "" &&
      trimmed.password === "" &&
      trimmed.scope.collection &&
      trimmed.scope.report &&
      trimmed.scope.factors &&
      trimmed.scope.realtime,
  );

  const embedded = normalizeNetworkSettings({
    proxyUrl: "socks5://user%40x:p%3Ass@127.0.0.1:1080",
  });
  check(
    "embedded credentials split out",
    embedded.proxyUrl === "socks5://127.0.0.1:1080" &&
      embedded.username === "user@x" &&
      embedded.password === "p:ss",
  );

  const withScope = normalizeNetworkSettings({
    proxyUrl: "http://127.0.0.1:10808",
    scope: { collection: false, report: true, factors: false, realtime: false },
  });
  check(
    "scope preserved in normalization",
    !withScope.scope.collection &&
      withScope.scope.report &&
      !withScope.scope.factors &&
      !withScope.scope.realtime,
  );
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

  const withAuth = validateNetworkSettingsInput({
    proxyUrl: "http://127.0.0.1:10808",
    username: " user ",
    password: " secret ",
  });
  check(
    "optional username/password accepted",
    withAuth.ok &&
      withAuth.value.username === "user" &&
      withAuth.value.password === " secret ",
  );

  const passWithoutUser = validateNetworkSettingsInput({
    proxyUrl: "http://127.0.0.1:10808",
    username: "",
    password: "secret",
  });
  check("password without username rejected", !passWithoutUser.ok);

  const authWithoutProxy = validateNetworkSettingsInput({
    proxyUrl: "",
    username: "user",
    password: "secret",
  });
  check("credentials without proxy rejected", !authWithoutProxy.ok);

  const embedded = validateNetworkSettingsInput({
    proxyUrl: "http://user%40x:p%3Ass@127.0.0.1:10808",
  });
  check(
    "embedded credentials accepted and split",
    embedded.ok &&
      embedded.value.proxyUrl === "http://127.0.0.1:10808" &&
      embedded.value.username === "user@x" &&
      embedded.value.password === "p:ss",
  );

  const badScope = validateNetworkSettingsInput({
    proxyUrl: "http://127.0.0.1:10808",
    scope: { collection: "yes" },
  });
  check("non-boolean scope rejected", !badScope.ok);

  const scoped = validateNetworkSettingsInput({
    proxyUrl: "http://127.0.0.1:10808",
    scope: { collection: false, report: true, factors: false, realtime: true },
  });
  check(
    "scope toggles accepted",
    scoped.ok &&
      !scoped.value.scope.collection &&
      scoped.value.scope.report &&
      !scoped.value.scope.factors &&
      scoped.value.scope.realtime,
  );
}

console.log("\n=== proxy url composition / masking ===");
{
  const composed = composeProxyUrl("socks5://127.0.0.1:1080", "u@x", "p:ss");
  check(
    "credentials percent-encoded in composed url",
    composed === "socks5://u%40x:p%3Ass@127.0.0.1:1080",
    composed,
  );
  check(
    "username-only composition",
    composeProxyUrl("http://127.0.0.1:10808", "user", "") ===
      "http://user@127.0.0.1:10808",
  );
  check(
    "no credentials keeps url untouched",
    composeProxyUrl("http://127.0.0.1:10808", "", "") === "http://127.0.0.1:10808",
  );
  check(
    "maskProxyUrl hides password",
    maskProxyUrl(composed) === "socks5://u%40x:***@127.0.0.1:1080",
    maskProxyUrl(composed),
  );
  check(
    "maskProxyUrl keeps plain url",
    maskProxyUrl("http://127.0.0.1:10808") === "http://127.0.0.1:10808",
  );
}

console.log("\n=== proxy scope runtime ===");
{
  const allOn: NetworkSettings = {
    proxyUrl: "http://127.0.0.1:10808",
    username: "user",
    password: "pass",
    scope: { ...DEFAULT_PROXY_SCOPE },
  };
  check(
    "global url includes credentials",
    resolveGlobalProxyUrl(allOn) === "http://user:pass@127.0.0.1:10808",
  );
  const checked = resolveProxyForScope(allOn, "collection");
  check(
    "checked category uses global proxy",
    checked.enabled && checked.proxyUrl === "http://user:pass@127.0.0.1:10808",
  );
  const off = resolveProxyForScope(
    { ...allOn, scope: { ...allOn.scope, collection: false } },
    "collection",
  );
  check("unchecked category forced direct", !off.enabled && off.proxyUrl === "");
  check(
    "direct runtime key differs from inherit key",
    proxyRuntimeKey(off) !== proxyRuntimeKey({ enabled: true, proxyUrl: "" }),
  );

  const scopedOff: NetworkSettings = {
    ...allOn,
    scope: { ...allOn.scope, realtime: false },
  };
  const daemonInherit = resolveDaemonProxyRuntime("", scopedOff);
  check("daemon follows realtime scope off", !daemonInherit.enabled);
  const daemonOverride = resolveDaemonProxyRuntime(
    "http://127.0.0.1:7890",
    scopedOff,
  );
  check(
    "daemon explicit override beats scope off",
    daemonOverride.enabled && daemonOverride.proxyUrl === "http://127.0.0.1:7890",
  );
  check(
    "daemon three-field override composes credentials",
    resolveDaemonOverrideProxyUrl({
      proxyUrl: "socks5://127.0.0.1:1080",
      proxyUsername: "u@x",
      proxyPassword: "p:ss",
    }) === "socks5://u%40x:p%3Ass@127.0.0.1:1080",
  );
  check(
    "daemon override empty url yields empty",
    resolveDaemonOverrideProxyUrl({
      proxyUrl: "",
      proxyUsername: "user",
      proxyPassword: "pass",
    }) === "",
  );

  const baseEnv: NodeJS.ProcessEnv = {
    NODE_ENV: "test",
    STOCK_PROXY_URL: "http://127.0.0.1:10808",
    HTTP_PROXY: "http://127.0.0.1:10808",
    PATH: "/usr/bin",
  };
  const directEnv = applyProxyEnv(baseEnv, "http://user:pass@127.0.0.1:10808", false);
  check(
    "disabled env forces direct and clears proxy vars",
    directEnv.STOCK_PROXY_DISABLE === "1" &&
      directEnv.STOCK_PROXY_URL === undefined &&
      directEnv.HTTP_PROXY === undefined &&
      directEnv.PATH === "/usr/bin",
  );
  const proxiedEnv = applyProxyEnv(baseEnv, "http://user:pass@127.0.0.1:10808", true);
  check(
    "enabled env injects stock proxy and clears disable flag",
    proxiedEnv.STOCK_PROXY_URL === "http://user:pass@127.0.0.1:10808" &&
      proxiedEnv.STOCK_PROXY_DISABLE === undefined,
  );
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
