"""Integration tests for the OBO endpoints.

Parser correctness is covered in test_obo_parser.py — here we focus on the
HTTP surface: status codes, request validation, and that the route actually
goes through the parser.
"""

from __future__ import annotations

import httpx
import pytest
from fastapi.testclient import TestClient

from ontoloviz_server.main import app
from ontoloviz_server.routers import obo as obo_router


@pytest.fixture(autouse=True)
def _clear_obo_cache() -> None:
    """Cache leaks between tests would make ordering-dependent flakes."""
    obo_router._reset_cache()


@pytest.fixture(autouse=True)
def _public_dns(monkeypatch: pytest.MonkeyPatch) -> None:
    """Resolve every hostname to a public address; no real DNS in tests."""

    async def _fake_resolve(_host: str) -> list[str]:
        return ["93.184.215.14"]

    monkeypatch.setattr(obo_router, "_resolve", _fake_resolve)


def _serve(monkeypatch: pytest.MonkeyPatch, body: str, calls: dict[str, int] | None = None) -> None:
    """Answer every upstream request with ``body``."""

    async def _fake_send(self, request, **_kw):  # type: ignore[no-untyped-def]
        if calls is not None:
            calls["count"] += 1
        return httpx.Response(200, content=body.encode("utf-8"), request=request)

    monkeypatch.setattr(httpx.AsyncClient, "send", _fake_send)

SAMPLE_OBO = """format-version: 1.4

[Term]
id: X:1
name: Root

[Term]
id: X:2
name: Child
is_a: X:1
"""


def test_parse_returns_ontology() -> None:
    client = TestClient(app)
    res = client.post("/api/obo/parse", json={"text": SAMPLE_OBO})
    assert res.status_code == 200
    body = res.json()
    assert body["format"] == "parent-based"
    assert body["nodeCount"] == 2
    assert "X:1" in body["subtrees"]


def test_parse_rejects_empty_body() -> None:
    client = TestClient(app)
    res = client.post("/api/obo/parse", json={"text": "   \n  "})
    assert res.status_code == 400


def test_fetch_missing_url_400() -> None:
    client = TestClient(app)
    res = client.get("/api/obo/fetch", params={"url": ""})
    assert res.status_code == 400


def test_fetch_rejects_non_http_scheme() -> None:
    client = TestClient(app)
    res = client.get("/api/obo/fetch", params={"url": "file:///etc/passwd"})
    assert res.status_code == 400


def test_fetch_uses_parser(monkeypatch: pytest.MonkeyPatch) -> None:
    _serve(monkeypatch, SAMPLE_OBO)

    client = TestClient(app)
    res = client.get("/api/obo/fetch", params={"url": "https://example.com/x.obo"})
    assert res.status_code == 200
    assert res.json()["nodeCount"] == 2


