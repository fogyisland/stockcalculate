"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  Card, Col, Descriptions, Form, Input, Row, Space, Typography, message
} from "antd";
import type { AuthUser } from "@/types/auth";

interface Props { user: AuthUser }

export function MePage({ user }: Props) {
  const router = useRouter();
  const [profileForm] = Form.useForm<{ displayName?: string; email?: string }>();
  const [pwForm] = Form.useForm<{ currentPassword: string; newPassword: string; confirm: string }>();
  const [savingProfile, setSavingProfile] = useState(false);
  const [savingPw, setSavingPw] = useState(false);

  async function saveProfile() {
    const v = await profileForm.validateFields().catch(() => null);
    if (!v) return;
    setSavingProfile(true);
    try {
      const r = await fetch("/api/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName: v.displayName ?? null, email: v.email ?? null })
      });
      if (!r.ok) {
        const e = (await r.json().catch(() => ({}))) as { error?: string };
        message.error(e.error ?? "保存失败");
        return;
      }
      message.success("资料已保存");
      router.refresh();
    } finally {
      setSavingProfile(false);
    }
  }

  async function changePassword() {
    const v = await pwForm.validateFields().catch(() => null);
    if (!v) return;
    if (v.newPassword !== v.confirm) {
      message.error("新密码两次输入不一致");
      return;
    }
    setSavingPw(true);
    try {
      const r = await fetch("/api/auth/me/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword: v.currentPassword, newPassword: v.newPassword })
      });
      if (!r.ok) {
        const e = (await r.json().catch(() => ({}))) as { error?: string };
        message.error(e.error ?? "修改失败");
        return;
      }
      message.success("密码已修改，请重新登录");
      pwForm.resetFields();
      setTimeout(() => router.push("/login"), 1500);
    } finally {
      setSavingPw(false);
    }
  }

  return (
    <Space direction="vertical" style={{ width: "100%" }} size="middle">
      <Typography.Title level={3} style={{ margin: 0 }}>个人资料</Typography.Title>

      <Card size="small" title="账户信息">
        <Descriptions column={1} size="small">
          <Descriptions.Item label="用户名">{user.username}</Descriptions.Item>
          <Descriptions.Item label="displayName">{user.displayName ?? "—"}</Descriptions.Item>
          <Descriptions.Item label="email">{user.email ?? "—"}</Descriptions.Item>
          <Descriptions.Item label="角色">
            <Space size={4}>
              {user.roles.map(r => (
                <span key={r} style={{ background: "#e6f4ff", color: "#1677ff", padding: "2px 8px", borderRadius: 4 }}>{r}</span>
              ))}
            </Space>
          </Descriptions.Item>
          <Descriptions.Item label="创建时间">
            {new Date(user.createdAt).toLocaleString("zh-CN")}
          </Descriptions.Item>
        </Descriptions>
      </Card>

      <Row gutter={16}>
        <Col xs={24} md={12}>
          <Card size="small" title="基本资料">
            <Form
              form={profileForm}
              layout="vertical"
              initialValues={{ displayName: user.displayName ?? "", email: "" }}
            >
              <Form.Item name="displayName" label="displayName">
                <Input placeholder="可选" />
              </Form.Item>
              <Form.Item
                name="email"
                label="email"
                rules={[{
                  validator: (_, v) =>
                    !v || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)
                      ? Promise.resolve()
                      : Promise.reject(new Error("邮箱格式不合法"))
                }]}
              >
                <Input placeholder="可选" />
              </Form.Item>
              <Form.Item>
                <button onClick={saveProfile} disabled={savingProfile} style={{ padding: "4px 16px", cursor: "pointer" }}>
                  {savingProfile ? "保存中..." : "保存"}
                </button>
              </Form.Item>
            </Form>
          </Card>
        </Col>
        <Col xs={24} md={12}>
          <Card size="small" title="修改密码">
            <Form form={pwForm} layout="vertical">
              <Form.Item
                name="currentPassword"
                label="当前密码"
                rules={[{ required: true, message: "请输入当前密码" }]}
              >
                <Input.Password />
              </Form.Item>
              <Form.Item
                name="newPassword"
                label="新密码"
                rules={[{ required: true, min: 6, message: "至少 6 位" }]}
              >
                <Input.Password />
              </Form.Item>
              <Form.Item
                name="confirm"
                label="确认新密码"
                dependencies={["newPassword"]}
                rules={[
                  { required: true, message: "请再次输入新密码" },
                  ({ getFieldValue }) => ({
                    validator(_, v) {
                      if (!v || getFieldValue("newPassword") === v) {
                        return Promise.resolve();
                      }
                      return Promise.reject(new Error("两次输入不一致"));
                    }
                  })
                ]}
              >
                <Input.Password />
              </Form.Item>
              <Form.Item>
                <button onClick={changePassword} disabled={savingPw} style={{ padding: "4px 16px", cursor: "pointer" }}>
                  {savingPw ? "修改中..." : "修改密码"}
                </button>
              </Form.Item>
            </Form>
          </Card>
        </Col>
      </Row>
    </Space>
  );
}
