"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { App, Alert, Button, Card, Form, Input, Space, Steps, Tag, Typography } from "antd";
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
    console.warn("[init] API returned non-JSON response:", err);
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

export function InitWizard() {
  const { message } = App.useApp();
  const [form] = Form.useForm<{ databaseUrl: string }>();
  const [status, setStatus] = useState<EnvStatus | null>(null);
  const [job, setJob] = useState<EnvJobState | null>(null);
  const [databaseUrlWritten, setDatabaseUrlWritten] = useState(false);
  const [loading, setLoading] = useState(false);
  const [starting, setStarting] = useState<EnvAction | null>(null);
  const [error, setError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    try {
      const res = await fetch("/api/init", { cache: "no-store" });
      const payload = await readJson<EnvStatusResponse & { error?: string }>(res);
      if (!res.ok || !payload?.status) {
        throw new Error(readErrorText(payload, res.status, "加载环境状态"));
      }
      if (!mountedRef.current || seq !== requestSeqRef.current) return;
      setStatus(payload.status);
      setJob(payload.job);
      setDatabaseUrlWritten(payload.init.databaseUrlWritten);
      setError(null);
    } catch (err) {
      console.error("[init] load failed:", err);
      if (mountedRef.current && seq === requestSeqRef.current) {
        setError(err instanceof Error ? err.message : "加载环境状态失败");
      }
    } finally {
      if (mountedRef.current && seq === requestSeqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    setLoading(true);
    void load();
    const tick = () => {
      if (document.visibilityState === "visible") void load();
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
    async (action: EnvAction, databaseUrl?: string) => {
      setStarting(action);
      try {
        const res = await fetch("/api/init", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(databaseUrl ? { action, databaseUrl } : { action }),
        });
        const payload = await readJson<{ job?: EnvJobState; error?: string }>(res);
        if (!res.ok) {
          throw new Error(readErrorText(payload, res.status, ACTION_LABELS[action]));
        }
        if (mountedRef.current) {
          if (payload?.job) setJob(payload.job);
          message.success(`${ACTION_LABELS[action]} 已在后台启动`);
        }
        void load();
      } catch (err) {
        console.error("[init] start failed:", err);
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
  const hasDatabaseUrl = status?.items.find((item) => item.id === "databaseUrl")?.level === "ok";

  const stepIndex =
    !databaseUrlWritten && !hasDatabaseUrl ? 0 : databaseUrlWritten && !status?.ready ? 1 : 2;

  return (
    <div style={{ padding: 24, maxWidth: 960, margin: "0 auto" }}>
      <Typography.Title level={3} style={{ marginTop: 0 }}>
        站点初始化向导
      </Typography.Title>
      <Typography.Paragraph type="secondary">
        当前服务尚未配置数据库，因此无法登录 —— 全站请求已熔断到本页面，请在这里完成初始化。
        所有耗时操作都在后台执行，页面可以随时关闭。配置完成后重启服务即可进入正常模式
        （此时 <code>/init</code> 自动封禁）。
      </Typography.Paragraph>

      {error ? (
        <Alert type="error" showIcon message="加载失败" description={error} style={{ marginBottom: 16 }} />
      ) : null}

      <Card size="small" style={{ marginBottom: 16 }}>
        <Steps
          size="small"
          current={stepIndex}
          items={[{ title: "数据库连接" }, { title: "Python 环境" }, { title: "重启并登录" }]}
        />
      </Card>

      <Card
        title="第一步：数据库连接"
        extra={
          <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading} disabled={running}>
            重新检查
          </Button>
        }
        style={{ marginBottom: 16 }}
      >
        {databaseUrlWritten || hasDatabaseUrl ? (
          <Alert
            type="success"
            showIcon
            message="DATABASE_URL 已写入 .env"
            description="请重启服务（npm run start:prod）让它生效。重启后 /init 自动封禁，用 admin/admin 登录（首次需先执行 npm run seed:if-empty）。"
          />
        ) : (
          <Form form={form} layout="vertical" onFinish={(values) => void start("databaseUrl", values.databaseUrl)}>
            <Form.Item
              label="MySQL 连接串"
              name="databaseUrl"
              rules={[
                { required: true, message: "请输入连接串" },
                { pattern: /^mysql:\/\/.+/i, message: "必须以 mysql:// 开头" },
              ]}
              extra="示例：mysql://stock:你的密码@127.0.0.1:3306/stock_platform（库需已创建）"
            >
              <Input placeholder="mysql://<用户>:<密码>@127.0.0.1:3306/<库名>" />
            </Form.Item>
            <Button type="primary" htmlType="submit" loading={starting === "databaseUrl"} disabled={running}>
              写入 .env
            </Button>
          </Form>
        )}
      </Card>

      <Card title="第二步：Python 环境（后台执行）" style={{ marginBottom: 16 }}>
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
          <Button loading={starting === "venv"} disabled={running} onClick={() => void start("venv")}>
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
        <Typography.Paragraph type="secondary" style={{ marginTop: 12, marginBottom: 0 }}>
          虚拟环境创建与依赖安装可能耗时数分钟，全程在后台运行；此处显示实时日志。
        </Typography.Paragraph>

        <div style={{ marginTop: 12 }}>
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

      <Card title="环境自检" style={{ marginBottom: 16 }}>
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

      <Card title="说明">
        <Typography.Paragraph style={{ marginBottom: 8 }}>
          1. 本向导只在「进程内没有 DATABASE_URL」时可用；未初始化时全站请求都会熔断到这里。
          配置生效并重启后 <code>/init</code> 与 <code>/api/init</code> 自动封禁，
          后续环境维护请用「管理配置 → 环境初始化」（需登录）。
        </Typography.Paragraph>
        <Typography.Paragraph style={{ marginBottom: 8 }}>
          2. 「安装依赖」固定使用包内 <code>scripts/requirements.txt</code>，不接受自定义包名或地址。
        </Typography.Paragraph>
        <Typography.Paragraph style={{ marginBottom: 8 }}>
          3. 不想用页面？可以在服务器上直接执行 <code>npm run setup</code>，效果相同。
        </Typography.Paragraph>
        <Typography.Paragraph type="warning" style={{ marginBottom: 0 }}>
          4. 初始化完成前本页不限制访问来源：任何能访问本端口的人都能写 .env、触发依赖安装。
          请在受控网络内完成首次部署，或先写好 .env 再对外开放端口。
        </Typography.Paragraph>
      </Card>
    </div>
  );
}
