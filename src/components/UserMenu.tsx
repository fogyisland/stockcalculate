"use client";
import { App, Avatar, Dropdown, Typography } from "antd";
import { DownOutlined, IdcardOutlined, LogoutOutlined } from "@ant-design/icons";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { MenuProps } from "antd";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";

const { Text } = Typography;

interface Props {
  username: string;
  displayName: string | null;
}

function resolveInitial(username: string, displayName: string | null): string {
  const source = (displayName || username || "?").trim();
  return source.charAt(0).toUpperCase() || "?";
}

export function UserMenu({ username, displayName }: Props) {
  const router = useRouter();
  const { message } = App.useApp();
  const [loggingOut, setLoggingOut] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const name = displayName || username;

  async function onLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      const res = await fetch("/api/auth/logout", { method: "POST" });
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(apiErrorMessage(payload.error, httpStatusFallback(res.status, "退出登录")));
      }
      router.replace("/login");
      router.refresh();
    } catch (err) {
      console.error("logout failed:", err);
      message.error(err instanceof Error ? `退出登录失败：${err.message}` : "退出登录失败，请重试");
    } finally {
      setLoggingOut(false);
    }
  }

  const items: MenuProps["items"] = [
    {
      key: "profile",
      icon: <IdcardOutlined />,
      label: <Link href="/me">个人资料</Link>,
      onClick: () => setMenuOpen(false)
    },
    { type: "divider" },
    {
      key: "logout",
      icon: <LogoutOutlined />,
      label: loggingOut ? "正在退出…" : "退出登录",
      disabled: loggingOut,
      onClick: () => {
        setMenuOpen(false);
        void onLogout();
      }
    }
  ];

  return (
    <Dropdown
      menu={{ items }}
      placement="bottomRight"
      trigger={["click"]}
      open={menuOpen}
      onOpenChange={setMenuOpen}
    >
      <button
        type="button"
        className="app-user-trigger"
        aria-label="账号菜单"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        style={{
          background: "transparent",
          border: "none",
          font: "inherit",
          textAlign: "left"
        }}
      >
        <Avatar
          size={32}
          style={{ backgroundColor: "#0f4638", color: "#f4faf7", fontWeight: 600, flex: "none" }}
        >
          {resolveInitial(username, displayName)}
        </Avatar>
        <span className="app-user-meta">
          <span className="app-user-name">{name}</span>
          <span className="app-user-handle">@{username}</span>
        </span>
        <Text type="secondary" style={{ fontSize: 11, display: "inline-flex" }}>
          <DownOutlined />
        </Text>
      </button>
    </Dropdown>
  );
}
