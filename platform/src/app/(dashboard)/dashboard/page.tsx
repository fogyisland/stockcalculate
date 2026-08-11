import { Card, Row, Col, Statistic, Typography } from "antd";
import { DatabaseOutlined, StockOutlined } from "@ant-design/icons";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

const { Title } = Typography;

export default async function DashboardPage() {
  const user = await getCurrentUser();
  if (!user) return null;

  const [userCount, roleCount, permCount, sessionCount] = await Promise.all([
    prisma.user.count(),
    prisma.role.count(),
    prisma.permission.count(),
    prisma.session.count()
  ]);

  return (
    <div>
      <Title level={3}>欢迎回来，{user.displayName || user.username}</Title>
      <Row gutter={16} style={{ marginTop: 16 }}>
        <Col span={6}>
          <Card>
            <Statistic title="用户数" value={userCount} prefix={<StockOutlined />} />
          </Card>
        </Col>
        <Col span={6}>
          <Card>
            <Statistic title="角色数" value={roleCount} prefix={<StockOutlined />} />
          </Card>
        </Col>
        <Col span={6}>
          <Card>
            <Statistic title="权限数" value={permCount} prefix={<DatabaseOutlined />} />
          </Card>
        </Col>
        <Col span={6}>
          <Card>
            <Statistic title="活跃会话" value={sessionCount} prefix={<DatabaseOutlined />} />
          </Card>
        </Col>
      </Row>
      <Card title="角色权限" style={{ marginTop: 16 }}>
        <p>您的角色：{user.roles.join(", ")}</p>
        <p>您的权限：{user.permissions.join(", ")}</p>
      </Card>
    </div>
  );
}
