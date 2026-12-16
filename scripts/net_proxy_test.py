#!/usr/bin/env python3
"""Unit tests for net_proxy (no network access required)."""
from __future__ import annotations

import os
import socket
import sys
import unittest
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

import net_proxy  # noqa: E402
from net_proxy import ProxyConfig, parse_proxy_url, resolve_proxy  # noqa: E402


class ParseProxyUrlTest(unittest.TestCase):
    def test_http_url(self) -> None:
        config = parse_proxy_url("http://127.0.0.1:10808")
        self.assertEqual((config.scheme, config.host, config.port), ("http", "127.0.0.1", 10808))
        self.assertEqual(config.url, "http://127.0.0.1:10808")

    def test_bare_host_port_defaults_to_http(self) -> None:
        config = parse_proxy_url("127.0.0.1:7890")
        self.assertEqual(config.scheme, "http")
        self.assertEqual(config.port, 7890)

    def test_socks5_with_credentials(self) -> None:
        config = parse_proxy_url("socks5://user:pass@127.0.0.1:1080")
        self.assertEqual(config.scheme, "socks5")
        self.assertEqual(config.username, "user")
        self.assertEqual(config.password, "pass")
        self.assertEqual(config.url, "socks5://user:pass@127.0.0.1:1080")
        self.assertEqual(
            config.requests_proxies(),
            {
                "http": "socks5://user:pass@127.0.0.1:1080",
                "https": "socks5://user:pass@127.0.0.1:1080",
            },
        )

    def test_rejects_unsupported_scheme(self) -> None:
        with self.assertRaises(ValueError):
            parse_proxy_url("ftp://127.0.0.1:21")

    def test_percent_encoded_credentials(self) -> None:
        config = parse_proxy_url("socks5://u%40x:p%3Ass@127.0.0.1:1080")
        self.assertEqual(config.username, "u@x")
        self.assertEqual(config.password, "p:ss")
        self.assertEqual(config.url, "socks5://u%40x:p%3Ass@127.0.0.1:1080")
        self.assertEqual(
            config.requests_proxies()["https"],
            "socks5://u%40x:p%3Ass@127.0.0.1:1080",
        )

    def test_requires_explicit_port(self) -> None:
        with self.assertRaises(ValueError):
            parse_proxy_url("http://127.0.0.1")


class ResolveProxyTest(unittest.TestCase):
    def test_explicit_stock_proxy_wins(self) -> None:
        env = {
            "STOCK_PROXY_URL": "socks5://127.0.0.1:10809",
            "HTTP_PROXY": "http://127.0.0.1:7890",
        }
        probes: list[tuple[str, int]] = []

        def probe(host: str, port: int) -> bool:
            probes.append((host, port))
            return True

        config = resolve_proxy(environ=env, probe=probe)
        self.assertIsNotNone(config)
        assert config is not None
        self.assertEqual((config.scheme, config.port), ("socks5", 10809))
        self.assertEqual(probes, [])

    def test_standard_env_fallback(self) -> None:
        env = {"HTTPS_PROXY": "http://127.0.0.1:7890"}
        config = resolve_proxy(environ=env, probe=lambda *_: False)
        assert config is not None
        self.assertEqual((config.host, config.port), ("127.0.0.1", 7890))

    def test_invalid_explicit_env_raises(self) -> None:
        with self.assertRaises(ValueError) as ctx:
            resolve_proxy(environ={"STOCK_PROXY_URL": "ftp://127.0.0.1:21"})
        self.assertIn("STOCK_PROXY_URL", str(ctx.exception))

    def test_disable_flag_returns_none(self) -> None:
        env = {
            "STOCK_PROXY_DISABLE": "1",
            "STOCK_PROXY_URL": "http://127.0.0.1:10808",
        }
        self.assertIsNone(resolve_proxy(environ=env, probe=lambda *_: True))

    def test_auto_detect_picks_first_open_candidate(self) -> None:
        candidates = (("127.0.0.1", 10808), ("127.0.0.1", 7890))
        config = resolve_proxy(
            environ={},
            candidates=candidates,
            probe=lambda host, port: port == 7890,
        )
        assert config is not None
        self.assertEqual((config.scheme, config.host, config.port), ("http", "127.0.0.1", 7890))

    def test_no_open_port_returns_none(self) -> None:
        self.assertIsNone(resolve_proxy(environ={}, probe=lambda *_: False))


class ApplyProxyEnvTest(unittest.TestCase):
    def test_sets_upper_lower_and_merges_no_proxy(self) -> None:
        with mock.patch.dict(os.environ, {"NO_PROXY": "corp.local"}, clear=True):
            net_proxy.apply_proxy_env(ProxyConfig("http", "127.0.0.1", 10808))
            for key in ("HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"):
                self.assertEqual(os.environ[key], "http://127.0.0.1:10808")
            entries = os.environ["NO_PROXY"].split(",")
            for host in ("corp.local", "localhost", "127.0.0.1", "::1"):
                self.assertIn(host, entries)
            self.assertEqual(os.environ["no_proxy"], os.environ["NO_PROXY"])


class SocketShimTest(unittest.TestCase):
    def test_shim_creates_proxied_socket(self) -> None:
        import socks

        shim = net_proxy.ProxiedSocketModule(ProxyConfig("socks5", "127.0.0.1", 10808))
        sock = shim.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            self.assertIsInstance(sock, socks.socksocket)
            proxy = getattr(sock, "proxy")
            self.assertEqual(proxy[0], socks.PROXY_TYPE_SOCKS5)
            self.assertEqual(proxy[1], "127.0.0.1")
            self.assertEqual(proxy[2], 10808)
        finally:
            sock.close()
        self.assertEqual(shim.AF_INET6, socket.AF_INET6)  # __getattr__ delegation

    def test_shim_applies_default_timeout(self) -> None:
        shim = net_proxy.ProxiedSocketModule(ProxyConfig("http", "127.0.0.1", 10808))
        with mock.patch("socket.getdefaulttimeout", return_value=7.0):
            sock = shim.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            self.assertEqual(getattr(sock, "_timeout"), 7.0)
        finally:
            sock.close()

    def test_patch_baostock_socket_replaces_module_socket(self) -> None:
        try:
            import baostock.util.socketutil as socketutil
        except ImportError:
            self.skipTest("baostock not installed")
        original = socketutil.socket
        try:
            self.assertTrue(net_proxy.patch_baostock_socket(ProxyConfig("http", "127.0.0.1", 10808)))
            self.assertIsInstance(socketutil.socket, net_proxy.ProxiedSocketModule)
        finally:
            socketutil.socket = original


class ConfigureNetworkTest(unittest.TestCase):
    def test_disabled_is_noop(self) -> None:
        with mock.patch.dict(os.environ, {"STOCK_PROXY_DISABLE": "1"}, clear=True):
            self.assertIsNone(net_proxy.configure_network("test"))
            self.assertNotIn("HTTP_PROXY", os.environ)


if __name__ == "__main__":
    unittest.main(verbosity=2)
