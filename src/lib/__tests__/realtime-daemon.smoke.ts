/**
 * Smoke test for the realtime daemon pure logic:
 * config validation/normalization, lifetime stats folding, health judgment.
 * Run: npx tsx --test src/lib/__tests__/realtime-daemon.smoke.ts
 */
import {
  emptyLifetimeStats,
  evaluateDaemonHealth,
  foldRunStats,
  normalizeDaemonConfig,
  sanitizeLifetimeStats,
  sanitizeRunStats,
  validateDaemonConfigInput,
  validateProxyUrl,
} from "../realtime-daemon-logic";
import type {
  DaemonRunStats,
  RealtimeDaemonConfig,
} from "../realtime-daemon-types";

let failures = 0;
function check(label: string, condition: boolean, detail?: string): void {
  if (condition) {
    console.log(`  PASS  ${label}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${label}${detail ? ` :: ${detail}` : ""}`);
  }
}

console.log("\n=== config normalization ===");
{
  const defaults = normalizeDaemonConfig({});
  check("empty object -> defaults", defaults.enabled && defaults.pollIntervalSeconds === 3);
  const clampedLow = normalizeDaemonConfig({ pollIntervalSeconds: 0.1, tradeSessionOnly: false });
  check(
    "interval clamped to minimum",
    clampedLow.pollIntervalSeconds === 1 && clampedLow.tradeSessionOnly === false,
  );
  const clampedHigh = normalizeDaemonConfig({ pollIntervalSeconds: 999, restartDelaySeconds: 999 });
  check(
    "interval/delay clamped to maximum",
    clampedHigh.pollIntervalSeconds === 60 && clampedHigh.restartDelaySeconds === 60,
  );
  const rejected = normalizeDaemonConfig({
    pollIntervalSeconds: true,
    tradeSessionOnly: "no",
    autoRestart: 1,
    proxyUrl: "not-a-url",
  });
  check(
    "invalid types/proxy fall back",
    rejected.pollIntervalSeconds === 3 &&
      rejected.tradeSessionOnly === true &&
      rejected.autoRestart === true &&
      rejected.proxyUrl === "",
  );
  const validProxy = normalizeDaemonConfig({ proxyUrl: " http://127.0.0.1:10808 " });
  check("valid proxy trimmed", validProxy.proxyUrl === "http://127.0.0.1:10808");
  const splitProxy = normalizeDaemonConfig({
    proxyUrl: "socks5://user:p%3Ass@127.0.0.1:1080",
  });
  check(
    "legacy embedded credentials split into fields",
    splitProxy.proxyUrl === "socks5://127.0.0.1:1080" &&
      splitProxy.proxyUsername === "user" &&
      splitProxy.proxyPassword === "p:ss",
  );
  const explicitCreds = normalizeDaemonConfig({
    proxyUrl: "http://127.0.0.1:10808",
    proxyUsername: "u1",
    proxyPassword: "p1",
  });
  check(
    "explicit credential fields kept",
    explicitCreds.proxyUsername === "u1" && explicitCreds.proxyPassword === "p1",
  );
  const orphanPassword = normalizeDaemonConfig({
    proxyUrl: "http://127.0.0.1:10808",
    proxyPassword: "only-pass",
  });
  check("password without username dropped", orphanPassword.proxyPassword === "");
}

console.log("\n=== proxy validation ===");
{
  check("empty proxy ok", validateProxyUrl("   ") === null);
  check("http proxy ok", validateProxyUrl("http://127.0.0.1:10808") === null);
  check("socks5 proxy ok", validateProxyUrl("socks5://127.0.0.1:1080") === null);
  check("missing port rejected", validateProxyUrl("http://127.0.0.1") !== null);
  check("bad scheme rejected", validateProxyUrl("ftp://127.0.0.1:21") !== null);
  check("path rejected", validateProxyUrl("http://127.0.0.1:10808/proxy") !== null);
}