def test_fetch_upstream_failure_returns_502(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _fake_send(self, request, **_kw):  # type: ignore[no-untyped-def]
        raise httpx.ConnectError("boom at 10.0.0.5:8080")

    monkeypatch.setattr(httpx.AsyncClient, "send", _fake_send)

    client = TestClient(app)
    res = client.get("/api/obo/fetch", params={"url": "https://example.com/x.obo"})
    assert res.status_code == 502
    assert "10.0.0.5" not in res.text, "upstream error details must not leak"


@pytest.mark.parametrize(
    "url",
    [
        "http://127.0.0.1/x.obo",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.1.2.3/x.obo",
        "http://[::1]/x.obo",
        "http://[::ffff:127.0.0.1]/x.obo",
    ],
)
def test_fetch_rejects_non_public_address(monkeypatch: pytest.MonkeyPatch, url: str) -> None:
    calls = {"count": 0}
    _serve(monkeypatch, SAMPLE_OBO, calls)
    res = TestClient(app).get("/api/obo/fetch", params={"url": url})
    assert res.status_code == 400
    assert calls["count"] == 0, "no request may reach a private address"


def test_fetch_rejects_hostname_resolving_to_private(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _private(_host: str) -> list[str]:
        return ["192.168.1.10"]

    monkeypatch.setattr(obo_router, "_resolve", _private)
    calls = {"count": 0}
    _serve(monkeypatch, SAMPLE_OBO, calls)
    res = TestClient(app).get("/api/obo/fetch", params={"url": "https://intranet.example/x.obo"})
    assert res.status_code == 400
    assert calls["count"] == 0


def test_fetch_rejects_redirect_to_private(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[str] = []

    async def _fake_send(self, request, **_kw):  # type: ignore[no-untyped-def]
        seen.append(str(request.url))
        return httpx.Response(302, headers={"location": "http://127.0.0.1/admin"}, request=request)

    monkeypatch.setattr(httpx.AsyncClient, "send", _fake_send)
    res = TestClient(app).get("/api/obo/fetch", params={"url": "https://example.com/x.obo"})
    assert res.status_code == 400
    assert seen == ["https://example.com/x.obo"]


def test_fetch_follows_public_redirect(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _fake_send(self, request, **_kw):  # type: ignore[no-untyped-def]
        if request.url.path == "/old.obo":
            return httpx.Response(301, headers={"location": "/new.obo"}, request=request)
        return httpx.Response(200, content=SAMPLE_OBO.encode(), request=request)

    monkeypatch.setattr(httpx.AsyncClient, "send", _fake_send)
    res = TestClient(app).get("/api/obo/fetch", params={"url": "https://example.com/old.obo"})
    assert res.status_code == 200
    assert res.json()["nodeCount"] == 2


def test_fetch_enforces_size_cap_while_streaming(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(obo_router, "_MAX_BYTES", 10)
    _serve(monkeypatch, SAMPLE_OBO)
    res = TestClient(app).get("/api/obo/fetch", params={"url": "https://example.com/x.obo"})
    assert res.status_code == 413


# ---------------------------------------------------------------------------
# Per-ontology root override flows through both endpoints.
# ---------------------------------------------------------------------------

_HPO_LIKE_BODY = """[Term]
id: HP:0000001
name: All

[Term]
id: HP:0000118
name: Phenotypic abnormality
is_a: HP:0000001

[Term]
id: HP:0000478
name: Abnormality of the eye
is_a: HP:0000118

[Term]
id: HP:0000707
name: Abnormality of the nervous system
is_a: HP:0000118
"""


def test_parse_honours_root_id_alias() -> None:
    client = TestClient(app)
    res = client.post(
        "/api/obo/parse",
        json={"text": _HPO_LIKE_BODY, "rootId": "HP:0000118"},
    )
    assert res.status_code == 200
    body = res.json()
    # Two phenotype-system roots instead of the single HP:0000001 structural root.
    assert set(body["subtrees"].keys()) == {"HP:0000478", "HP:0000707"}


def test_parse_honours_min_node_size() -> None:
    client = TestClient(app)
    res = client.post(
        "/api/obo/parse",
        json={"text": _HPO_LIKE_BODY, "rootId": "HP:0000118", "minNodeSize": 2},
    )
    assert res.status_code == 200
    # Both phenotype-system subtrees have a single node, so both get dropped.
    assert res.json()["subtrees"] == {}


def test_fetch_caches_repeated_calls(monkeypatch: pytest.MonkeyPatch) -> None:
    """A second fetch with the same (url, rootId, minNodeSize) skips the network."""

    calls = {"count": 0}

    _serve(monkeypatch, SAMPLE_OBO, calls)

    client = TestClient(app)
    url = "https://example.com/cached.obo"
    res1 = client.get("/api/obo/fetch", params={"url": url})
    res2 = client.get("/api/obo/fetch", params={"url": url})
    assert res1.status_code == 200
    assert res2.status_code == 200
    assert res1.json() == res2.json()
    assert calls["count"] == 1, "second call should hit the cache"


def test_fetch_cache_keyed_on_root_id(monkeypatch: pytest.MonkeyPatch) -> None:
    """Different overrides for the same URL must not collide in the cache."""

    calls = {"count": 0}

    _serve(monkeypatch, SAMPLE_OBO, calls)

    client = TestClient(app)
    url = "https://example.com/cached.obo"
    client.get("/api/obo/fetch", params={"url": url})
    client.get("/api/obo/fetch", params={"url": url, "rootId": "X:1"})
    assert calls["count"] == 2, "rootId variant must miss the cache"


def test_fetch_threads_root_id_query_param(monkeypatch: pytest.MonkeyPatch) -> None:
    _serve(monkeypatch, _HPO_LIKE_BODY)

    client = TestClient(app)
    res = client.get(
        "/api/obo/fetch",
        params={"url": "https://example.com/hp.obo", "rootId": "HP:0000118"},
    )
    assert res.status_code == 200
    assert set(res.json()["subtrees"].keys()) == {"HP:0000478", "HP:0000707"}
