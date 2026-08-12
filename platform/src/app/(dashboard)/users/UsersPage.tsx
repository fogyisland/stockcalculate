"use client";
import { useEffect, useState } from "react";
import { Button, Card, Select, Space, Table, Tag, message } from "antd";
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
      render: (_, row) => (  // CHANGED
        <Space>
          <a onClick={() => {
            setModalMode("edit");
            setModalInitial(row);
            setModalOpen(true);
          }}>编辑</a>
          {/* T3 将插入：重置密码 / 删除 */}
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
    </Card>
  );
}
