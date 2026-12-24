"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  Alert,
  App,
  Button,
  Form,
  Input,
  InputNumber,
  Popconfirm,
  Space,
  Switch,
} from "antd";
import {
  PauseCircleOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SyncOutlined,
} from "@ant-design/icons";
import Link from "next/link";
import { maskProxyUrl, resolveDaemonOverrideProxyUrl } from "@/lib/network-settings-logic";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";
import {
  DEFAULT_REALTIME_DAEMON_CONFIG,
  type DaemonAction,
  type DaemonHealthLevel,
  type DaemonProcessState,
  type RealtimeDaemonConfig,
  type RealtimeDaemonStatus,
} from "@/lib/realtime-daemon-types";

const HEALTH_META: Record<
  DaemonHealthLevel,
  { label: string; pillClass: string; alertType: "success" | "info" | "warning" | "error" }
> = {
  healthy: { label: "运行正常", pillClass: "status-ok", alertType: "success" },
  idle: { label: "待机中", pillClass: "", alertType: "info" },
  degraded: { label: "状态降级", pillClass: "status-run", alertType: "warning" },
  unhealthy: { label: "运行故障", pillClass: "status-fail", alertType: "error" },
  disabled: { label: "已停用", pillClass: "", alertType: "info" },
};

const PROCESS_STATE_LABEL: Record<DaemonProcessState, string> = {
  stopped: "已停止",
  starting: "启动中",
  running: "运行中",
  restarting: "等待重启",
  error: "异常",
};

interface StatusResponse {
  status?: RealtimeDaemonStatus;
  error?: string;
}

async function readStatusJson(res: Response): Promise<StatusResponse> {
  try {
    return (await res.json()) as StatusResponse;
  } catch (err) {
    console.warn("realtime daemon API returned non-JSON response:", err);
    return {};
  }
}

function configKey(config: RealtimeDaemonConfig): string {
  return JSON.stringify(config);
}

function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return "—";
  const total = Math.max(0, Math.floor(seconds));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (days > 0) return `${days}天 ${hours}小时`;
  if (hours > 0) return `${hours}小时 ${minutes}分`;
  if (minutes > 0) return `${minutes}分 ${secs}秒`;
  return `${secs}秒`;
}

function formatTime(timestamp: number | null): string {
  if (timestamp === null || !Number.isFinite(timestamp)) return "—";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("zh-CN", { hour12: false });
}

