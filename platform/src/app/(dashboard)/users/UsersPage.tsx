"use client";
import { useEffect, useState } from "react";
import { Button, Card, Select, Space, Table, Tag, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table";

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

  useEffect(() => {
    void (async () => {
      const r = await fetch("/api/admin/users");
      if (!r.ok) {
        message.error("加载用户列表失败");
        setLoading(false);
        return;
      }
      const { users } = (await r.json()) as { users: UserRow[] };
      setUsers(users);
      setLoading(false);
    })();
  }, []);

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
      render: () => <Typography.Text type="secondary">—</Typography.Text>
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
          <Button type="primary" disabled>+ 新建用户 (T2)</Button>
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
    </Card>
  );
}
