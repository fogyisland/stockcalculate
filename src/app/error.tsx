"use client";

import { useEffect } from "react";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("application route error:", error);
  }, [error]);

  return (
    <main className="route-fallback">
      <div className="route-fallback-card">
        <h1>页面加载出错</h1>
        <p>页面遇到异常，请重试；若问题持续，可返回首页或刷新浏览器。</p>
        {error.digest ? <p className="route-fallback-digest">错误编号：{error.digest}</p> : null}
        <div className="route-fallback-actions">
          <button type="button" className="route-fallback-primary" onClick={() => reset()}>
            重试
          </button>
          <a href="/dashboard">返回概览</a>
        </div>
      </div>
    </main>
  );
}
