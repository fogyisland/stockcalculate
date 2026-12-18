#!/usr/bin/env python3
"""统一出网代理层：给行情/数据采集脚本提供一致的代理访问。

本机代理（如 v2rayN / sing-box 的混合端口）通常只开在 127.0.0.1 上，
而 baostock 使用裸 TCP socket（不会读取 HTTP_PROXY），akshare / requests
则读取环境变量。本模块解决三件事：

1. 解析代理配置：优先 `STOCK_PROXY_URL` / 标准 `*_PROXY` 环境变量，
   其次探测常见本地代理端口（10808 / 10809 / 7890 / 7897 / 1080）。
2. 写入 HTTP_PROXY / HTTPS_PROXY / ALL_PROXY（大小写都写），同时设置
   NO_PROXY 保证 localhost / 127.0.0.1 不被代理（实时 WS、本地服务）。
3. 只替换 `baostock.util.socketutil` 模块内的 `socket` 引用，让它创建
   的 socket 走 PySocks 代理，不影响进程内其他 socket。

用法（脚本内）::

    from net_proxy import configure_network

    configure_network("daily-update")   # 在 bs.login() / ak.* 之前调用

命令行自检::

    python net_proxy.py --check

环境变量：
- `STOCK_PROXY_URL`：显式指定代理，如 `http://127.0.0.1:10808` 或
  `socks5://127.0.0.1:10808`。
- `STOCK_PROXY_DISABLE=1`：强制直连（排查问题时使用）。
"""
from __future__ import annotations

import argparse
import os
import socket
import sys
from dataclasses import dataclass
from typing import Callable, Mapping
from urllib.parse import quote, unquote, urlsplit

DEFAULT_PROXY_CANDIDATES: tuple[tuple[str, int], ...] = (
    ("127.0.0.1", 10808),
    ("127.0.0.1", 10809),
    ("127.0.0.1", 7890),
    ("127.0.0.1", 7897),
    ("127.0.0.1", 1080),
)
PROXY_URL_ENV_KEYS: tuple[str, ...] = (
    "STOCK_PROXY_URL",
    "PROXY_URL",
    "HTTPS_PROXY",
    "https_proxy",
    "HTTP_PROXY",
    "http_proxy",
    "ALL_PROXY",
    "all_proxy",
)
SUPPORTED_SCHEMES = ("http", "https", "socks4", "socks4a", "socks5", "socks5h")
LOCAL_NO_PROXY_HOSTS = ("localhost", "127.0.0.1", "::1")
HTTP_CHECK_URL = "https://www.baidu.com"


@dataclass(frozen=True)
class ProxyConfig:
    """已解析的代理端点。"""

    scheme: str
    host: str
    port: int
    username: str | None = None
    password: str | None = None

    @property
    def url(self) -> str:
        auth = ""
        if self.username:
            auth = quote(self.username, safe="")
            if self.password:
                auth += f":{quote(self.password, safe='')}"
            auth += "@"
        return f"{self.scheme}://{auth}{self.host}:{self.port}"

    def requests_proxies(self) -> dict[str, str]:
        return {"http": self.url, "https": self.url}


def log(message: str) -> None:
    """统一日志前缀；输出到 stderr，避免污染 stdout 的机器可读结果。

    stdout 会被调用方当作结构化输出解析（例如 factor_pipeline 的 JSON +
    STATUS=ok），日志必须走 stderr，否则 JSON.parse 会失败。
    """
    print(f"[net_proxy] {message}", file=sys.stderr, flush=True)


