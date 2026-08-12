"use client";
import { Dropdown, Avatar, Space, Typography } from "antd";
import { UserOutlined, IdcardOutlined, LogoutOutlined } from "@ant-design/icons";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { MenuProps } from "antd";

const { Text } = Typography;

interface Props {
  username: string;
  displayName: string | null;
}

export function UserMenu({ username, displayName }: Props) {
  const router = useRouter();

  async function onLogout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
    router.refresh();
  }

  const items: MenuProps["items"] = [
    {
      key: "profile",
      icon: <IdcardOutlined />,
      label: <Link href="/me">个人资料</Link>
    },
    { type: "divider" },
    { key: "logout", icon: <LogoutOutlined />, label: "退出登录", onClick: onLogout }
  ];

  return (
    <Dropdown menu={{ items }} placement="bottomRight">
      <Space style={{ cursor: "pointer" }}>
        <Avatar icon={<UserOutlined />} size="small" />
        <Text>{displayName || username}</Text>
      </Space>
    </Dropdown>
  );
}