console.log("\n=== strict config validation ===");
{
  const valid: RealtimeDaemonConfig = {
    enabled: true,
    pollIntervalSeconds: 5,
    tradeSessionOnly: false,
    autoRestart: true,
    restartDelaySeconds: 8,
    proxyUsername: "",
    proxyPassword: "",
    proxyUrl: "",
  };
  const ok = validateDaemonConfigInput(valid);
  check("valid config accepted", ok.ok);

  const badInterval = validateDaemonConfigInput({ ...valid, pollIntervalSeconds: 0 });
  check("interval out of range rejected", !badInterval.ok);
  const badDelay = validateDaemonConfigInput({ ...valid, restartDelaySeconds: 61 });
  check("restart delay out of range rejected", !badDelay.ok);
  const badType = validateDaemonConfigInput({ ...valid, autoRestart: "yes" });
  check("non-boolean rejected", !badType.ok);
  const badProxy = validateDaemonConfigInput({ ...valid, proxyUrl: "127.0.0.1:10808" });
  check("proxy without scheme rejected", !badProxy.ok);
  const creds = validateDaemonConfigInput({
    ...valid,
    proxyUrl: "http://127.0.0.1:10808",
    proxyUsername: "  alice ",
    proxyPassword: "s3cret",
  });
  check(
    "three-field config accepted and trimmed",
    creds.ok && creds.value.proxyUsername === "alice" && creds.value.proxyPassword === "s3cret",
  );
  const embedded = validateDaemonConfigInput({
    ...valid,
    proxyUrl: "http://bob:pw@127.0.0.1:10808",
  });
  check(
    "embedded credentials migrated",
    embedded.ok &&
      embedded.value.proxyUrl === "http://127.0.0.1:10808" &&
      embedded.value.proxyUsername === "bob" &&
      embedded.value.proxyPassword === "pw",
  );
  const credsWithoutUrl = validateDaemonConfigInput({
    ...valid,
    proxyUrl: "",
    proxyUsername: "alice",
  });
  check("credentials without proxy url rejected", !credsWithoutUrl.ok);
  const passwordOnly = validateDaemonConfigInput({
    ...valid,
    proxyUrl: "http://127.0.0.1:10808",
    proxyPassword: "pw",
  });
  check("password without username rejected", !passwordOnly.ok);
  const notObject = validateDaemonConfigInput(null);
  check("null body rejected", !notObject.ok);
}

console.log("\n=== run stats folding ===");
{
  const startedAt = 1_700_000_000_000;
  const runA: DaemonRunStats = {
    startedAt,
    pollTotal: 2,
    pollSuccess: 2,
    pollFailure: 0,
    consecutiveFailures: 0,
    retryTotal: 0,
    updateMessages: 2,
    codesPushed: 5,
    lastPollAt: startedAt + 3000,
    lastSuccessAt: startedAt + 3000,
    lastUpdateAt: startedAt + 3000,
    lastError: null,
    lastErrorAt: null,
    subscriptionCount: 3,
    clientCount: 1,
    trading: true,
    pollIntervalSeconds: 3,
    tradeSessionOnly: true,
  };

  const first = foldRunStats(emptyLifetimeStats(), null, runA);
  check(
    "first snapshot added to lifetime",
    first.lifetime.pollTotal === 2 &&
      first.lifetime.pollSuccess === 2 &&
      first.lifetime.updateMessages === 2 &&
      first.lifetime.codesPushed === 5 &&
      first.changed,
  );

  const runA2: DaemonRunStats = {
    ...runA,
    pollTotal: 5,
    pollSuccess: 4,
    pollFailure: 1,
    retryTotal: 2,
    updateMessages: 4,
    codesPushed: 9,
  };
  const second = foldRunStats(first.lifetime, first.fold, runA2);
  check(
    "second snapshot adds only deltas",
    second.lifetime.pollTotal === 5 &&
      second.lifetime.pollSuccess === 4 &&
      second.lifetime.pollFailure === 1 &&
      second.lifetime.retryTotal === 2 &&
      second.lifetime.updateMessages === 4 &&
      second.lifetime.codesPushed === 9,
  );

  const sameAgain = foldRunStats(second.lifetime, second.fold, runA2);
  check("unchanged snapshot adds nothing", !sameAgain.changed && sameAgain.lifetime.pollTotal === 5);

  const runB: DaemonRunStats = { ...runA, startedAt: startedAt + 60_000, pollTotal: 1, pollSuccess: 1, updateMessages: 1, codesPushed: 3 };
  const restarted = foldRunStats(sameAgain.lifetime, sameAgain.fold, runB);
  check(
    "new process resets fold baseline and accumulates",
    restarted.lifetime.pollTotal === 6 &&
      restarted.lifetime.pollSuccess === 5 &&
      restarted.lifetime.updateMessages === 5 &&
      restarted.lifetime.codesPushed === 12,
  );

  const regressed = foldRunStats(sameAgain.lifetime, sameAgain.fold, { ...runA2, pollTotal: 1 });
  check(
    "counter regression does not reduce lifetime",
    regressed.lifetime.pollTotal === sameAgain.lifetime.pollTotal && !regressed.changed,
  );
}

console.log("\n=== persisted stats / run stats sanitizing ===");
{
  const lifetime = sanitizeLifetimeStats({ pollTotal: 9, crashes: -1, restarts: 2, runningSeconds: 125 });
  check(
    "lifetime sanitized",
    lifetime.pollTotal === 9 && lifetime.crashes === 0 && lifetime.restarts === 2 && lifetime.runningSeconds === 125,
  );
  check("malformed lifetime -> zeros", sanitizeLifetimeStats("oops").pollTotal === 0);
  check("malformed run stats -> null", sanitizeRunStats({ trading: "yes" }) === null);
  const parsed = sanitizeRunStats({
    startedAt: 100,
    pollTotal: 2,
    pollSuccess: 1,
    pollFailure: 1,
    consecutiveFailures: 1,
    retryTotal: 0,
    updateMessages: 1,
    codesPushed: 1,
    lastPollAt: 100,
    lastSuccessAt: null,
    lastUpdateAt: null,
    lastError: null,
    lastErrorAt: null,
    subscriptionCount: 1,
    clientCount: 1,
    trading: true,
    pollIntervalSeconds: 3,
    tradeSessionOnly: true,
  });
  check("valid run stats parsed", parsed !== null && parsed.pollTotal === 2 && parsed.startedAt === 100);
}

