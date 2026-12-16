import Link from "next/link";

export default function NotFound() {
  return (
    <main className="route-fallback">
      <div className="route-fallback-card">
        <p className="route-fallback-code">404</p>
        <h1>页面不存在</h1>
        <p>你访问的地址可能已调整或不存在，请从下方入口继续。</p>
        <div className="route-fallback-actions">
          <Link href="/dashboard" className="route-fallback-primary">
            返回概览
          </Link>
          <Link href="/">返回首页</Link>
        </div>
      </div>
    </main>
  );
}
