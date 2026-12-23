"use client";
import {
  Alert,
  Button,
  Card,
  Form,
  Input,
  Progress,
  Space,
  Tag,
  Typography,
} from "antd";
import type { FormInstance } from "antd";
import {
  CheckCircleOutlined,
  ExclamationCircleOutlined,
  LoadingOutlined,
  ReloadOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import type { InitAction, InitJobState, InitWizardState } from "@/lib/init-wizard";
import type { SeedStepResult } from "@/lib/init-seed-types";

export const ACTION_HINTS: Partial<Record<InitAction, string>> = {
  database:
    "确认 MySQL 已启动、库已创建、账号有权限；云端还要放行 3306。库不存在时先执行：CREATE DATABASE stock_platform DEFAULT CHARSET utf8mb4;",
  pythonVenv: "需要系统 Python 3.10+ 与 venv 模块（Ubuntu：sudo apt install -y python3 python3-venv）。",
  pythonPip:
    "依赖安装失败通常是网络问题。服务器无法访问 PyPI 时，可先配置镜像后重试；清单固定为 scripts/requirements.txt。",
  pythonWriteBin: "先完成虚拟环境与依赖安装，再写入 PYTHON_BIN。",
  pythonAll: "先确认系统 Python 可用（python3 -V），再重试；也可分步执行定位问题。",
  admin: "用户名需 3–32 位字母/数字/下划线，密码至少 8 位且不能与用户名相同。",
  seeds: "播种失败通常是数据文件缺失或磁盘不足；查看下方步骤明细里的具体错误，修复后重新播种（已完成步骤会自动跳过）。",
  finish: "需要先完成「数据库连接」与「管理员账号」两步。",
};

export interface StepPanelProps {
  state: InitWizardState | null;
  job: InitJobState | null;
  starting: InitAction | null;
  busy: boolean;
  onStart: (action: InitAction, extra?: Record<string, unknown>) => void;
  onReload: () => void;
  loading: boolean;
}

function StatusTag({ done, running }: { done: boolean; running: boolean }) {
  if (running) {
    return (
      <Tag icon={<LoadingOutlined />} color="processing">
        进行中
      </Tag>
    );
  }
  return done ? (
    <Tag icon={<CheckCircleOutlined />} color="success">
      已完成
    </Tag>
  ) : (
    <Tag icon={<ExclamationCircleOutlined />} color="warning">
      待完成
    </Tag>
  );
}

function SeedStepRow({ step }: { step: SeedStepResult }) {
  const color = step.status === "error" ? "error" : step.status === "skipped" ? "default" : "success";
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
      <Tag color={color} style={{ marginInlineEnd: 0 }}>
        {step.status === "error" ? "失败" : step.status === "skipped" ? "跳过" : "完成"}
      </Tag>
      <span style={{ fontWeight: 500 }}>{step.title}</span>
      <span style={{ color: "rgba(0,0,0,0.65)" }}>
        {step.error
          ? step.error
          : `新增 ${step.inserted} / 更新 ${step.updated} / 跳过 ${step.skipped}（${step.durationMs}ms）`}
      </span>
    </div>
  );
}

export function DatabasePanel({
  state,
  job,
  starting,
  busy,
  onStart,
  form,
}: StepPanelProps & { form: FormInstance<{ databaseUrl: string }> }) {
  const running = job?.running === true && job.action === "database";
  return (
    <Card
      title="第一步：数据库连接"
      extra={<StatusTag done={Boolean(state?.steps.database.done)} running={running} />}
    >
      {state?.steps.database.done ? (
        <Alert type="success" showIcon message="数据库已就绪" description={state.steps.database.detail} />
      ) : (
        <>
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 12 }}
            message={state?.steps.database.detail ?? "正在检查…"}
            description={state?.steps.database.hint}
          />
          <Form
            form={form}
            layout="vertical"
            onFinish={(values) => onStart("database", { databaseUrl: values.databaseUrl })}
          >
            <Form.Item
              label="MySQL 连接串"
              name="databaseUrl"
              rules={[
                { required: true, message: "请输入连接串" },
                { pattern: /^mysql:\/\/.+/i, message: "必须以 mysql:// 开头" },
              ]}
              extra="示例：mysql://stock:你的密码@127.0.0.1:3306/stock_platform（库需已创建；密码含 @ : / 时需 URL 编码）"
            >
              <Input placeholder="mysql://<用户>:<密码>@127.0.0.1:3306/<库名>" autoComplete="off" />
            </Form.Item>
            <Button type="primary" htmlType="submit" loading={starting === "database"} disabled={busy}>
              连接并建表
            </Button>
          </Form>
        </>
      )}
    </Card>
  );
}

