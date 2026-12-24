import { NextRequest, NextResponse } from "next/server";
import { apiHandler, BadRequestError } from "@/lib/api-error";
import { requirePermission } from "@/lib/auth";
import { RealtimeDaemonManager } from "@/lib/realtime-daemon-manager";
import {
  resolveDaemonOverrideProxyUrl,
  resolveDaemonProxyRuntime,
  resolveGlobalProxyUrl,
  validateNetworkSettingsInput,
} from "@/lib/network-settings-logic";
import {
  getNetworkSettings,
  getNetworkSettingsPath,
  resolvePythonBin,
  testNetworkProxy,
  updateNetworkSettings,
} from "@/lib/network-settings-store";
import type {
  NetworkProxyTestResult,
  NetworkSettings,
  NetworkSettingsEnvironment,
} from "@/lib/network-settings-types";

export const runtime = "nodejs";

interface NetworkInfo {
  settings: NetworkSettings;
  effectiveProxyUrl: string;
  daemonProxyEnabled: boolean;
  environment: NetworkSettingsEnvironment;
  settingsPath: string;
}

async function buildInfo(): Promise<NetworkInfo> {
  const settings = await getNetworkSettings();
  const manager = RealtimeDaemonManager.getInstance();
  await manager.ensureReady();
  const daemonStatus = await manager.getStatus();
  const daemonProxyUrl = resolveDaemonOverrideProxyUrl(daemonStatus.config) || null;
  const envProxy = process.env.STOCK_PROXY_URL?.trim() || null;
  const environment: NetworkSettingsEnvironment = {
    envProxyUrl: envProxy,
    pythonBin: resolvePythonBin(),
    daemonProxyUrl,
  };
  const runtime = resolveDaemonProxyRuntime(daemonProxyUrl, settings);
  return {
    settings,
    effectiveProxyUrl: runtime.enabled ? runtime.proxyUrl : "",
    daemonProxyEnabled: runtime.enabled,
    environment,
    settingsPath: getNetworkSettingsPath(),
  };
}

export const GET = apiHandler(async () => {
  await requirePermission("report:config");
  return NextResponse.json(await buildInfo());
});

export const PUT = apiHandler(async (req: NextRequest) => {
  await requirePermission("report:config");
  const body = (await req.json().catch(() => null)) as unknown;
  const validated = validateNetworkSettingsInput(body);
  if (!validated.ok) throw new BadRequestError(validated.error);

  await updateNetworkSettings(validated.value);
  const manager = RealtimeDaemonManager.getInstance();
  const sync = await manager.syncGlobalNetworkProxy();
  const info = await buildInfo();
  return NextResponse.json({
    ...info,
    daemonRestarted: sync.restarted,
  });
});

export const POST = apiHandler(async (req: NextRequest) => {
  await requirePermission("report:config");
  const body = (await req.json().catch(() => null)) as unknown;
  let proxyUrlOverride: string | undefined;
  if (typeof body === "object" && body !== null && !Array.isArray(body)) {
    const record = body as Record<string, unknown>;
    const hasDraft =
      "proxyUrl" in record || "username" in record || "password" in record;
    if (hasDraft) {
      const validated = validateNetworkSettingsInput({
        proxyUrl: record.proxyUrl ?? "",
        username: record.username,
        password: record.password,
      });
      if (!validated.ok) throw new BadRequestError(validated.error);
      proxyUrlOverride = resolveGlobalProxyUrl(validated.value);
    }
  }
  const result: NetworkProxyTestResult = await testNetworkProxy(proxyUrlOverride);
  return NextResponse.json({ result });
});
