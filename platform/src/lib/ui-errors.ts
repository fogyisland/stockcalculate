/**
 * Maps server error codes (which are stable English identifiers) to concise
 * Chinese messages suitable for toasts and inline alerts.
 */
const ERROR_LABELS: Record<string, string> = {
  unauthorized: "登录状态已失效，请重新登录",
  forbidden: "没有权限执行该操作",
  internal: "服务内部错误，请稍后重试",
  "bad request": "请求参数不合法",
  "invalid request": "请求参数不合法",
  "invalid id": "编号不合法",
  "invalid code": "股票代码不合法",
  "invalid email": "邮箱格式不正确",
  "invalid credentials": "用户名或密码错误",
  "invalid taskName": "任务类型不合法",
  "not found": "资源不存在或已被删除",
  "user not found": "用户不存在或已被删除",
  "username immutable": "用户名不可修改",
  "username already exists": "用户名已存在",
  "username must match /^[a-zA-Z0-9_]{3,32}$/": "用户名需为 3-32 位字母、数字或下划线",
  "password length >= 6": "密码至少需要 6 位",
  "newPassword length >= 6": "新密码至少需要 6 位",
  "currentPassword required": "请输入当前密码",
  "currentPassword incorrect": "当前密码不正确",
  "cannot disable self": "不能停用当前登录的账号",
  "cannot delete self": "不能删除当前登录的账号",
  "last admin": "系统至少需要保留一个管理员账号",
  "roles must be non-empty array": "至少需要分配一个角色",
  "unknown role code": "所选角色不存在",
  "use /password endpoint": "请使用重置密码功能修改密码",
  "cannot modify running job": "任务运行中，暂不能修改",
  "cannot delete running job": "任务运行中，暂不能删除",
  "already running": "任务已在运行中",
  "unknown report type": "未知的报告类型",
  "invalid cron expression": "Cron 表达式不合法",
  "invalid params": "调度参数不合法",
  "owner not found": "指定用户不存在",
  "stored params invalid": "已保存的参数不合法，请重新编辑",
  "date cannot be in the future": "日期不能晚于今天",
  "cron or params required": "请填写调度规则或参数",
  "invalid email or password": "邮箱或密码不正确",
  "xlsx not available": "该报告不支持 XLSX 下载",
  "artifact missing": "报告文件尚未生成或已被清理",
  "code must be 6-digit string": "股票代码必须是 6 位数字",
  "unknown code": "股票代码不存在",
  "search failed": "搜索失败，请稍后重试",
  "screener query failed": "选股查询失败，请稍后重试",
  "facets query failed": "行业列表加载失败，请稍后重试",
  "meihua query failed": "梅花易数起卦失败，请稍后重试",
};

export function httpStatusFallback(status: number, action = "请求"): string {
  if (status === 401) return "登录状态已失效，请重新登录";
  if (status === 403) return "没有权限执行该操作";
  if (status === 404) return "资源不存在或已被删除";
  if (status === 408) return "请求超时，请稍后重试";
  if (status === 409) return "操作冲突，请刷新后重试";
  if (status === 429) return "操作过于频繁，请稍后重试";
  if (status >= 500) return "服务暂时不可用，请稍后重试";
  if (status >= 400) return "请求失败，请检查后重试";
  return `${action}失败，请稍后重试`;
}

export function apiErrorMessage(raw: unknown, fallback = "操作失败"): string {
  if (typeof raw !== "string") return fallback;
  const key = raw.trim();
  if (!key) return fallback;
  const mapped = ERROR_LABELS[key];
  if (mapped) return mapped;
  if (key.startsWith("factor not found")) return "因子不存在或未启用";
  const httpMatch = /^HTTP\s+(\d{3})$/i.exec(key);
  if (httpMatch) return httpStatusFallback(Number(httpMatch[1]));
  return key;
}

export function readApiError(payload: unknown, fallback = "操作失败"): string {
  if (payload && typeof payload === "object" && "error" in payload) {
    return apiErrorMessage((payload as { error?: unknown }).error, fallback);
  }
  return fallback;
}
