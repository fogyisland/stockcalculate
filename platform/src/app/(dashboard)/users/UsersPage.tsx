"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  App,
  Button,
  Card,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";
import { UserFormModal, type UserFormValues } from "./UserFormModal";

interface UserRow {
  id: number;
  username: string;
  displayName: string | null;
  email: string | null;
  isActive: boolean;
  createdAt: string;
  roles: string[];
}

type StatusFilter = "active" | "disabled" | "all";

interface ResetFormValues {
  password: string;
  confirm: string;
}

export function UsersPage() {
  const { message } = App.useApp();
  const [users, setUsers] = useState<UserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [search, setSearch] = useState("");
  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<"create" | "edit">("create");
  const [modalInitial, setModalInitial] = useState<UserRow | undefined>();
  const [resetOpen, setResetOpen] = useState(false);
  const [resetTarget, setResetTarget] = useState<UserRow | undefined>();
  const [resetting, setResetting] = useState(false);
  const [pendingIds, setPendingIds] = useState<Set<number>>(new Set());
  const [resetForm] = Form.useForm<ResetFormValues>();
  const loadSeqRef = useRef(0);

  const setPending = useCallback((id: number, busy: boolean) => {
    setPendingIds((prev) => {
      const next = new Set(prev);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const loadUsers = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    try {
      const r = await fetch("/api/admin/users", { cache: "no-store" });
      const payload = (await r.json().catch(() => ({}))) as {
        users?: UserRow[];
        error?: string;
      };
      if (seq !== loadSeqRef.current) return;
      if (!r.ok) {
        throw new Error(apiErrorMessage(payload.error, httpStatusFallback(r.status, "加载用户列表")));
      }
      setUsers(Array.isArray(payload.users) ? payload.users : []);
      setLoadError(null);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      console.error("load users failed:", err);
      setLoadError(err instanceof Error ? err.message : "加载用户列表失败");
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const seqRef = loadSeqRef;
    void loadUsers();
    return () => {
      seqRef.current += 1;
    };
  }, [loadUsers]);

  async function toggleActive(row: UserRow, nextActive: boolean) {
    if (pendingIds.has(row.id)) return;
    setPending(row.id, true);
    try {
      const r = await fetch(`/api/admin/users/${row.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: nextActive })
      });
      const payload = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) {
        message.error(apiErrorMessage(payload.error, "切换状态失败"));
        return;
      }
      message.success(nextActive ? `已启用 ${row.username}` : `已停用 ${row.username}`);
      await loadUsers();
    } catch (err) {
      console.error("toggle user active failed:", err);
      message.error("切换状态失败，请检查网络后重试");
    } finally {
      setPending(row.id, false);
    }
  }

  function openReset(row: UserRow) {
    setResetTarget(row);
    resetForm.resetFields();
    setResetOpen(true);
  }

  async function submitReset() {
    if (!resetTarget || resetting) return;
    const values = await resetForm.validateFields().catch(() => null);
    if (!values) return;
    setResetting(true);
    try {
      const r = await fetch(`/api/admin/users/${resetTarget.id}/password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: values.password })
      });
      const payload = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) {
        message.error(apiErrorMessage(payload.error, "重置密码失败"));
        return;
      }
      message.success(`已重置 ${resetTarget.username} 的密码`);
      setResetOpen(false);
      resetForm.resetFields();
    } catch (err) {
      console.error("reset user password failed:", err);
      message.error("重置密码失败，请检查网络后重试");
    } finally {
      setResetting(false);
    }
  }

  async function deleteUser(row: UserRow) {
    if (pendingIds.has(row.id)) return;
    setPending(row.id, true);
    try {
      const r = await fetch(`/api/admin/users/${row.id}`, { method: "DELETE" });
      const payload = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) {
        message.error(apiErrorMessage(payload.error, "删除用户失败"));
        return;
      }
      message.success(`已删除 ${row.username}`);
      await loadUsers();
    } catch (err) {
      console.error("delete user failed:", err);
      message.error("删除失败，请检查网络后重试");
    } finally {
      setPending(row.id, false);
    }
  }

  const ROLE_LABELS: Record<string, string> = {
    admin: "管理员",
    researcher: "研究员",
    viewer: "观察员",
  };
  const filtered = users.filter((u) => {
    if (filter === "active" && !u.isActive) return false;
    if (filter === "disabled" && u.isActive) return false;
    const kw = search.trim().toLowerCase();
    if (kw) {
      const hay = `${u.username} ${u.displayName ?? ""} ${u.email ?? ""}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });

  const columns: ColumnsType<UserRow> = [
    { title: "用户名", dataIndex: "username", key: "username" },
    { title: "显示名称", dataIndex: "displayName", key: "displayName", render: (v) => v || "—" },
    { title: "邮箱", dataIndex: "email", key: "email", render: (v) => v || "—" },
    {
      title: "状态",
      dataIndex: "isActive",
      key: "isActive",
      render: (v: boolean) => (
        <Tag color={v ? "green" : "default"}>{v ? "已启用" : "已停用"}</Tag>
      )
    },
    {
      title: "角色",
      dataIndex: "roles",
      key: "roles",
      render: (rs: string[]) => (
        <Space size={4} wrap>
          {rs.map((r) => (
            <Tag key={r} color="blue">{ROLE_LABELS[r] ?? r}</Tag>
          ))}
        </Space>
      )
    },
    {
      title: "操作",
      key: "actions",
      width: 260,
      render: (_, row) => {
        const busy = pendingIds.has(row.id);
        return (
          <Space size={4}>
            <Switch
              size="small"
              checked={row.isActive}
              loading={busy}
              disabled={busy}
              aria-label={`${row.isActive ? "停用" : "启用"} ${row.username}`}
              onChange={(checked) => void toggleActive(row, checked)}
            />
            <Button
              type="link"
              size="small"
              disabled={busy}
              onClick={() => {
                setModalMode("edit");
                setModalInitial(row);
                setModalOpen(true);
              }}
            >
              编辑
            </Button>
            <Button
              type="link"
              size="small"
              disabled={busy}
              onClick={() => openReset(row)}
            >
              重置密码
            </Button>
            <Popconfirm
              title={`确认删除 ${row.username}？`}
              description="该操作不可恢复，将级联删除会话、角色绑定与自选股"
              onConfirm={() => void deleteUser(row)}
              okText="确认删除"
              okButtonProps={{ danger: true, loading: busy }}
              cancelText="取消"
              disabled={busy}
            >
              <Button type="link" size="small" danger disabled={busy}>
                删除
              </Button>
            </Popconfirm>
          </Space>
        );
      }
    }
  ];

  return (
    <Card
      title="用户管理"
      extra={
        <Space wrap>
          <Input.Search
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索用户名 / 名称 / 邮箱"
            allowClear
            style={{ width: 210 }}
            aria-label="搜索用户"
          />
          <Select
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: "全部" },
              { value: "active", label: "已启用" },
              { value: "disabled", label: "已停用" }
            ]}
            style={{ width: 120 }}
            aria-label="按状态筛选"
          />
          <Button
            type="primary"
            onClick={() => {
              setModalMode("create");
              setModalInitial(undefined);
              setModalOpen(true);
            }}
          >
            + 新建用户
          </Button>
        </Space>
      }
    >
      {loadError ? (
        <Alert
          type="error"
          showIcon
          message="用户列表加载失败"
          description={loadError}
          style={{ marginBottom: 16 }}
          action={
            <Button size="small" loading={loading} onClick={() => void loadUsers()}>
              重试
            </Button>
          }
        />
      ) : null}
      <Table
        rowKey="id"
        loading={loading}
        dataSource={filtered}
        columns={columns}
        pagination={{
          pageSize: 20,
          showSizeChanger: false,
          showTotal: (total) => `共 ${total} 个用户`
        }}
        scroll={{ x: 860 }}
        locale={{ emptyText: loadError ? "加载失败，请重试" : "暂无用户" }}
      />
      <UserFormModal
        open={modalOpen}
        mode={modalMode}
        initial={modalInitial as (Partial<UserFormValues> & { id?: number }) | undefined}
        onCancel={() => setModalOpen(false)}
        onSaved={() => {
          setModalOpen(false);
          void loadUsers();
        }}
      />
      <Modal
        open={resetOpen}
        title={`重置 ${resetTarget?.username ?? ""} 的密码`}
        onCancel={() => {
          if (!resetting) setResetOpen(false);
        }}
        onOk={() => void submitReset()}
        okText="重置"
        cancelText="取消"
        confirmLoading={resetting}
        cancelButtonProps={{ disabled: resetting }}
        closable={!resetting}
        maskClosable={!resetting}
      >
        <Typography.Paragraph type="secondary">
          直接覆盖目标用户密码，不需要旧密码。
        </Typography.Paragraph>
        <Form form={resetForm} layout="vertical" onFinish={() => void submitReset()}>
          <Form.Item
            name="password"
            label="新密码"
            rules={[
              { required: true, message: "请输入新密码" },
              { min: 6, message: "密码至少 6 位" }
            ]}
          >
            <Input.Password placeholder="新密码（至少 6 位）" autoComplete="new-password" autoFocus />
          </Form.Item>
          <Form.Item
            name="confirm"
            label="确认新密码"
            dependencies={["password"]}
            rules={[
              { required: true, message: "请再次输入新密码" },
              ({ getFieldValue }) => ({
                validator(_, value: string | undefined) {
                  if (!value || getFieldValue("password") === value) {
                    return Promise.resolve();
                  }
                  return Promise.reject(new Error("两次输入不一致"));
                }
              })
            ]}
          >
            <Input.Password placeholder="再次输入新密码" autoComplete="new-password" />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  );
}