def parse_proxy_url(raw: str) -> ProxyConfig:
    """解析代理 URL；缺少协议时按 http 处理，端口必须显式给出。"""
    text = raw.strip()
    if not text:
        raise ValueError("empty proxy URL")
    if "://" not in text:
        text = f"http://{text}"
    parts = urlsplit(text)
    scheme = parts.scheme.lower()
    if scheme not in SUPPORTED_SCHEMES:
        raise ValueError(
            f"unsupported proxy scheme {scheme!r}; expected one of {SUPPORTED_SCHEMES}"
        )
    host = parts.hostname
    if not host:
        raise ValueError(f"proxy URL has no host: {raw!r}")
    try:
        port = parts.port
    except ValueError as exc:
        raise ValueError(f"invalid proxy port in {raw!r}: {exc}") from exc
    if port is None:
        raise ValueError(f"proxy URL must include an explicit port: {raw!r}")
    return ProxyConfig(
        scheme=scheme,
        host=host,
        port=port,
        username=unquote(parts.username) if parts.username is not None else None,
        password=unquote(parts.password) if parts.password is not None else None,
    )


def _is_disabled(environ: Mapping[str, str]) -> bool:
    return environ.get("STOCK_PROXY_DISABLE", "").strip().lower() in {
        "1",
        "true",
        "yes",
        "on",
    }


def _first_env(environ: Mapping[str, str]) -> tuple[str, str] | None:
    for key in PROXY_URL_ENV_KEYS:
        value = environ.get(key, "").strip()
        if value:
            return key, value
    return None


def _probe_local_port(host: str, port: int, timeout: float = 0.25) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def resolve_proxy(
    environ: Mapping[str, str] | None = None,
    candidates: tuple[tuple[str, int], ...] = DEFAULT_PROXY_CANDIDATES,
    probe: Callable[[str, int], bool] = _probe_local_port,
) -> ProxyConfig | None:
    """确定本次出网使用的代理；显式配置非法时抛错而不是静默直连。"""
    env = os.environ if environ is None else environ
    if _is_disabled(env):
        return None
    found = _first_env(env)
    if found is not None:
        key, value = found
        try:
            return parse_proxy_url(value)
        except ValueError as exc:
            raise ValueError(f"invalid proxy configuration in {key}: {exc}") from exc
    for host, port in candidates:
        if probe(host, port):
            return ProxyConfig(scheme="http", host=host, port=port)
    return None


def apply_proxy_env(config: ProxyConfig) -> None:
    """把代理写入环境变量，供 requests / akshare / urllib 使用。"""
    url = config.url
    for key in ("HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"):
        os.environ[key] = url
    existing = os.environ.get("NO_PROXY") or os.environ.get("no_proxy") or ""
    hosts = [item.strip() for item in existing.split(",") if item.strip()]
    for host in LOCAL_NO_PROXY_HOSTS:
        if host not in hosts:
            hosts.append(host)
    no_proxy = ",".join(hosts)
    os.environ["NO_PROXY"] = no_proxy
    os.environ["no_proxy"] = no_proxy


def _socks_proxy_type(scheme: str) -> int:
    try:
        import socks
    except ImportError as exc:  # pragma: no cover - depends on env
        raise RuntimeError(
            "PySocks is required for baostock proxy support; install with: pip install PySocks"
        ) from exc
    if scheme in ("socks5", "socks5h"):
        return socks.PROXY_TYPE_SOCKS5
    if scheme in ("socks4", "socks4a"):
        return socks.PROXY_TYPE_SOCKS4
    return socks.PROXY_TYPE_HTTP


class ProxiedSocketModule:
    """替身 `socket` 模块：仅 baostock.util.socketutil 命名空间内可见。

    通过替换模块属性（而不是 monkeypatch 全局 `socket.socket`），
    其他库的本地连接（例如本地 WebSocket）不受影响。
    """

    AF_INET = socket.AF_INET
    SOCK_STREAM = socket.SOCK_STREAM

    def __init__(self, config: ProxyConfig) -> None:
        self._config = config

    def __getattr__(self, name: str) -> object:
        return getattr(socket, name)

    def socket(self, *args: object, **kwargs: object) -> object:
        import socks

        sock = socks.socksocket(*args, **kwargs)  # type: ignore[arg-type]
        sock.set_proxy(
            _socks_proxy_type(self._config.scheme),
            self._config.host,
            self._config.port,
            rdns=True,
            username=self._config.username,
            password=self._config.password,
        )
        timeout = socket.getdefaulttimeout()
        if timeout is not None:
            sock.settimeout(timeout)
        return sock


