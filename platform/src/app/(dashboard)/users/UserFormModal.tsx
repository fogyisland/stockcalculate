"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, App, Button, Checkbox, Form, Input, Modal, Switch } from "antd";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";

export interface UserFormValues {
  username: string;
  password?: string;
  displayName?: string | null;
  email?: string | null;
  isActive?: boolean;
  roles: string[];
}

interface Role { code: string; name: string }

interface Props {
  open: boolean;
  mode: "create" | "edit";
  initial?: Partial<UserFormValues> & { id?: number };
  onCancel: () => void;
  onSaved: () => void;
}

export function UserFormModal({ open, mode, initial, onCancel, onSaved }: Props) {
  const { message } = App.useApp();
  const [form] = Form.useForm<UserFormValues>();
  const [roles, setRoles] = useState<Role[]>([]);
  const [rolesLoading, setRolesLoading] = useState(false);
  const [rolesError, setRolesError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const rolesSeqRef = useRef(0);

  const loadRoles = useCallback(async () => {
    const seq = ++rolesSeqRef.current;
    setRolesLoading(true);
    try {
      const r = await fetch("/api/admin/roles", { cache: "no-store" });
      const payload = (await r.json().catch(() => ({}))) as {
        roles?: Role[];
        error?: string;
      };
      if (seq !== rolesSeqRef.current) return;
      if (!r.ok) throw new Error(apiErrorMessage(payload.error, httpStatusFallback(r.status, "加载角色列表")));
      setRoles(Array.isArray(payload.roles) ? payload.roles : []);
      setRolesError(null);
    } catch (err) {
      if (seq !== rolesSeqRef.current) return;
      console.error("load roles failed:", err);
      setRolesError(err instanceof Error ? err.message : "角色列表加载失败");
    } finally {
      if (seq === rolesSeqRef.current) setRolesLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void loadRoles();
    return () => {
      rolesSeqRef.current += 1;
    };
  }, [open, loadRoles]);

  useEffect(() => {
    if (!open) return;
    if (mode === "create") {
      form.resetFields();
      form.setFieldsValue({ isActive: true, roles: ["viewer"] });
    } else {
      form.setFieldsValue({
        displayName: initial?.displayName ?? null,
        email: initial?.email ?? null,
        isActive: initial?.isActive ?? true,
        roles: initial?.roles ?? []
      });
    }
  }, [open, mode, initial, form]);

  function handleCancel() {
    if (submitting) return;
    onCancel();
  }

  async function onOk() {
    if (submitting) return;
    const values = await form.validateFields().catch(() => null);
    if (!values) return;
    setSubmitting(true);
    try {
      const url = mode === "create"
        ? "/api/admin/users"
        : `/api/admin/users/${initial?.id}`;
      const method = mode === "create" ? "POST" : "PATCH";
      const body: Record<string, unknown> = {
        displayName: values.displayName?.trim() ? values.displayName.trim() : null,
        email: values.email?.trim() ? values.email.trim() : null,
        roles: values.roles
      };
      if (mode === "create") {
        body.username = values.username;
        body.password = values.password;
        body.isActive = values.isActive ?? true;
      } else {
        body.isActive = values.isActive;
      }
      const r = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      const payload = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) {
        message.error(apiErrorMessage(payload.error, "保存失败"));
        return;
      }
      message.success(mode === "create" ? "用户已创建" : "用户已保存");
      onSaved();
    } catch (err) {
      console.error("save user failed:", err);
      message.error("保存失败，请检查网络后重试");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={open}
      title={mode === "create" ? "新建用户" : "编辑用户"}
      onCancel={handleCancel}
      onOk={() => void onOk()}
      confirmLoading={submitting}
      destroyOnHidden
      closable={!submitting}
      maskClosable={!submitting}
      cancelButtonProps={{ disabled: submitting }}
      okText="保存"
      cancelText="取消"
      width={520}
    >
      <Form form={form} layout="vertical">
        {mode === "create" ? (
          <>
            <Form.Item
              name="username"
              label="用户名"
              rules={[
                { required: true, message: "用户名必填" },
                { pattern: /^[a-zA-Z0-9_]{3,32}$/, message: "3-32 位字母、数字或下划线" }
              ]}
            >
              <Input placeholder="例如 alice" autoComplete="off" />
            </Form.Item>
            <Form.Item
              name="password"
              label="初始密码"
              rules={[
                { required: true, message: "密码必填" },
                { min: 6, message: "至少 6 位" }
              ]}
            >
              <Input.Password placeholder="至少 6 位" autoComplete="new-password" />
            </Form.Item>
            <Form.Item name="isActive" label="启用" valuePropName="checked">
              <Switch />
            </Form.Item>
          </>
        ) : null}
        <Form.Item name="displayName" label="显示名称">
          <Input placeholder="可选" maxLength={64} />
        </Form.Item>
        <Form.Item
          name="email"
          label="邮箱"
          rules={[
            {
              validator: (_, value: string | undefined) =>
                !value || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)
                  ? Promise.resolve()
                  : Promise.reject(new Error("邮箱格式不正确"))
            }
          ]}
        >
          <Input placeholder="可选" maxLength={120} />
        </Form.Item>
        <Form.Item
          name="roles"
          label="角色"
          rules={[{ required: true, message: "至少选择一个角色" }]}
          extra={
            rolesError ? (
              <Alert
                type="error"
                showIcon
                message="角色列表加载失败"
                description={rolesError}
                action={
                  <Button size="small" loading={rolesLoading} onClick={() => void loadRoles()}>
                    重试
                  </Button>
                }
                style={{ marginTop: 8 }}
              />
            ) : rolesLoading && roles.length === 0 ? (
              "正在加载角色…"
            ) : undefined
          }
        >
          <Checkbox.Group disabled={rolesLoading}>
            {roles.map(r => (
              <Checkbox key={r.code} value={r.code}>
                {r.name} ({r.code})
              </Checkbox>
            ))}
          </Checkbox.Group>
        </Form.Item>
      </Form>
    </Modal>
  );
}
