"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Card, Form, Space, Steps, Typography } from "antd";
import { CloseCircleOutlined } from "@ant-design/icons";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";
import type { InitAction, InitWizardState } from "@/lib/init-wizard";
import {
  AdminPanel,
  DatabasePanel,
  FinishPanel,
  JobLogCard,
  PythonPanel,
  SeedsPanel,
} from "./InitStepPanels";

const POLL_FAST_MS = 2000;
const POLL_SLOW_MS = 6000;

type StepKey = "database" | "python" | "admin" | "seeds";

const STEP_META: { key: StepKey; title: string; description: string }[] = [
  { key: "database", title: "数据库连接", description: "写入连接串并建表" },
  { key: "python", title: "Python 环境", description: "虚拟环境与依赖" },
  { key: "admin", title: "管理员账号", description: "创建登录账号" },
  { key: "seeds", title: "数据播种", description: "角色、因子、股票池等" },
];

/** 「完成」页的下标（四步之后）。 */
const FINISH_STEP = STEP_META.length;

/** 某一步完成后该翻到哪一页：优先从它之后找第一个未完成步骤，否则全局第一个未完成步骤，全完成则到「完成」页。 */
function nextStepAfter(steps: InitWizardState["steps"], fromIndex: number): number {
  const after = STEP_META.findIndex((meta, index) => index > fromIndex && !steps[meta.key].done);
  if (after !== -1) return after;
  const firstOpen = STEP_META.findIndex((meta) => !steps[meta.key].done);
  return firstOpen === -1 ? FINISH_STEP : firstOpen;
}

