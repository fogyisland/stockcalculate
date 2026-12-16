"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Alert, App, Button, Checkbox, Form, Input, Space } from "antd";
import {
  ApiOutlined,
  ReloadOutlined,
  SaveOutlined,
} from "@ant-design/icons";
import {
  maskProxyUrl,
  resolveGlobalProxyUrl,
} from "@/lib/network-settings-logic";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";
import {
  PROXY_SCOPE_KEYS,
  PROXY_SCOPE_OPTIONS,
  type NetworkProxyTestResult,
  type NetworkSettings,
  type NetworkSettingsEnvironment,
  type ProxyScope,
  type ProxyScopeKey,
} from "@/lib/network-settings-types";

interface NetworkInfo {
  settings: NetworkSettings;
  effectiveProxyUrl: string;
  daemonProxyEnabled: boolean;
  environment: NetworkSettingsEnvironment;
  settingsPath: string;
}

interface InfoResponse {
  settings?: NetworkSettings;
  effectiveProxyUrl?: string;
  daemonProxyEnabled?: boolean;
  environment?: NetworkSettingsEnvironment;
  settingsPath?: string;
  daemonRestarted?: boolean;
  error?: string;
}

interface TestResponse {
  result?: NetworkProxyTestResult;
  error?: string;
}

interface FormValues {
  proxyUrl: string;
  username: string;
  password: string;
  scopeKeys: ProxyScopeKey[];
}

function buildScope(keys: ProxyScopeKey[] | undefined): ProxyScope {
  const selected = new Set(keys ?? []);
  return {
    collection: selected.has("collection"),
    report: selected.has("report"),
    factors: selected.has("factors"),
    realtime: selected.has("realtime"),
  };
}

function buildScopeKeys(scope: ProxyScope): ProxyScopeKey[] {
  return PROXY_SCOPE_KEYS.filter((key) => scope[key]);
}

async function readJson<T>(res: Response): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch (err) {
    console.warn("network settings API returned non-JSON response:", err);
    return {} as T;
  }
}

function SummaryCell({ label, value, sub }: { label: string; value: ReactNode; sub?: string }) {
  return (
    <div className="summary-cell">
      <div className="summary-label">{label}</div>
      <div className="summary-value">{value}</div>
      {sub ? <div className="summary-sub">{sub}</div> : null}
    </div>
  );
}

function SpecRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function formatTestTime(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("zh-CN", { hour12: false });
}

