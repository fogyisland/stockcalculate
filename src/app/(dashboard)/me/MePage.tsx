"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { App, Button, Card, Col, Descriptions, Form, Input, Row, Space, Tag } from "antd";
import type { AuthUser } from "@/types/auth";
import { formatDateTime } from "@/lib/datetime-format";
import { apiErrorMessage } from "@/lib/ui-errors";

const ROLE_LABELS: Record<string, string> = {
  admin: "管理员",
  researcher: "研究员",
  viewer: "观察员",
};

interface Props { user: AuthUser }

interface ProfileValues {
  displayName?: string;
  email?: string;
}

interface PasswordValues {
  currentPassword: string;
  newPassword: string;
  confirm: string;
}

export function MePage({ user }: Props) {
  const router = useRouter();
  const { message } = App.useApp();
  const [profileForm] = Form.useForm<ProfileValues>();
  const [pwForm] = Form.useForm<PasswordValues>();
  const [savingProfile, setSavingProfile] = useState(false);
  const [savingPw, setSavingPw] = useState(false);

  async function saveProfile(values: ProfileValues) {
    if (savingProfile) return;
    setSavingProfile(true);
    try {
      const displayName = values.displayName?.trim() ? values.displayName.trim() : null;
      const email = values.email?.trim() ? values.email.trim() : null;
      const r = await fetch("/api/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName, email })
      });
      const payload = (await r.json().catch(() => ({}))) as {
        error?: string;
        user?: { displayName: string | null; email: string | null };
      };
      if (!r.ok) {
        message.error(apiErrorMessage(payload.error, "保存失败"));
        return;
      }
      if (payload.user) {
        profileForm.setFieldsValue({
          displayName: payload.user.displayName ?? "",
          email: payload.user.email ?? ""
        });
      }
      message.success("资料已保存");
      router.refresh();
    } catch (err) {
      console.error("save profile failed:", err);
      message.error("保存失败，请检查网络后重试");
    } finally {
      setSavingProfile(false);
    }
  }

  async function changePassword(values: PasswordValues) {
    if (savingPw) return;
    setSavingPw(true);
    try {
      const r = await fetch("/api/auth/me/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currentPassword: values.currentPassword,
          newPassword: values.newPassword
        })
      });
      const payload = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) {
        message.error(apiErrorMessage(payload.error, "修改失败"));
        return;
      }
      pwForm.resetFields();
      message.success("密码已修改，请重新登录");
      router.replace("/login");
      router.refresh();
    } catch (err) {
      console.error("change password failed:", err);
      message.error("修改失败，请检查网络后重试");
    } finally {
      setSavingPw(false);
    }
  }

  return (
    <div className="page-stack">
      <div className="page-head">
        <div>
          <h1 className="page-title">个人资料</h1>
          <p className="page-subtitle">查看账户信息、角色权限与修改登录密码</p>
        </div>
      </div>

      <Card size="small" title="账户信息">
        <Descriptions column={1} size="small">
          <Descriptions.Item label="用户名">{user.username}</Descriptions.Item>
          <Descriptions.Item label="显示名称">{user.displayName || "—"}</Descriptions.Item>
          <Descriptions.Item label="邮箱">{user.email || "—"}</Descriptions.Item>
          <Descriptions.Item label="角色">
            <Space size={4}>
              {user.roles.map(r => (
                <Tag key={r} color="blue">{ROLE_LABELS[r] ?? r}</Tag>
              ))}
            </Space>
          </Descriptions.Item>
          <Descriptions.Item label="创建时间">
            {formatDateTime(user.createdAt)}
          </Descriptions.Item>
        </Descriptions>
      </Card>

      <Row gutter={[16, 16]}>
        <Col xs={24} md={12}>
          <Card size="small" title="基本资料">
            <Form
              form={profileForm}
              layout="vertical"
              initialValues={{
                displayName: user.displayName ?? "",
                email: user.email ?? ""
              }}
              onFinish={(values) => void saveProfile(values)}
            >
              <Form.Item name="displayName" label="显示名称">
                <Input placeholder="可选" maxLength={64} />
              </Form.Item>
              <Form.Item
                name="email"
                label="邮箱"
                rules={[{
                  validator: (_, value: string | undefined) =>
                    !value || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)
                      ? Promise.resolve()
                      : Promise.reject(new Error("邮箱格式不正确"))
                }]}
              >
                <Input placeholder="可选" maxLength={120} />
              </Form.Item>
              <Form.Item style={{ marginBottom: 0 }}>
                <Button type="primary" htmlType="submit" loading={savingProfile}>
                  保存
                </Button>
              </Form.Item>
            </Form>
          </Card>
        </Col>
        <Col xs={24} md={12}>
          <Card size="small" title="修改密码">
            <Form
              form={pwForm}
              layout="vertical"
              onFinish={(values) => void changePassword(values)}
            >
              <Form.Item
                name="currentPassword"
                label="当前密码"
                rules={[{ required: true, message: "请输入当前密码" }]}
              >
                <Input.Password autoComplete="current-password" />
              </Form.Item>
              <Form.Item
                name="newPassword"
                label="新密码"
                rules={[{ required: true, min: 6, message: "至少 6 位" }]}
              >
                <Input.Password autoComplete="new-password" />
              </Form.Item>
              <Form.Item
                name="confirm"
                label="确认新密码"
                dependencies={["newPassword"]}
                rules={[
                  { required: true, message: "请再次输入新密码" },
                  ({ getFieldValue }) => ({
                    validator(_, value: string | undefined) {
                      if (!value || getFieldValue("newPassword") === value) {
                        return Promise.resolve();
                      }
                      return Promise.reject(new Error("两次输入不一致"));
                    }
                  })
                ]}
              >
                <Input.Password autoComplete="new-password" />
              </Form.Item>
              <Form.Item style={{ marginBottom: 0 }}>
                <Button type="primary" htmlType="submit" loading={savingPw}>
                  修改密码
                </Button>
              </Form.Item>
            </Form>
          </Card>
        </Col>
      </Row>
    </div>
  );
}