console.log("\n=== health judgment ===");
{
  const now = 1_700_000_100_000;
  const config: RealtimeDaemonConfig = {
    enabled: true,
    pollIntervalSeconds: 3,
    tradeSessionOnly: true,
    autoRestart: true,
    restartDelaySeconds: 10,
    proxyUsername: "",
    proxyPassword: "",
    proxyUrl: "",
  };
  const baseRun: DaemonRunStats = {
    startedAt: now - 60_000,
    pollTotal: 10,
    pollSuccess: 10,
    pollFailure: 0,
    consecutiveFailures: 0,
    retryTotal: 0,
    updateMessages: 10,
    codesPushed: 20,
    lastPollAt: now - 1_000,
    lastSuccessAt: now - 1_000,
    lastUpdateAt: now - 1_000,
    lastError: null,
    lastErrorAt: null,
    subscriptionCount: 2,
    clientCount: 1,
    trading: true,
    pollIntervalSeconds: 3,
    tradeSessionOnly: true,
  };
  const baseInput = {
    config,
    processState: "running" as const,
    processStartedAt: now - 60_000,
    lastExitCode: null,
    lastExitSignal: null,
    bridgeConnected: true,
    run: baseRun,
    runStatsAt: now - 1_000,
    trading: true,
    consecutiveCrashes: 0,
    now,
  };

  check("disabled config -> disabled", evaluateDaemonHealth({ ...baseInput, config: { ...config, enabled: false } }).level === "disabled");
  check("stopped process -> unhealthy", evaluateDaemonHealth({ ...baseInput, processState: "stopped" }).level === "unhealthy");
  check("error process -> unhealthy", evaluateDaemonHealth({ ...baseInput, processState: "error", consecutiveCrashes: 2 }).level === "unhealthy");
  check("starting process -> degraded", evaluateDaemonHealth({ ...baseInput, processState: "starting", processStartedAt: null }).level === "degraded");

  const freshBridgeDown = evaluateDaemonHealth({
    ...baseInput,
    bridgeConnected: false,
    processStartedAt: now - 5_000,
  });
  check("bridge down within grace -> degraded", freshBridgeDown.level === "degraded");
  const staleBridgeDown = evaluateDaemonHealth({ ...baseInput, bridgeConnected: false });
  check("bridge down after grace -> unhealthy", staleBridgeDown.level === "unhealthy");

  const noStats = evaluateDaemonHealth({ ...baseInput, run: null, runStatsAt: null });
  check("missing stats -> unhealthy", noStats.level === "unhealthy");
  const freshNoStats = evaluateDaemonHealth({
    ...baseInput,
    run: null,
    runStatsAt: null,
    processStartedAt: now - 5_000,
  });
  check("waiting for first stats -> degraded", freshNoStats.level === "degraded");

  const staleStats = evaluateDaemonHealth({ ...baseInput, runStatsAt: now - 120_000 });
  check("stale stats -> unhealthy", staleStats.level === "unhealthy");

  const failing = evaluateDaemonHealth({
    ...baseInput,
    run: { ...baseRun, consecutiveFailures: 3 },
  });
  check("consecutive failures -> degraded", failing.level === "degraded");

  const slowPoll = evaluateDaemonHealth({
    ...baseInput,
    run: { ...baseRun, lastSuccessAt: now - 60_000 },
  });
  check("trading poll timeout -> degraded", slowPoll.level === "degraded");

  check("trading fresh poll -> healthy", evaluateDaemonHealth(baseInput).level === "healthy");

  const offHours = evaluateDaemonHealth({
    ...baseInput,
    trading: false,
    run: { ...baseRun, trading: false, lastSuccessAt: now - 3_600_000, lastPollAt: now - 3_600_000 },
  });
  check("off-hours idle -> idle", offHours.level === "idle");

  const noSubscriptions = evaluateDaemonHealth({
    ...baseInput,
    run: { ...baseRun, subscriptionCount: 0 },
  });
  check("no subscriptions -> idle", noSubscriptions.level === "idle");
}

if (failures > 0) {
  console.log(`\n${failures} FAILURE(S)`);
  process.exitCode = 1;
} else {
  console.log("\nALL REALTIME DAEMON LOGIC CHECKS PASSED");
}
