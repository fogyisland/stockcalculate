export default function Loading() {
  return (
    <div className="app-route-loading" role="status" aria-live="polite">
      <span className="app-route-spinner" aria-hidden="true" />
      <span>正在加载页面…</span>
    </div>
  );
}
