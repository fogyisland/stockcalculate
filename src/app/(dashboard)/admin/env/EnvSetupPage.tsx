"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { App, Alert, Button, Card, Space, Tag, Typography } from "antd";
import {
  CheckCircleOutlined,
  CloseCircleOutlined,
  ExclamationCircleOutlined,
  ReloadOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";
import type {
  EnvAction,
  EnvCheckItem,
  EnvJobState,
  EnvStatus,
  EnvStatusResponse,
} from "@/lib/env-setup-types";

const POLL_INTERVAL_MS = 2000;

const ACTION_LABELS: Record<EnvAction, string> = {
  databaseUrl: "写入数据库连接",
  venv: "创建虚拟环境",
  pip: "安装依赖",
  writePythonBin: "写入 PYTHON_BIN",
  all: "一键准备（虚拟环境 + 依赖 + 写入配置）",
};

async function readJson<T>(res: Response): Promise<T | null> {
  try {
    return (await res.json()) as T;
  } catch (err) {
    console.warn("[admin/env] API returned non-JSON response:", err);
    return null;
  }
}

function readErrorText(payload: unknown, status: number, action: string): string {
  if (payload && typeof payload === "object" && "error" in payload) {
    const raw = (payload as { error?: unknown }).error;
    if (typeof raw === "string" && raw.trim()) {
      return apiErrorMessage(raw, httpStatusFallback(status, action));
    }
  }
  return httpStatusFallback(status, action);
}

function formatTime(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("zh-CN", { hour12: false });
}

function LevelTag({ level }: { level: EnvCheckItem["level"] }) {
  if (level === "ok") {
    return (
      <Tag icon={<CheckCircleOutlined />} color="success">
        正常
      </Tag>
    );
  }
  if (level === "warn") {
    return (
      <Tag icon={<ExclamationCircleOutlined />} color="warning">
        需关注
      </Tag>
    );
  }
  return (
    <Tag icon={<CloseCircleOutlined />} color="error">
      阻塞
    </Tag>
  );
}

export function EnvSetupPage() {
  const { message } = App.useApp();
  const [status, setStatus] = useState<EnvStatus | null>(null);
  const [job, setJob] = useState<EnvJobState | null>(null);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState<EnvAction | null>(null);
  const [error, setError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const runningRef = useRef(false);

  const load = useCallback(async (silent: boolean) => {
    const seq = ++requestSeqRef.current;
    if (!silent) setLoading(true);
    try {
      const res = await fetch("/api/admin/env", { cache: "no-store" });
      const payload = await readJson<EnvStatusResponse & { error?: string }>(res);
      if (!res.ok || !payload?.status) {
        throw new Error(readErrorText(payload, res.status, "加载环境状态"));
      }
      if (!mountedRef.current || seq !== requestSeqRef.current) return;
      setStatus(payload.status);
      setJob(payload.job);
      runningRef.current = payload.job.running;
      setError(null);
    } catch (err) {
      console.error("[admin/env] load failed:", err);
      if (mountedRef.current && seq === requestSeqRef.current) {
        setError(err instanceof Error ? err.message : "加载环境状态失败");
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
    // 任务在后台执行（venv / pip 可能耗时数分钟），页面只做轮询，不阻塞请求。
    const tick = () => {
      if (document.visibilityState === "visible") void load(true);
    };
    const timer = setInterval(tick, POLL_INTERVAL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      mountedRef.current = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [load]);

  const start = useCallback(
    async (action: EnvAction) => {
      setStarting(action);
      try {
        const res = await fetch("/api/admin/env", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action }),
        });
        const payload = await readJson<{ job?: EnvJobState; error?: string }>(res);
        if (!res.ok) {
          throw new Error(readErrorText(payload, res.status, ACTION_LABELS[action]));
        }
        if (mountedRef.current) {
          if (payload?.job) setJob(payload.job);
          message.success(`${ACTION_LABELS[action]} 已在后台启动`);
        }
        void load(true);
      } catch (err) {
        console.error("[admin/env] start failed:", err);
        if (mountedRef.current) {
          message.error(err instanceof Error ? err.message : "启动任务失败");
        }
      } finally {
        if (mountedRef.current) setStarting(null);
      }
    },
    [load, message],
  );

  const running = job?.running ?? false;

  return (
    <div style={{ padding: 24, maxWidth: 1080, margin: "0 auto" }}>
      <Typography.Title level={4} style={{ marginTop: 0 }}>
        环境初始化
      </Typography.Title>
      <Typography.Paragraph type="secondary">
        检查运行所需的数据库连接、Python 解释器与依赖。虚拟环境创建、依赖安装等耗时操作
        在后台执行，页面可随时关闭，进度会在下次打开时继续显示（服务重启后任务状态会清空）。
      </Typography.Paragraph>

      {error ? (
        <Alert
          type="error"
          showIcon
          message="加载失败"
          description={error}
          style={{ marginBottom: 16 }}
        />
      ) : null}

      {status?.restartRequired ? (
        <Alert
          type="warning"
          showIcon
          message="解释器配置与当前进程不一致"
          description={`当前进程仍使用 ${status.activePythonBin}，而 .env 已配置为 ${status.configuredPythonBin} —— 点一次「写入 PYTHON_BIN」即可热加载到当前进程（无需重启）；也可以重启 Node 进程。`}
          style={{ marginBottom: 16 }}
        />
      ) : null}

      <Card
        title="环境自检"
        extra={
          <Button
            icon={<ReloadOutlined />}
            onClick={() => void load(false)}
            loading={loading}
            disabled={running}
          >
            重新检查
          </Button>
        }
        style={{ marginBottom: 16 }}
      >
        {status ? (
          <>
            <Space direction="vertical" size={12} style={{ width: "100%" }}>
              {status.items.map((item) => (
                <div key={item.id}>
                  <Space align="start">
                    <LevelTag level={item.level} />
                    <div>
                      <div style={{ fontWeight: 500 }}>{item.title}</div>
                      <div style={{ color: "rgba(0,0,0,0.65)" }}>{item.detail}</div>
                      {item.hint ? (
                        <div style={{ color: "rgba(0,0,0,0.45)", fontSize: 12 }}>
                          处理建议：{item.hint}
                        </div>
                      ) : null}
                    </div>
                  </Space>
                </div>
              ))}
            </Space>
            <Typography.Paragraph type="secondary" style={{ marginTop: 16, marginBottom: 0 }}>
              检查时间：{formatTime(status.checkedAt)}　应用根：{status.appRoot}
            </Typography.Paragraph>
          </>
        ) : (
          <Typography.Text type="secondary">加载中…</Typography.Text>
        )}
      </Card>

      <Card title="后台任务" style={{ marginBottom: 16 }}>
        <Space wrap>
          <Button
            type="primary"
            icon={<ThunderboltOutlined />}
            loading={starting === "all"}
            disabled={running}
            onClick={() => void start("all")}
          >
            一键准备
          </Button>
          <Button
            loading={starting === "venv"}
            disabled={running}
            onClick={() => void start("venv")}
          >
            创建虚拟环境
          </Button>
          <Button loading={starting === "pip"} disabled={running} onClick={() => void start("pip")}>
            安装依赖
          </Button>
          <Button
            loading={starting === "writePythonBin"}
            disabled={running}
            onClick={() => void start("writePythonBin")}
          >
            写入 PYTHON_BIN
          </Button>
        </Space>

        <div style={{ marginTop: 16 }}>
          {job ? (
            <Space direction="vertical" size={4} style={{ width: "100%" }}>
              <div>
                状态：
                {job.running ? (
                  <Tag color="processing">执行中</Tag>
                ) : job.exitCode === 0 ? (
                  <Tag color="success">成功</Tag>
                ) : job.exitCode === null ? (
                  <Tag>空闲</Tag>
                ) : (
                  <Tag color="error">失败</Tag>
                )}
                {job.action ? `动作：${ACTION_LABELS[job.action]}` : null}
              </div>
              <div style={{ color: "rgba(0,0,0,0.65)" }}>
                开始：{formatTime(job.startedAt)}　结束：{formatTime(job.finishedAt)}
              </div>
              {job.error ? <Alert type="error" showIcon message={job.error} /> : null}
              <pre
                style={{
                  marginTop: 8,
                  maxHeight: 320,
                  overflow: "auto",
                  background: "rgba(0,0,0,0.04)",
                  padding: 12,
                  borderRadius: 6,
                  fontSize: 12,
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-all",
                }}
              >
                {job.logs.length > 0 ? job.logs.join("\n") : "（暂无输出）"}
              </pre>
            </Space>
          ) : (
            <Typography.Text type="secondary">暂无任务</Typography.Text>
          )}
        </div>
      </Card>

      <Card title="说明">
        <Typography.Paragraph style={{ marginBottom: 8 }}>
          1. <b>首次部署请用免登录向导 <code>/init</code></b>：四步（数据库连接 → Python 环境 →
          管理员账号 → 数据播种）全程页面内完成，不需要 SSH、也不需要重启服务。
          本页需要登录，因此只用于登录之后的日常维护。
        </Typography.Paragraph>
        <Typography.Paragraph style={{ marginBottom: 8 }}>
          2. 「安装依赖」固定使用包内 <code>scripts/requirements.txt</code>，不接受自定义包名或地址。
        </Typography.Paragraph>
        <Typography.Paragraph style={{ marginBottom: 0 }}>
          3. 写入 PYTHON_BIN 会同时热加载到当前进程（无需重启）；也可以在服务器上直接执行{" "}
          <code>npm run setup</code> 完成同样的准备（无需登录）。
        </Typography.Paragraph>
      </Card>
    </div>
  );
}