export function PythonPanel({
  state,
  job,
  starting,
  busy,
  onStart,
  onReload,
  loading,
}: StepPanelProps) {
  const running = job?.running === true && Boolean(job.action?.startsWith("python"));
  return (
    <Card
      title="第二步：Python 环境"
      extra={<StatusTag done={Boolean(state?.steps.python.done)} running={running} />}
    >
      {state?.steps.python.done ? (
        <Alert type="success" showIcon message="Python 环境已就绪" description={state.steps.python.detail} />
      ) : (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message={state?.steps.python.detail ?? "正在检查…"}
          description={state?.steps.python.hint}
        />
      )}
      <Space wrap style={{ marginTop: 12 }}>
        <Button
          type={state?.steps.python.done ? "default" : "primary"}
          icon={<ThunderboltOutlined />}
          loading={starting === "pythonAll"}
          disabled={busy}
          onClick={() => onStart("pythonAll")}
        >
          一键准备（虚拟环境 + 依赖 + 配置）
        </Button>
        <Button loading={starting === "pythonVenv"} disabled={busy} onClick={() => onStart("pythonVenv")}>
          只建虚拟环境
        </Button>
        <Button loading={starting === "pythonPip"} disabled={busy} onClick={() => onStart("pythonPip")}>
          只装依赖
        </Button>
        <Button
          loading={starting === "pythonWriteBin"}
          disabled={busy}
          onClick={() => onStart("pythonWriteBin")}
        >
          只写入 PYTHON_BIN
        </Button>
        <Button icon={<ReloadOutlined />} onClick={onReload} loading={loading}>
          重新检查
        </Button>
      </Space>
      <Typography.Paragraph type="secondary" style={{ marginTop: 12, marginBottom: 0 }}>
        依赖清单固定为包内 <code>scripts/requirements.txt</code>，不接受自定义包名或地址；
        安装可能耗时数分钟，全程后台执行。
      </Typography.Paragraph>
    </Card>
  );
}

export function AdminPanel({
  state,
  job,
  starting,
  busy,
  onStart,
  form,
}: StepPanelProps & {
  form: FormInstance<{ username: string; password: string; confirm: string; displayName?: string }>;
}) {
  const running = job?.running === true && job.action === "admin";
  return (
    <Card
      title="第三步：管理员账号"
      extra={<StatusTag done={Boolean(state?.steps.admin.done)} running={running} />}
    >
      {state?.steps.admin.done ? (
        <Alert type="success" showIcon message="管理员已就绪" description={state.steps.admin.detail} />
      ) : (
        <>
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 12 }}
            message={state?.steps.admin.detail ?? "正在检查…"}
            description={state?.steps.admin.hint}
          />
          <Form
            form={form}
            layout="vertical"
            initialValues={{ username: "admin", displayName: "系统管理员" }}
            onFinish={(values) =>
              onStart("admin", {
                admin: {
                  username: values.username,
                  password: values.password,
                  displayName: values.displayName,
                },
              })
            }
          >
            <Form.Item
              label="用户名"
              name="username"
              rules={[
                { required: true, message: "请输入用户名" },
                { pattern: /^[A-Za-z0-9_.-]{3,32}$/, message: "3–32 位字母、数字、下划线、点或连字符" },
              ]}
            >
              <Input autoComplete="off" />
            </Form.Item>
            <Form.Item label="显示名（可选）" name="displayName">
              <Input autoComplete="off" />
            </Form.Item>
            <Form.Item
              label="密码"
              name="password"
              rules={[{ required: true, message: "请输入密码" }, { min: 8, message: "至少 8 位" }]}
            >
              <Input.Password autoComplete="new-password" />
            </Form.Item>
            <Form.Item
              label="确认密码"
              name="confirm"
              dependencies={["password"]}
              rules={[
                { required: true, message: "请再次输入密码" },
                ({ getFieldValue }) => ({
                  validator(_rule, value: string) {
                    if (!value || getFieldValue("password") === value) return Promise.resolve();
                    return Promise.reject(new Error("两次输入的密码不一致"));
                  },
                }),
              ]}
            >
              <Input.Password autoComplete="new-password" />
            </Form.Item>
            <Button type="primary" htmlType="submit" loading={starting === "admin"} disabled={busy}>
              创建管理员
            </Button>
          </Form>
        </>
      )}
      <Typography.Paragraph type="warning" style={{ marginTop: 12, marginBottom: 0 }}>
        创建后会停用内置的 <code>admin</code> / <code>viewer</code> 默认账号（口令公开）。
        用户名填 <code>admin</code> 时直接覆盖它的口令。
      </Typography.Paragraph>
    </Card>
  );
}

