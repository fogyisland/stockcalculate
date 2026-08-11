"use client";
import { Card, Row, Col, Statistic, Typography } from "antd";
import { DatabaseOutlined, StockOutlined } from "@ant-design/icons";

interface Props {
  displayName: string;
  username: string;
  roles: string[];
  permissions: string[];
  counts: { userCount: number; roleCount: number; permCount: number; sessionCount: number };
}

export function DashboardContent({ displayName, username, roles, permissions, counts }: Props) {
  return (
    <div>
      <Typography.Title level={3}>欢迎回来，{displayName || username}</Typography.Title>
      <Row gutter={16} style={{ marginTop: 16 }}>
        <Col span={6}>
          <Card>
            <Statistic title="用户数" value={counts.userCount} prefix={<StockOutlined />} />
          </Card>
        </Col>
        <Col span={6}>
          <Card>
            <Statistic title="角色数" value={counts.roleCount} prefix={<StockOutlined />} />
          </Card>
        </Col>
        <Col span={6}>
          <Card>
            <Statistic title="权限数" value={counts.permCount} prefix={<DatabaseOutlined />} />
          </Card>
        </Col>
        <Col span={6}>
          <Card>
            <Statistic title="活跃会话" value={counts.sessionCount} prefix={<DatabaseOutlined />} />
          </Card>
        </Col>
      </Row>
      <Card title="角色权限" style={{ marginTop: 16 }}>
        <p>您的角色：{roles.join(", ")}</p>
        <p>您的权限：{permissions.join(", ")}</p>
      </Card>
    </div>
  );
}
