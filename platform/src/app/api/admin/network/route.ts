import { NextRequest, NextResponse } from "next/server";
import { apiHandler, BadRequestError } from "@/lib/api-error";
import { requirePermission } from "@/lib/auth";
import { RealtimeDaemonManager } from "@/lib/realtime-daemon-manager";
import {
  resolveEffectiveProxyUrl,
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
  environment: NetworkSettingsEnvironment;
  settingsPath: string;
}

async function buildInfo(): Promise<NetworkInfo> {
  const settings = await getNetworkSettings();
  const manager = RealtimeDaemonManager.getInstance();
  await manager.ensureReady();
  const daemonStatus = await manager.getStatus();
  const daemonProxyUrl = daemonStatus.config.proxyUrl.trim() || null;
  const envProxy = process.env.STOCK_PROXY_URL?.trim() || null;
  const environment: NetworkSettingsEnvironment = {
    envProxyUrl: envProxy,
    pythonBin: resolvePythonBin(),
    daemonProxyUrl,
  };
  return {
    settings,
    effectiveProxyUrl: resolveEffectiveProxyUrl(daemonProxyUrl, settings.proxyUrl),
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
  const body = (await req.json().catch(() => null)) as { proxyUrl?: unknown } | null;
  let proxyUrlOverride: string | undefined;
  if (body && body.proxyUrl !== undefined) {
    if (typeof body.proxyUrl !== "string") {
      throw new BadRequestError("proxyUrl 必须是字符串");
    }
    proxyUrlOverride = body.proxyUrl;
  }
  const result: NetworkProxyTestResult = await testNetworkProxy(proxyUrlOverride);
  return NextResponse.json({ result });
});