def patch_baostock_socket(config: ProxyConfig) -> bool:
    """让 baostock 的裸 socket 走代理；未安装 baostock 时返回 False。"""
    try:
        import baostock.util.socketutil as socketutil
    except ImportError:
        return False
    socketutil.socket = ProxiedSocketModule(config)  # type: ignore[assignment]
    return True


def configure_network(service: str = "python") -> ProxyConfig | None:
    """在任一采集脚本启动时调用：设置环境变量并接管 baostock socket。"""
    config = resolve_proxy()
    if config is None:
        log(f"{service}: direct connection (no proxy configured or detected)")
        return None
    apply_proxy_env(config)
    baostock_ok = patch_baostock_socket(config)
    scope = "env + baostock socket" if baostock_ok else "env only (baostock not loaded)"
    log(f"{service}: via {config.url} [{scope}]")
    return config


def _check_http(config: ProxyConfig, url: str) -> tuple[bool, str]:
    try:
        import requests
    except ImportError:
        return False, "requests is not installed"
    try:
        response = requests.get(url, proxies=config.requests_proxies(), timeout=10)
        return response.ok, f"HTTP {response.status_code}"
    except Exception as exc:  # noqa: BLE001 - report the failure instead of raising
        return False, f"{type(exc).__name__}: {exc}"


def _check_baostock(config: ProxyConfig) -> tuple[bool, str]:
    try:
        from baostock.common import contants as cons
    except ImportError:
        return False, "baostock is not installed"
    host = str(cons.BAOSTOCK_SERVER_IP)
    port = int(cons.BAOSTOCK_SERVER_PORT)
    sock = ProxiedSocketModule(config).socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.settimeout(10)
        sock.connect((host, port))  # type: ignore[attr-defined]
        return True, f"TCP {host}:{port} connected"
    except Exception as exc:  # noqa: BLE001 - report the failure instead of raising
        return False, f"{type(exc).__name__}: {exc}"
    finally:
        close = getattr(sock, "close", None)
        if callable(close):
            close()


def _run_check(url: str) -> int:
    try:
        config = resolve_proxy()
    except ValueError as exc:
        print(f"[net_proxy] {exc}", file=sys.stderr)
        return 1
    if config is None:
        print(
            "[net_proxy] no proxy configured or detected (set STOCK_PROXY_URL to override)",
            file=sys.stderr,
        )
        return 1
    apply_proxy_env(config)
    log(f"using proxy {config.url}")
    http_ok, http_detail = _check_http(config, url)
    log(f"http check ({url}): {'OK' if http_ok else 'FAIL'} - {http_detail}")
    bs_ok, bs_detail = _check_baostock(config)
    log(f"baostock socket check: {'OK' if bs_ok else 'FAIL'} - {bs_detail}")
    return 0 if (http_ok and bs_ok) else 1


def main() -> int:
    parser = argparse.ArgumentParser(description="Inspect / verify the data-fetch proxy")
    parser.add_argument(
        "--check",
        action="store_true",
        help="verify HTTP and baostock connectivity through the resolved proxy",
    )
    parser.add_argument("--url", default=HTTP_CHECK_URL, help="HTTP URL used by --check")
    args = parser.parse_args()
    if args.check:
        return _run_check(args.url)
    try:
        config = resolve_proxy()
    except ValueError as exc:
        print(f"[net_proxy] {exc}", file=sys.stderr)
        return 1
    if config is None:
        print("direct connection (no proxy configured or detected)")
        return 0
    print(config.url)
    return 0


if __name__ == "__main__":
    sys.exit(main())
