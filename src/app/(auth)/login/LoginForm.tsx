"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Form, Input } from "antd";
import { LockOutlined, UserOutlined } from "@ant-design/icons";
import { BrandMark } from "@/components/BrandMark";

interface LoginValues {
  username: string;
  password: string;
}

function translateLoginError(raw: string): string {
  if (raw === "invalid credentials") return "用户名或密码错误，请重新输入";
  if (raw === "invalid request") return "请输入用户名和密码";
  return raw || "登录失败，请稍后重试";
}

export function LoginForm() {
  const router = useRouter();
  const [form] = Form.useForm<LoginValues>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const showDemoAccount = process.env.NODE_ENV !== "production";

  async function onFinish(values: LoginValues) {
    if (loading) return;
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values)
      });
      const data: { error?: string } = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(translateLoginError(data.error ?? ""));
        return;
      }
      router.replace("/dashboard");
      router.refresh();
    } catch (err) {
      console.error("login request failed:", err);
      setError("无法连接服务器，请确认服务已启动后重试");
    } finally {
      setLoading(false);
    }
  }

  function fillDemoAccount() {
    form.setFieldsValue({ username: "admin", password: "admin" });
    setError(null);
  }

  return (
    <main className="login-page">
      <aside className="login-brand">
        <div className="login-brand-top">
          <BrandMark size={36} tone="light" />
          <span>
            A 股数据平台
            <small>量化研究终端</small>
          </span>
        </div>
        <div className="login-brand-main">
          <h1 className="login-brand-title">
            研究，
            <br />
            从一份干净的数据开始。
          </h1>
          <p className="login-brand-lead">
            行情、因子、回测与预测放在同一处。登录后即可查看最新数据覆盖、采集任务与研究结果。
          </p>
        </div>
        <ul className="login-brand-points">
          <li>
            <span>01</span>
            日线与复权因子按日增量更新，覆盖沪深北 4,929 只 A 股标的
          </li>
          <li>
            <span>02</span>
            选股、因子分析、回测与预测管理在同一工作台完成
          </li>
          <li>
            <span>03</span>
            数据与模型保存在本地，列式引擎直接查询
          </li>
        </ul>
        <div className="login-brand-foot">本地部署 · 数据仅供研究使用</div>
      </aside>

      <section className="login-panel">
        <div className="login-form-wrap">
          <div className="login-mobile-brand">
            <BrandMark size={32} />
            <span>A 股数据平台</span>
          </div>
          <h2 className="login-title">登录工作台</h2>
          <p className="login-subtitle">使用平台账号继续，账号由管理员分配。</p>

          {error && <Alert type="error" showIcon message={error} className="login-error" />}

          <Form<LoginValues>
            form={form}
            layout="vertical"
            className="login-form"
            onFinish={onFinish}
            onValuesChange={() => {
              if (error) setError(null);
            }}
            autoComplete="off"
            requiredMark={false}
          >
            <Form.Item
              label="用户名"
              name="username"
              rules={[{ required: true, message: "请输入用户名" }]}
            >
              <Input
                prefix={<UserOutlined />}
                placeholder="请输入用户名"
                size="large"
                autoComplete="username"
                autoFocus
              />
            </Form.Item>
            <Form.Item
              label="密码"
              name="password"
              rules={[{ required: true, message: "请输入密码" }]}
            >
              <Input.Password
                prefix={<LockOutlined />}
                placeholder="请输入密码"
                size="large"
                autoComplete="current-password"
              />
            </Form.Item>
            <Form.Item>
              <Button
                type="primary"
                htmlType="submit"
                loading={loading}
                size="large"
                block
                className="login-submit"
              >
                {loading ? "正在登录…" : "登录"}
              </Button>
            </Form.Item>
          </Form>

          {showDemoAccount ? (
            <div className="login-demo">
              <span>
                初始账号
                <code>admin</code>
                <code>admin</code>
              </span>
              <Button type="link" size="small" onClick={fillDemoAccount}>
                填入
              </Button>
            </div>
          ) : null}
        </div>
      </section>
    </main>
  );
}
