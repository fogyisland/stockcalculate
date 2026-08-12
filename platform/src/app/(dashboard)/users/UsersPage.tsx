"use client";
import { useEffect, useState } from "react";
import { Button, Card, Modal, Popconfirm, Select, Space, Switch, Table, Tag, Typography, Input, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import { UserFormModal, type UserFormValues } from "./UserFormModal";  // CHANGED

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

export function UsersPage() {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [modalOpen, setModalOpen] = useState(false);  // CHANGED
  const [modalMode, setModalMode] = useState<"create" | "edit">("create");  // CHANGED
  const [modalInitial, setModalInitial] = useState<UserRow | undefined>();  // CHANGED
  const [resetOpen, setResetOpen] = useState(false);  // CHANGED
  const [resetTarget, setResetTarget] = useState<UserRow | undefined>();  // CHANGED
  const [resetPassword, setResetPassword] = useState("");  // CHANGED

  const loadUsers = async () => {  // CHANGED: extracted
    setLoading(true);
    const r = await fetch("/api/admin/users");
    if (!r.ok) {
      message.error("加载用户列表失败");
      setLoading(false);
      return;
    }
    const { users } = (await r.json()) as { users: UserRow[] };
    setUsers(users);
    setLoading(false);
  };

  async function toggleActive(row: UserRow, nextActive: boolean) {  // CHANGED
    const r = await fetch(`/api/admin/users/${row.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isActive: nextActive })
    });
    if (!r.ok) {
      const e = (await r.json().catch(() => ({}))) as { error?: string };
      message.error(e.error ?? "切换失败");
      return;
    }
    await loadUsers();
  }

  async function submitReset() {  // CHANGED
    if (!resetTarget) return;
    if (resetPassword.length < 6) {
      message.error("密码至少 6 位");
      return;
    }
    const r = await fetch(`/api/admin/users/${resetTarget.id}/password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: resetPassword })
    });
    if (!r.ok) {
      const e = (await r.json().catch(() => ({}))) as { error?: string };
      message.error(e.error ?? "重置失败");
      return;
    }
    message.success("密码已重置");
    setResetOpen(false);
    setResetPassword("");
  }

  async function deleteUser(row: UserRow) {  // CHANGED
    const r = await fetch(`/api/admin/users/${row.id}`, { method: "DELETE" });
    if (!r.ok) {
      const e = (await r.json().catch(() => ({}))) as { error?: string };
      message.error(e.error ?? "删除失败");
      return;
    }
    message.success(`已删除 ${row.username}`);
    await loadUsers();
  }

  useEffect(() => { void loadUsers(); }, []);  // CHANGED

  const filtered = users.filter((u) =>
    filter === "all" ? true : filter === "active" ? u.isActive : !u.isActive
  );

  const columns: ColumnsType<UserRow> = [
    { title: "用户名", dataIndex: "username", key: "username" },
    { title: "displayName", dataIndex: "displayName", key: "displayName", render: (v) => v ?? "—" },
    { title: "email", dataIndex: "email", key: "email", render: (v) => v ?? "—" },
    {
      title: "状态",
      dataIndex: "isActive",
      key: "isActive",
      render: (v: boolean) => (
        <Tag color={v ? "green" : "default"}>{v ? "active" : "disabled"}</Tag>
      )
    },
    {
      title: "角色",
      dataIndex: "roles",
      key: "roles",
      render: (rs: string[]) => (
        <Space size={4}>
          {rs.map((r) => (
            <Tag key={r} color="blue">{r}</Tag>
          ))}
        </Space>
      )
    },
    {
      title: "操作",
      key: "actions",
      render: (_, row) => (
        <Space>
          <Switch
            size="small"
            checked={row.isActive}
            onChange={(checked) => void toggleActive(row, checked)}
          />
          <a onClick={() => {
            setModalMode("edit");
            setModalInitial(row);
            setModalOpen(true);
          }}>编辑</a>
          <a onClick={() => {
            setResetTarget(row);
            setResetPassword("");
            setResetOpen(true);
          }}>重置密码</a>
          <Popconfirm
            title={`确认删除 ${row.username}？`}
            description="该操作不可恢复，将级联删除 session / user_role / watchlist"
            onConfirm={() => void deleteUser(row)}
            okText="确认删除"
            okButtonProps={{ danger: true }}
            cancelText="取消"
          >
            <a style={{ color: "#cf1322" }}>删除</a>
          </Popconfirm>
        </Space>
      )
    }
  ];

  return (
    <Card
      title="用户管理"
      extra={
        <Space>
          <Select
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: "全部" },
              { value: "active", label: "active" },
              { value: "disabled", label: "disabled" }
            ]}
            style={{ width: 120 }}
          />
          <Button type="primary" onClick={() => {  // CHANGED
            setModalMode("create");
            setModalInitial(undefined);
            setModalOpen(true);
          }}>+ 新建用户</Button>
        </Space>
      }
    >
      <Table
        rowKey="id"
        loading={loading}
        dataSource={filtered}
        columns={columns}
        pagination={false}
      />
      <UserFormModal  // CHANGED
        open={modalOpen}
        mode={modalMode}
        initial={modalInitial as (Partial<UserFormValues> & { id?: number }) | undefined}
        onCancel={() => setModalOpen(false)}
        onSaved={() => { setModalOpen(false); void loadUsers(); }}
      />
      <Modal
        open={resetOpen}
        title={`重置 ${resetTarget?.username ?? ""} 的密码`}
        onCancel={() => setResetOpen(false)}
        onOk={submitReset}
        okText="重置"
        cancelText="取消"
      >
        <Typography.Paragraph type="secondary">
          直接覆盖目标用户密码，不需要旧密码。
        </Typography.Paragraph>
        <Input.Password
          value={resetPassword}
          onChange={(e) => setResetPassword(e.target.value)}
          placeholder="新密码（≥ 6 位）"
        />
      </Modal>
    </Card>
  );
}