export function SeedsPanel({ state, starting, busy, onStart }: StepPanelProps) {
  return (
    <Card
      title="第四步：数据播种"
      extra={
        <StatusTag
          done={Boolean(state?.steps.seeds.done)}
          running={state?.seedsProgress.running === true}
        />
      }
    >
      <Alert
        type={state?.steps.seeds.done ? "success" : "info"}
        showIcon
        style={{ marginBottom: 12 }}
        message={state?.steps.seeds.detail ?? "正在检查…"}
        description={state?.steps.seeds.hint}
      />
      <Space wrap>
        <Button
          type={state?.steps.seeds.done ? "default" : "primary"}
          loading={starting === "seeds"}
          disabled={busy || !state?.steps.database.done}
          onClick={() => onStart("seeds")}
        >
          {state?.seedsLastRun ? "重新播种（自动跳过已完成）" : "开始播种"}
        </Button>
      </Space>
      {!state?.steps.database.done ? (
        <Typography.Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
          需要先完成第一步（数据库连接与建表）。
        </Typography.Paragraph>
      ) : null}

      {state?.seedsProgress.running ? (
        <div style={{ marginTop: 12 }}>
          <Progress
            percent={Math.round(
              (state.seedsProgress.completedSteps.length / Math.max(1, state.seedSteps.length)) * 100,
            )}
            status="active"
          />
          <Typography.Text type="secondary">
            正在执行：{state.seedSteps.find((s) => s.id === state.seedsProgress.currentStepId)?.title ?? "准备中"}
          </Typography.Text>
        </div>
      ) : null}

      <div style={{ marginTop: 12 }}>
        <Typography.Text strong>播种步骤</Typography.Text>
        <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
          {(state?.seedsLastRun?.steps ?? state?.seedsProgress.completedSteps ?? []).map((step) => (
            <SeedStepRow key={step.id} step={step} />
          ))}
          {state && !state.seedsLastRun && state.seedsProgress.completedSteps.length === 0
            ? state.seedSteps.map((step) => (
                <div key={step.id} style={{ color: "rgba(0,0,0,0.45)" }}>
                  · {step.title}：{step.description}
                </div>
              ))
            : null}
        </div>
      </div>
    </Card>
  );
}

export function FinishPanel({ state, starting, busy, onStart }: StepPanelProps) {
  return (
    <Card title="完成初始化">
      <Typography.Paragraph style={{ marginBottom: 12 }}>
        点击后会解除全站熔断、封禁本页面并启动后台任务调度，然后跳到登录页。
        数据播种可以稍后在「管理配置 → 数据初始化」里补做。
      </Typography.Paragraph>
      <Button
        type="primary"
        size="large"
        loading={starting === "finish"}
        disabled={busy || !state?.steps.database.done || !state?.steps.admin.done}
        onClick={() => onStart("finish")}
      >
        完成初始化并进入登录页
      </Button>
      {!state?.steps.database.done || !state?.steps.admin.done ? (
        <Typography.Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
          需要先完成「数据库连接」与「管理员账号」。
        </Typography.Paragraph>
      ) : null}
    </Card>
  );
}

export function JobLogCard({
  job,
  jobError,
  failedAction,
}: {
  job: InitJobState | null;
  jobError: string | null;
  failedAction: InitAction | null;
}) {
  if (!job || job.logs.length === 0) return null;
  return (
    <Card title="任务日志" style={{ marginTop: 16 }}>
      {jobError ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 12 }}
          message="任务失败"
          description={
            <>
              <div>{jobError}</div>
              {failedAction && ACTION_HINTS[failedAction] ? (
                <div style={{ marginTop: 6 }}>处理建议：{ACTION_HINTS[failedAction]}</div>
              ) : null}
            </>
          }
        />
      ) : null}
      <pre
        style={{
          margin: 0,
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
        {job.logs.join("\n")}
      </pre>
    </Card>
  );
}