async function readJson<T>(res: Response): Promise<T | null> {
  try {
    return (await res.json()) as T;
  } catch (err) {
    console.warn("[init] API 返回的不是 JSON：", err);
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

export function InitWizard() {
  const [state, setState] = useState<InitWizardState | null>(null);
  // 轮询/拉取失败与「提交动作失败」分开存：轮询成功不应把刚弹出的动作错误冲掉。
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState<InitAction | null>(null);
  // 当前显示的分页：null = 跟随「第一个未完成步骤」自动定位。
  const [manualStep, setManualStep] = useState<number | null>(null);
  const [databaseForm] = Form.useForm<{ databaseUrl: string }>();
  const [adminForm] = Form.useForm<{
    username: string;
    password: string;
    confirm: string;
    displayName?: string;
  }>();

  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const prevStepsRef = useRef<InitWizardState["steps"] | null>(null);
  const activeStepRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    try {
      const res = await fetch("/api/init", { cache: "no-store" });
      if (res.status === 403) {
        if (mountedRef.current) setForbidden(true);
        return;
      }
      const payload = await readJson<InitWizardState & { error?: string }>(res);
      if (!res.ok || !payload?.steps) {
        throw new Error(readErrorText(payload, res.status, "加载初始化状态"));
      }
      if (!mountedRef.current || seq !== requestSeqRef.current) return;

      // 某一步刚完成、且用户正停在这一步 → 自动翻到下一页。
      const prevSteps = prevStepsRef.current;
      prevStepsRef.current = payload.steps;
      if (prevSteps) {
        const justDone = STEP_META.findIndex(
          (meta) => !prevSteps[meta.key].done && payload.steps[meta.key].done,
        );
        if (justDone !== -1 && activeStepRef.current === justDone) {
          // 目标步骤可能早已完成（如 Python 环境本机已就绪），直接跳到下一个真正待完成的步骤。
          setManualStep(nextStepAfter(payload.steps, justDone));
        }
      }

      setState(payload);
      setLoadError(null);
    } catch (err) {
      console.error("[init] load failed:", err);
      if (mountedRef.current && seq === requestSeqRef.current) {
        setLoadError(err instanceof Error ? err.message : "加载初始化状态失败");
      }
    } finally {
      if (mountedRef.current && seq === requestSeqRef.current) setLoading(false);
    }
  }, []);

  const busy = Boolean(state?.job.running) || Boolean(state?.seedsProgress.running);

  useEffect(() => {
    mountedRef.current = true;
    void load();
    const interval = busy ? POLL_FAST_MS : POLL_SLOW_MS;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, interval);
    return () => {
      mountedRef.current = false;
      clearInterval(timer);
    };
  }, [load, busy]);

  const start = useCallback(
    async (action: InitAction, extra: Record<string, unknown> = {}) => {
      setStarting(action);
      setActionError(null);
      try {
        const res = await fetch("/api/init", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, ...extra }),
        });
        const payload = await readJson<{ job?: unknown; error?: string }>(res);
        if (!res.ok) throw new Error(readErrorText(payload, res.status, "启动任务"));
        await load();
      } catch (err) {
        console.error("[init] start failed:", err);
        if (mountedRef.current) {
          setActionError(err instanceof Error ? err.message : "启动任务失败");
        }
      } finally {
        if (mountedRef.current) setStarting(null);
      }
    },
    [load],
  );

  // 第一个未完成的步骤（全部完成则为「完成」页）。
  const autoStep = useMemo(() => {
    if (!state) return 0;
    const index = STEP_META.findIndex((meta) => !state.steps[meta.key].done);
    return index === -1 ? FINISH_STEP : index;
  }, [state]);

  const step = manualStep ?? autoStep;
  activeStepRef.current = step;

  /** 能否跳到某一页：只能回看已完成步骤 / 当前待完成步骤；「完成」页需数据库与管理员就绪。 */
  const canVisit = useCallback(
    (index: number): boolean => {
      if (!state) return index === 0;
      if (index <= autoStep) return true;
      if (index === FINISH_STEP) {
        return Boolean(state.steps.database.done && state.steps.admin.done);
      }
      return false;
    },
    [state, autoStep],
  );

  const goTo = useCallback(
    (index: number) => {
      if (index < 0 || index > FINISH_STEP) return;
      if (!canVisit(index)) return;
      setManualStep(index);
    },
    [canVisit],
  );

  // 初始化完成（/api/init 返回 403）后自动跳登录页，无需手动点按钮。
  useEffect(() => {
    if (!forbidden) return;
    const timer = setTimeout(() => {
      window.location.assign("/login");
    }, 1500);
    return () => clearTimeout(timer);
  }, [forbidden]);

  const job = state?.job ?? null;
  const jobError = job && !job.running && job.exitCode === 1 ? job.error : null;
  const failedAction = jobError ? job?.action ?? null : null;

  const error = actionError ?? loadError;

  const currentDone = state ? Boolean(state.steps[STEP_META[Math.min(step, STEP_META.length - 1)].key].done) : false;
  const nextDisabled = (() => {
    if (!state) return true;
    if (step >= FINISH_STEP) return true;
    if (currentDone) return false;
    // 数据播种是可选项：数据库与管理员就绪即可进入「完成」页。
    if (step === 3) return !(state.steps.database.done && state.steps.admin.done);
    return true;
  })();

  if (forbidden) {
    return (
      <div style={{ padding: 24, maxWidth: 720, margin: "0 auto" }}>
        <Alert
          type="success"
          showIcon
          message="站点已完成初始化"
          description="初始化向导已封禁。正在跳转到登录页，请使用刚创建的管理员账号登录。"
          action={
            <Button type="primary" onClick={() => window.location.assign("/login")}>
              去登录
            </Button>
          }
        />
      </div>
    );
  }

  const panelProps = {
    state,
    job,
    starting,
    busy,
    onStart: (action: InitAction, extra?: Record<string, unknown>) => void start(action, extra),
    onReload: () => void load(),
    loading,
  };

  return (
    <div style={{ padding: 24, maxWidth: 980, margin: "0 auto" }}>
      <Typography.Title level={3} style={{ marginTop: 0 }}>
        站点初始化向导
      </Typography.Title>
      <Typography.Paragraph type="secondary">
        全站已熔断到本页面。按步骤逐页完成，<b>不需要 SSH、也不需要重启服务</b>；
        耗时操作在后台执行，页面可以随时关闭，回来会继续显示进度。
      </Typography.Paragraph>

      {error ? (
        <Alert
          type="error"
          showIcon
          message="操作失败"
          description={error}
          style={{ marginBottom: 16 }}
          closable
          onClose={() => {
            setActionError(null);
            setLoadError(null);
          }}
        />
      ) : null}

      <Card size="small" style={{ marginBottom: 16 }}>
        <Steps
          size="small"
          current={step}
          onChange={(value) => goTo(value)}
          items={[
            ...STEP_META.map((meta, index) => ({
              title: meta.title,
              description: meta.description,
              disabled: !canVisit(index),
            })),
            {
              title: "完成",
              description: "解除熔断并进入登录页",
              disabled: !canVisit(FINISH_STEP),
            },
          ]}
        />
      </Card>

      {/* 当前分页：一次只显示一个步骤的输入操作 */}
      {step === 0 ? <DatabasePanel {...panelProps} form={databaseForm} /> : null}
      {step === 1 ? <PythonPanel {...panelProps} /> : null}
      {step === 2 ? <AdminPanel {...panelProps} form={adminForm} /> : null}
      {step === 3 ? <SeedsPanel {...panelProps} /> : null}
      {step === FINISH_STEP ? <FinishPanel {...panelProps} /> : null}

      <JobLogCard job={job} jobError={jobError} failedAction={failedAction} />

      <Card size="small" style={{ marginTop: 16 }}>
        <Space style={{ width: "100%", justifyContent: "space-between" }}>
          <Button onClick={() => goTo(step - 1)} disabled={step === 0}>
            上一步
          </Button>
          <Typography.Text type="secondary">
            第 {step + 1} / {FINISH_STEP + 1} 步
          </Typography.Text>
          {step < FINISH_STEP ? (
            <Button type="primary" onClick={() => goTo(step + 1)} disabled={nextDisabled}>
              下一步
            </Button>
          ) : (
            <span />
          )}
        </Space>
      </Card>

      <Typography.Paragraph type="secondary" style={{ marginTop: 16 }}>
        <CloseCircleOutlined style={{ marginInlineEnd: 6 }} />
        初始化完成前本页面不限制访问来源：任何能访问本端口的人都能写 .env、装依赖、创建管理员。
        请在受控网络（内网 / VPN / 安全组白名单）内完成首次部署。
      </Typography.Paragraph>
    </div>
  );
}
