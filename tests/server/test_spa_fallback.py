"""The SPA fallback must only serve files from inside the bundled web_dist."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from ontoloviz_server import main


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    dist = tmp_path / "pkg" / "web_dist"
    dist.mkdir(parents=True)
    (dist / "index.html").write_text("INDEX")
    (dist / "favicon.svg").write_text("ICON")
    (tmp_path / "pkg" / "secret.txt").write_text("SECRET")
    monkeypatch.setattr(main, "files", lambda _pkg: tmp_path / "pkg")
    app = FastAPI()
    main._mount_web_frontend(app)
    return TestClient(app)


def test_serves_bundled_file(client: TestClient) -> None:
    assert client.get("/favicon.svg").text == "ICON"


def test_absolute_path_falls_back_to_index(client: TestClient, tmp_path: Path) -> None:
    # A doubled slash makes the route see an absolute path.
    secret = tmp_path / "pkg" / "secret.txt"
    res = client.get(f"http://testserver/{secret}")
    assert res.text == "INDEX"


def test_encoded_parent_path_falls_back_to_index(client: TestClient) -> None:
    # httpx keeps %2e%2e; Starlette decodes it to ../ for the route.
    res = client.get("http://testserver/%2e%2e/secret.txt")
    assert res.text == "INDEX"
