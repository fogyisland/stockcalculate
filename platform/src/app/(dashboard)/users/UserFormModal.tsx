"use client";
import { useEffect, useState } from "react";
import { Checkbox, Form, Input, Modal, Switch, message } from "antd";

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
  const [form] = Form.useForm<UserFormValues>();
  const [roles, setRoles] = useState<Role[]>([]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    void (async () => {
      const r = await fetch("/api/admin/roles");
      if (r.ok) {
        const { roles } = (await r.json()) as { roles: Role[] };
        setRoles(roles);
      }
    })();
  }, [open]);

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

  async function onOk() {
    const values = await form.validateFields().catch(() => null);
    if (!values) return;
    setSubmitting(true);
    try {
      const url = mode === "create"
        ? "/api/admin/users"
        : `/api/admin/users/${initial?.id}`;
      const method = mode === "create" ? "POST" : "PATCH";
      const body: Record<string, unknown> = {
        displayName: values.displayName ?? null,
        email: values.email ?? null,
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
      if (!r.ok) {
        const e = (await r.json().catch(() => ({}))) as { error?: string };
        message.error(e.error ?? `${mode} 失败`);
        return;
      }
      message.success(mode === "create" ? "已创建" : "已保存");
      onSaved();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={open}
      title={mode === "create" ? "新建用户" : "编辑用户"}
      onCancel={onCancel}
      onOk={onOk}
      confirmLoading={submitting}
      destroyOnHidden
      okText="保存"
      cancelText="取消"
    >
      <Form form={form} layout="vertical">
        {mode === "create" ? (
          <>
            <Form.Item
              name="username"
              label="用户名"
              rules={[
                { required: true, message: "用户名必填" },
                { pattern: /^[a-zA-Z0-9_]{3,32}$/, message: "3-32 字母数字下划线" }
              ]}
            >
              <Input placeholder="alice" />
            </Form.Item>
            <Form.Item
              name="password"
              label="初始密码"
              rules={[
                { required: true, message: "密码必填" },
                { min: 6, message: "至少 6 位" }
              ]}
            >
              <Input.Password placeholder="至少 6 位" />
            </Form.Item>
            <Form.Item name="isActive" label="启用" valuePropName="checked">
              <Switch />
            </Form.Item>
          </>
        ) : null}
        <Form.Item name="displayName" label="displayName">
          <Input placeholder="可选" />
        </Form.Item>
        <Form.Item
          name="email"
          label="email"
          rules={[
            {
              validator: (_, v) =>
                !v || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)
                  ? Promise.resolve()
                  : Promise.reject(new Error("邮箱格式不合法"))
            }
          ]}
        >
          <Input placeholder="可选" />
        </Form.Item>
        <Form.Item
          name="roles"
          label="角色"
          rules={[{ required: true, message: "至少一个角色" }]}
        >
          <Checkbox.Group>
            {roles.map(r => (
              <Checkbox key={r.code} value={r.code}>{r.name} ({r.code})</Checkbox>
            ))}
          </Checkbox.Group>
        </Form.Item>
      </Form>
    </Modal>
  );
}