export function NetworkSettingsPage() {
  const { message } = App.useApp();
  const [form] = Form.useForm<FormValues>();
  const [info, setInfo] = useState<NetworkInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<NetworkProxyTestResult | null>(null);
  const mountedRef = useRef(true);
  const dirtyRef = useRef(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch("/api/admin/network", { cache: "no-store" });
      const payload = await readJson<InfoResponse>(res);
      if (!res.ok || !payload.settings || !payload.environment) {
        throw new Error(apiErrorMessage(payload.error, httpStatusFallback(res.status, "加载网络代理配置")));
      }
      if (!mountedRef.current) return;
      const next: NetworkInfo = {
        settings: payload.settings,
        effectiveProxyUrl: payload.effectiveProxyUrl ?? "",
        daemonProxyEnabled: payload.daemonProxyEnabled ?? true,
        environment: payload.environment,
        settingsPath: payload.settingsPath ?? "",
      };
      setInfo(next);
      setError(null);
    } catch (err) {
      console.error("load network settings failed:", err);
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : "加载网络代理配置失败");
      }
    } finally {
      if (mountedRef.current && !silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void load(false);
    return () => {
      mountedRef.current = false;
    };
  }, [load]);

  // Sync the form only after the Form is mounted (info != null), otherwise
  // AntD warns that the form instance is not connected to a Form element.
  // 保留用户尚未保存的编辑，后台刷新不覆盖输入。
  useEffect(() => {
    if (!info || dirtyRef.current) return;
    form.setFieldsValue({
      proxyUrl: info.settings.proxyUrl,
      username: info.settings.username,
      password: info.settings.password,
      scopeKeys: buildScopeKeys(info.settings.scope),
    });
  }, [info, form]);

  async function save(values: FormValues) {
    if (saving || testing) return;
    setSaving(true);
    try {
      const res = await fetch("/api/admin/network", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          proxyUrl: values.proxyUrl ?? "",
          username: values.username ?? "",
          password: values.password ?? "",
          scope: buildScope(values.scopeKeys),
        }),
      });
      const payload = await readJson<InfoResponse>(res);
      if (!res.ok || !payload.settings || !payload.environment) {
        throw new Error(apiErrorMessage(payload.error, httpStatusFallback(res.status, "保存代理配置")));
      }
      const next: NetworkInfo = {
        settings: payload.settings,
        effectiveProxyUrl: payload.effectiveProxyUrl ?? "",
        daemonProxyEnabled: payload.daemonProxyEnabled ?? true,
        environment: payload.environment,
        settingsPath: payload.settingsPath ?? "",
      };
      dirtyRef.current = false;
      setTestResult(null);
      setInfo(next);
      message.success(
        payload.daemonRestarted
          ? "代理配置已保存，守护进程已自动重启生效"
          : "代理配置已保存，后续启动的任务自动生效",
      );
    } catch (err) {
      console.error("save network settings failed:", err);
      message.error(err instanceof Error ? err.message : "保存代理配置失败");
    } finally {
      setSaving(false);
    }
  }

  async function runTest() {
    if (testing || saving) return;
    setTesting(true);
    setTestResult(null);
    try {
      const draft = {
        proxyUrl: form.getFieldValue("proxyUrl") ?? "",
        username: form.getFieldValue("username") ?? "",
        password: form.getFieldValue("password") ?? "",
      };
      const res = await fetch("/api/admin/network", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
      const payload = await readJson<TestResponse>(res);
      if (!res.ok || !payload.result) {
        throw new Error(apiErrorMessage(payload.error, httpStatusFallback(res.status, "代理检测")));
      }
      setTestResult(payload.result);
      message[payload.result.ok ? "success" : "warning"](
        payload.result.ok ? "代理连通性检测通过" : "代理连通性检测未通过",
      );
    } catch (err) {
      console.error("test network proxy failed:", err);
      message.error(err instanceof Error ? err.message : "代理检测失败");
    } finally {
      setTesting(false);
    }
  }

  const savedProxy = info?.settings.proxyUrl ?? "";
  const savedUsername = info?.settings.username ?? "";
  const savedPassword = info?.settings.password ?? "";
  const savedPasswordSet = savedPassword.length > 0;
  const savedScopeKeys = info ? buildScopeKeys(info.settings.scope) : [];
  const savedDisplay = info ? maskProxyUrl(resolveGlobalProxyUrl(info.settings)) : "";
  const daemonOverride = info?.environment.daemonProxyUrl ?? null;
  const daemonProxyEnabled = info?.daemonProxyEnabled ?? true;
  const envProxy = info?.environment.envProxyUrl ?? null;
  const effectiveProxy = info?.effectiveProxyUrl ?? "";
  const effectiveDisplay = effectiveProxy ? maskProxyUrl(effectiveProxy) : "";
  const daemonOverrideDisplay = daemonOverride ? maskProxyUrl(daemonOverride) : "";
  const envProxyDisplay = envProxy ? maskProxyUrl(envProxy) : "";

  return (
    <div className="page-stack">
      <div className="page-head">
        <div>
          <h1 className="page-title">网络代理</h1>
          <p className="page-subtitle">
            统一配置采集脚本、报告生成、因子分析与行情守护进程使用的出网外部代理。
          </p>
        </div>
        <div className="page-head-actions">
          <Button
            icon={<ReloadOutlined />}
            onClick={() => void load(false)}
            loading={loading}
          >
            刷新
          </Button>
        </div>
      </div>

      {error ? (
        <Alert
          type="error"
          showIcon
          message="配置获取失败"
          description={error}
          action={
            <Button size="small" onClick={() => void load(false)}>
              重试
            </Button>
          }
        />
      ) : null}

      {!info ? (
        error ? null : (
          <section className="panel">
            <div className="panel-loading">
              {loading ? "正在读取网络代理配置…" : "暂无网络代理配置"}
            </div>
          </section>
        )
      ) : (
        <>
          <div className="summary-grid">
            <SummaryCell
              label="全局外部代理"
              value={savedProxy ? "已配置" : "未配置"}
              sub={
                savedProxy
                  ? savedDisplay
                  : "继承服务端环境 / 自动探测"
              }
            />
            <SummaryCell
              label="守护进程覆盖"
              value={daemonOverride ? "已覆盖" : "未覆盖"}
              sub={daemonOverrideDisplay || "使用全局外部代理"}
            />
            <SummaryCell
              label="当前生效代理"
              value={
                !daemonProxyEnabled
                  ? "已禁用直连"
                  : effectiveProxy
                    ? "指定代理"
                    : "继承环境"
              }
              sub={
                !daemonProxyEnabled
                  ? "行情守护未勾选代理且无独立覆盖"
                  : effectiveDisplay || "服务端环境变量或本机自动探测"
              }
            />
            <SummaryCell
              label="服务端环境代理"
              value={envProxy ? "已设置" : "未设置"}
              sub={envProxyDisplay || "STOCK_PROXY_URL"}
            />
          </div>

          <div className="overview-split">
            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title">全局外部代理配置</h2>
              </div>
              <Form
                form={form}
                layout="vertical"
                initialValues={{
                  proxyUrl: savedProxy,
                  username: savedUsername,
                  password: savedPassword,
                  scopeKeys: savedScopeKeys,
                }}
                onFinish={(values) => void save(values)}
                onValuesChange={() => {
                  dirtyRef.current = true;
                  setTestResult(null);
                }}
              >
                <Form.Item
                  label="代理地址"
                  name="proxyUrl"
                  rules={[{ max: 300, message: "代理地址长度不能超过 300" }]}
                  extra="支持 http / https / socks4 / socks5，必须显式指定端口。留空表示继承服务端环境变量或自动探测本机代理；保存后新启动的 Python 任务自动生效，运行中的行情守护进程会自动重启应用新代理。"
                >
                  <Input
                    placeholder="例如 http://127.0.0.1:10808 或 socks5://127.0.0.1:1080"
                    allowClear
                    autoComplete="off"
                  />
                </Form.Item>
                <Form.Item
                  label="代理用户名（可选）"
                  name="username"
                  rules={[{ max: 200, message: "代理用户名长度不能超过 200" }]}
                  extra="代理服务需要认证时填写；不需要认证请留空。也可以直接把带用户名密码的代理 URL 粘贴到上方，保存时会自动拆分。"
                >
                  <Input placeholder="例如 user" allowClear autoComplete="off" />
                </Form.Item>
                <Form.Item
                  label="代理密码（可选）"
                  name="password"
                  dependencies={["username"]}
                  rules={[
                    { max: 300, message: "代理密码长度不能超过 300" },
                    ({ getFieldValue }) => ({
                      validator(_rule, value: unknown) {
                        const password = typeof value === "string" ? value : "";
                        const username = String(getFieldValue("username") ?? "").trim();
                        if (password.length > 0 && username.length === 0) {
                          return Promise.reject(new Error("填写代理密码时必须同时填写用户名"));
                        }
                        return Promise.resolve();
                      },
                    }),
                  ]}
                  extra="仅使用用户名认证（无密码）时这里留空即可；密码保存在服务端 data/settings/network.json，仅管理员可读取。"
                >
                  <Input.Password
                    placeholder="代理密码，可留空"
                    autoComplete="new-password"
                  />
                </Form.Item>
                <Form.Item
                  label="使用代理的访问范围"
                  name="scopeKeys"
                  extra="勾选需要通过外部代理出网的访问；取消勾选将强制直连（清除继承的服务端代理环境变量并禁止自动探测）。守护进程若单独配置了代理地址，不受此处勾选影响。"
                >
                  <Checkbox.Group className="proxy-scope-group">
                    {PROXY_SCOPE_OPTIONS.map((option) => (
                      <Checkbox key={option.key} value={option.key}>
                        <span className="proxy-scope-label">{option.label}</span>
                        <span className="proxy-scope-desc">{option.description}</span>
                      </Checkbox>
                    ))}
                  </Checkbox.Group>
                </Form.Item>
                <Space wrap>
                  <Button
                    type="primary"
                    htmlType="submit"
                    icon={<SaveOutlined />}
                    loading={saving}
                    disabled={testing}
                  >
                    保存配置
                  </Button>
                  <Button
                    icon={<ApiOutlined />}
                    loading={testing}
                    disabled={saving}
                    onClick={() => void runTest()}
                  >
                    检测连通性
                  </Button>
                  <Button
                    htmlType="button"
                    disabled={saving || testing}
                    onClick={() => {
                      dirtyRef.current = false;
                      setTestResult(null);
                      form.setFieldsValue({
                        proxyUrl: savedProxy,
                        username: savedUsername,
                        password: savedPassword,
                        scopeKeys: savedScopeKeys,
                      });
                    }}
                  >
                    重置为已保存
                  </Button>
                </Space>
                <p className="panel-hint">
                  守护进程如单独配置了代理地址，将优先使用守护进程自身的代理；检测会实际访问 HTTP
                  站点并测试 baostock 的 TCP 连通性，耗时约 10-30 秒。
                </p>
              </Form>

              {testResult ? (
                <Alert
                  style={{ marginTop: 16 }}
                  type={testResult.ok ? "success" : "warning"}
                  showIcon
                  message={
                    testResult.ok
                      ? `代理检测通过（${testResult.durationMs} ms）`
                      : testResult.timedOut
                        ? "代理检测超时"
                        : `代理检测未通过（exit=${testResult.exitCode ?? "null"}）`
                  }
                  description={
                    <div>
                      <div className="muted">
                        检测地址：{testResult.proxyUrl || "继承环境 / 自动探测"}
                        {" · "}
                        {formatTestTime(testResult.testedAt)}
                      </div>
                      {testResult.output ? (
                        <pre className="log-view proxy-test-output">
                          {testResult.output}
                        </pre>
                      ) : null}
                    </div>
                  }
                />
              ) : null}
            </section>

            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title">生效信息</h2>
              </div>
              <dl className="data-specs">
                <SpecRow label="全局外部代理">
                  {savedDisplay ? (
                    <>
                      <code>{savedDisplay}</code>
                      {savedUsername ? (
                        <span className="muted">
                          （用户名 {savedUsername}
                          {savedPasswordSet ? "，已设置密码" : "，无密码"}）
                        </span>
                      ) : (
                        <span className="muted">（无认证）</span>
                      )}
                    </>
                  ) : (
                    <span className="muted">未配置</span>
                  )}
                </SpecRow>
                <SpecRow label="守护进程覆盖">
                  {daemonOverrideDisplay || <span className="muted">未覆盖</span>}
                </SpecRow>
                <SpecRow label="当前生效代理">
                  {!daemonProxyEnabled ? (
                    <span className="muted">已按访问范围禁用（直连）</span>
                  ) : (
                    effectiveDisplay || <span className="muted">继承服务端环境 / 自动探测</span>
                  )}
                </SpecRow>
                <SpecRow label="启用范围">
                  {PROXY_SCOPE_OPTIONS.filter((option) =>
                    info.settings.scope[option.key],
                  ).map((option) => option.label).join("、") || (
                    <span className="muted">全部直连</span>
                  )}
                </SpecRow>
                <SpecRow label="服务端环境">
                  {envProxyDisplay ? <code>{envProxyDisplay}</code> : <span className="muted">未设置</span>}
                </SpecRow>
                <SpecRow label="Python 可执行文件">
                  <code>{info.environment.pythonBin}</code>
                </SpecRow>
                <SpecRow label="配置文件">
                  <code>{info.settingsPath || "data/settings/network.json"}</code>
                </SpecRow>
              </dl>
              <p className="panel-hint">
                优先级：行情守护进程独立代理 &gt; 全局外部代理 &gt; 服务端环境变量 / 本机自动探测。
                未勾选的访问范围会强制直连；代理与认证修改保存后，新启动的采集、报告与因子任务直接使用最新配置。
              </p>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