function SummaryCell({
  label,
  value,
  sub,
}: {
  label: string;
  value: ReactNode;
  sub?: string;
}) {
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

export function RealtimeDaemonPage() {
  const { message } = App.useApp();
  const [form] = Form.useForm<RealtimeDaemonConfig>();
  const [status, setStatus] = useState<RealtimeDaemonStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [actionLoading, setActionLoading] = useState<DaemonAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);

  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const mutationEpochRef = useRef(0);
  const mutatingRef = useRef(false);
  const formDirtyRef = useRef(false);
  const appliedKeyRef = useRef("");

  const load = useCallback(async (silent: boolean) => {
    const seq = ++requestSeqRef.current;
    const epoch = mutationEpochRef.current;
    if (!silent) setLoading(true);
    try {
      const res = await fetch("/api/admin/realtime-daemon", { cache: "no-store" });
      const payload = await readStatusJson(res);
      if (!res.ok || !payload.status) {
        throw new Error(apiErrorMessage(payload.error, httpStatusFallback(res.status, "加载守护进程状态")));
      }
      if (!mountedRef.current) return;
      if (seq !== requestSeqRef.current) return;
      if (mutatingRef.current || epoch !== mutationEpochRef.current) return;
      setStatus(payload.status);
      setLastUpdatedAt(Date.now());
      setError(null);
    } catch (err) {
      console.error("load realtime daemon status failed:", err);
      if (mountedRef.current && seq === requestSeqRef.current) {
        setError(err instanceof Error ? err.message : "加载守护进程状态失败");
      }
    } finally {
      if (mountedRef.current && !silent && seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void load(false);
    const tick = () => {
      if (document.visibilityState === "visible") void load(true);
    };
    const timer = setInterval(tick, 3000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      mountedRef.current = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [load]);

  useEffect(() => {
    if (!status) return;
    const nextKey = configKey(status.config);
    if (appliedKeyRef.current === nextKey) return;
    appliedKeyRef.current = nextKey;
    if (!formDirtyRef.current) {
      form.setFieldsValue(status.config);
    }
  }, [status, form]);

  async function saveConfig(values: RealtimeDaemonConfig) {
    if (saving || actionLoading !== null) return;
    // 保存期间放弃进行中的轮询结果，避免旧配置覆盖刚保存的新配置。
    mutatingRef.current = true;
    mutationEpochRef.current += 1;
    requestSeqRef.current += 1;
    setSaving(true);
    try {
      const res = await fetch("/api/admin/realtime-daemon", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
      const payload = await readStatusJson(res);
      if (!res.ok || !payload.status) {
        throw new Error(apiErrorMessage(payload.error, httpStatusFallback(res.status, "保存守护进程配置")));
      }
      formDirtyRef.current = false;
      appliedKeyRef.current = configKey(payload.status.config);
      form.setFieldsValue(payload.status.config);
      setStatus(payload.status);
      setError(null);
      message.success("守护进程配置已保存");
    } catch (err) {
      console.error("save realtime daemon config failed:", err);
      message.error(err instanceof Error ? err.message : "保存配置失败");
    } finally {
      mutatingRef.current = false;
      setSaving(false);
    }
  }

  async function runAction(action: DaemonAction) {
    if (saving || actionLoading !== null) return;
    mutatingRef.current = true;
    mutationEpochRef.current += 1;
    requestSeqRef.current += 1;
    setActionLoading(action);
    try {
      const res = await fetch("/api/admin/realtime-daemon", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const payload = await readStatusJson(res);
      if (!res.ok || !payload.status) {
        throw new Error(apiErrorMessage(payload.error, httpStatusFallback(res.status, "守护进程操作")));
      }
      setStatus(payload.status);
      setError(null);
      if (formDirtyRef.current) {
        // Keep unsaved edits, but reflect the server-side enabled toggle.
        form.setFieldValue("enabled", payload.status.config.enabled);
      }
      message.success(
        action === "start"
          ? "已启动守护进程"
          : action === "stop"
            ? "已停止守护进程"
            : "已重启守护进程",
      );
    } catch (err) {
      console.error(`realtime daemon action ${action} failed:`, err);
      message.error(err instanceof Error ? err.message : "操作失败");
    } finally {
      mutatingRef.current = false;
      setActionLoading(null);
    }
  }

  const healthMeta = status ? HEALTH_META[status.health.level] : HEALTH_META.disabled;
  const run = status?.run ?? null;
  const lifetime = status?.lifetime ?? null;
  const daemonOverrideUrl = status ? resolveDaemonOverrideProxyUrl(status.config) : "";
  const daemonOverrideDisplay = daemonOverrideUrl ? maskProxyUrl(daemonOverrideUrl) : "";

  return (
    <div className="page-stack">
      <div className="page-head">
        <div>
          <h1 className="page-title">行情守护</h1>
          <p className="page-subtitle">
            后台启停与配置 akshare 行情守护进程，自动累计轮询统计并判断运行健康状态。
          </p>
        </div>
        <div className="page-head-actions">
          <span className="live-hint" title="页面可见时每 3 秒自动刷新">
            <i className="live-dot" />
            {lastUpdatedAt
              ? `更新于 ${new Date(lastUpdatedAt).toLocaleTimeString("zh-CN", { hour12: false })}`
              : "自动刷新中"}
          </span>
          {status ? (
            <span className={`status-pill ${healthMeta.pillClass}`} role="status">
              <i />
              {healthMeta.label}
            </span>
          ) : null}
          <Button
            icon={<ReloadOutlined />}
            onClick={() => void load(false)}
            loading={loading}
            disabled={saving || actionLoading !== null}
          >
            刷新
          </Button>
          <Popconfirm
            title="确定重启守护进程？"
            onConfirm={() => void runAction("restart")}
            disabled={!status || actionLoading !== null || saving}
          >
            <Button
              icon={<SyncOutlined />}
              loading={actionLoading === "restart"}
              disabled={!status || saving || (actionLoading !== null && actionLoading !== "restart")}
            >
              重启
            </Button>
          </Popconfirm>
          {status?.config.enabled ? (
            <Popconfirm
              title="停止后后台将保存为停用状态，确定停止？"
              onConfirm={() => void runAction("stop")}
              disabled={actionLoading !== null || saving}
            >
              <Button
                danger
                icon={<PauseCircleOutlined />}
                loading={actionLoading === "stop"}
                disabled={saving || (actionLoading !== null && actionLoading !== "stop")}
              >
                停止
              </Button>
            </Popconfirm>
          ) : (
            <Button
              type="primary"
              icon={<PlayCircleOutlined />}
              loading={actionLoading === "start"}
              disabled={!status || saving || (actionLoading !== null && actionLoading !== "start")}
              onClick={() => void runAction("start")}
            >
              启动
            </Button>
          )}
        </div>
      </div>

      {error ? (
        <Alert
          type="error"
          showIcon
          message="状态获取失败"
          description={error}
          action={
            <Button size="small" onClick={() => void load(false)}>
              重试
            </Button>
          }
        />
      ) : null}

      {!status ? (
        error ? null : (
          <section className="panel">
            <div className="panel-loading">
              {loading ? "正在读取守护进程状态…" : "暂无守护进程状态"}
            </div>
          </section>
        )
      ) : (
        <>
          <Alert
            type={healthMeta.alertType}
            showIcon
            message={`健康判断：${healthMeta.label}`}
            description={status.health.reasons.join("；") || "—"}
          />

          <div className="summary-grid">
            <SummaryCell
              label="进程状态"
              value={PROCESS_STATE_LABEL[status.process.state]}
              sub={status.process.pid ? `PID ${status.process.pid}` : "未启动"}
            />
            <SummaryCell
              label="运行时长"
              value={formatDuration(status.process.uptimeSeconds)}
              sub={lifetime ? `累计 ${formatDuration(lifetime.runningSeconds)}` : undefined}
            />
            <SummaryCell
              label="桥接连接"
              value={status.bridge.connected ? "已连接" : "未连接"}
              sub={status.bridge.url}
            />
            <SummaryCell
              label="本轮统计"
              value={run ? `${run.pollTotal} 次轮询` : "—"}
              sub={
                run
                  ? `成功 ${run.pollSuccess} · 失败 ${run.pollFailure} · 推送 ${run.updateMessages}`
                  : "等待守护进程上报"
              }
            />
            <SummaryCell
              label="累计轮询"
              value={lifetime ? lifetime.pollTotal : "—"}
              sub={lifetime ? `成功 ${lifetime.pollSuccess} · 失败 ${lifetime.pollFailure}` : undefined}
            />
            <SummaryCell
              label="累计推送"
              value={lifetime ? lifetime.updateMessages : "—"}
              sub={lifetime ? `标的次数 ${lifetime.codesPushed} · 重试 ${lifetime.retryTotal}` : undefined}
            />
            <SummaryCell
              label="自动重启"
              value={lifetime ? lifetime.restarts : "—"}
              sub={lifetime ? `异常退出 ${lifetime.crashes} 次` : undefined}
            />
            <SummaryCell
              label="订阅标的"
              value={run ? run.subscriptionCount : "—"}
              sub={run ? `桥接客户端 ${run.clientCount}` : "暂无运行统计"}
            />
          </div>

          <div className="overview-split">
            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title">后台配置</h2>
              </div>
              <Form
                form={form}
                layout="vertical"
                initialValues={DEFAULT_REALTIME_DAEMON_CONFIG}
                onFinish={(values) => void saveConfig(values)}
                onValuesChange={() => {
                  formDirtyRef.current = true;
                }}
              >
                <Form.Item
                  label="启用守护进程"
                  name="enabled"
                  valuePropName="checked"
                  extra="关闭后保存将立即停止进程，服务重启后也不会自动拉起。"
                >
                  <Switch checkedChildren="启用" unCheckedChildren="停用" />
                </Form.Item>
                <Form.Item
                  label="轮询间隔（秒）"
                  name="pollIntervalSeconds"
                  rules={[
                    { required: true, message: "请输入轮询间隔" },
                    { type: "number", min: 1, max: 60, message: "轮询间隔需在 1-60 秒之间" },
                  ]}
                >
                  <InputNumber min={1} max={60} step={1} style={{ width: 160 }} />
                </Form.Item>
                <Form.Item
                  label="仅交易时段轮询"
                  name="tradeSessionOnly"
                  valuePropName="checked"
                  extra="开启后仅在 A 股交易时段（周一至周五 9:30-11:30 / 13:00-15:00）拉取行情，非交易时段自动待机。"
                >
                  <Switch />
                </Form.Item>
                <Form.Item
                  label="异常自动重启"
                  name="autoRestart"
                  valuePropName="checked"
                  extra="进程异常退出或健康判断故障时按重启延迟自动拉起，连续崩溃超过 5 次会暂停。"
                >
                  <Switch />
                </Form.Item>
                <Form.Item
                  label="重启延迟（秒）"
                  name="restartDelaySeconds"
                  rules={[
                    { required: true, message: "请输入重启延迟" },
                    { type: "number", min: 1, max: 60, message: "重启延迟需在 1-60 秒之间" },
                  ]}
                >
                  <InputNumber min={1} max={60} step={1} style={{ width: 160 }} />
                </Form.Item>
                <Form.Item
                  label="用户名"
                  name="proxyUsername"
                  rules={[{ max: 200, message: "代理用户名长度不能超过 200" }]}
                  extra={
                    <>
                      代理服务需要认证时填写；不需要认证请留空。留空代理服务器 URL
                      时表示继承{" "}
                      <Link href="/admin/network">网络代理</Link>{" "}
                      中的全局外部代理或服务端环境变量。
                    </>
                  }
                >
                  <Input placeholder="例如 user" allowClear autoComplete="off" />
                </Form.Item>
                <Form.Item
                  label="密码"
                  name="proxyPassword"
                  dependencies={["proxyUsername"]}
                  rules={[
                    { max: 300, message: "代理密码长度不能超过 300" },
                    ({ getFieldValue }) => ({
                      validator(_rule, value: unknown) {
                        const password = typeof value === "string" ? value : "";
                        const username = String(getFieldValue("proxyUsername") ?? "").trim();
                        if (password.length > 0 && username.length === 0) {
                          return Promise.reject(new Error("填写代理密码时必须同时填写用户名"));
                        }
                        return Promise.resolve();
                      },
                    }),
                  ]}
                  extra="仅使用用户名认证（无密码）时这里留空即可。"
                >
                  <Input.Password placeholder="代理密码，可留空" autoComplete="new-password" />
                </Form.Item>
                <Form.Item
                  label="代理服务器 URL"
                  name="proxyUrl"
                  rules={[{ max: 300, message: "代理地址长度不能超过 300" }]}
                  extra={
                    <>
                      格式为 http / https / socks4 / socks5 加主机端口；填写后以
                      STOCK_PROXY_URL 注入守护进程并优先生效，修改后会自动重启进程。
                    </>
                  }
                >
                  <Input
                    placeholder="例如 http://127.0.0.1:10808 或 socks5://127.0.0.1:1080"
                    allowClear
                    autoComplete="off"
                  />
                </Form.Item>
                <Space wrap>
                  <Button
                    type="primary"
                    htmlType="submit"
                    loading={saving}
                    disabled={actionLoading !== null}
                  >
                    保存配置
                  </Button>
                  <Button
                    htmlType="button"
                    disabled={saving || actionLoading !== null}
                    onClick={() => {
                      formDirtyRef.current = false;
                      appliedKeyRef.current = configKey(status.config);
                      form.setFieldsValue(status.config);
                    }}
                  >
                    重置为已保存
                  </Button>
                </Space>
                <p className="panel-hint">
                  轮询间隔与交易时段开关由守护进程下一轮询周期自动读取生效；代理修改会立即重启守护进程。
                </p>
              </Form>
            </section>

            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title">运行状态</h2>
              </div>
              <dl className="data-specs">
                <SpecRow label="进程状态">
                  {PROCESS_STATE_LABEL[status.process.state]}
                  {status.process.pid ? ` · PID ${status.process.pid}` : ""}
                </SpecRow>
                <SpecRow label="当前运行时长">
                  {formatDuration(status.process.uptimeSeconds)}
                </SpecRow>
                <SpecRow label="桥接连接">
                  {status.bridge.connected ? "已连接" : "未连接"}
                  <span className="muted"> · {status.bridge.url}</span>
                </SpecRow>
                <SpecRow label="出网代理">
                  {daemonOverrideDisplay ? (
                    <>
                      <code>{daemonOverrideDisplay}</code>
                      <span className="muted">（守护进程独立覆盖）</span>
                    </>
                  ) : (
                    <span className="muted">继承全局外部代理 / 服务端环境</span>
                  )}
                </SpecRow>
                <SpecRow label="交易时段">
                  {status.trading ? "交易时段" : "非交易时段"}
                </SpecRow>
                <SpecRow label="最近轮询">{formatTime(run?.lastPollAt ?? null)}</SpecRow>
                <SpecRow label="最近成功">{formatTime(run?.lastSuccessAt ?? null)}</SpecRow>
                <SpecRow label="最近推送">{formatTime(run?.lastUpdateAt ?? null)}</SpecRow>
                <SpecRow label="连续失败">
                  {run ? `${run.consecutiveFailures} 次` : "—"}
                </SpecRow>
                <SpecRow label="最近错误">
                  {run?.lastError
                    ? `${run.lastError}${run.lastErrorAt ? `（${formatTime(run.lastErrorAt)}）` : ""}`
                    : "无"}
                </SpecRow>
                <SpecRow label="最近退出">
                  {status.process.lastExitAt
                    ? `code=${status.process.lastExitCode ?? "null"} · signal=${status.process.lastExitSignal ?? "null"} · ${formatTime(status.process.lastExitAt)}`
                    : "无"}
                </SpecRow>
              </dl>
            </section>
          </div>

          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">
                进程日志
                <span className="panel-count">最近 {status.process.logTail.length} 行</span>
              </h2>
            </div>
            {status.process.logTail.length > 0 ? (
              <pre className="log-view">{status.process.logTail.join("\n")}</pre>
            ) : (
              <div className="panel-hint">暂无日志输出</div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
