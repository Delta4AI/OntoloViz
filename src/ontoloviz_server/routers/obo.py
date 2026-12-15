"""OBO ingestion endpoints.

Two surfaces:

  * ``POST /api/obo/parse`` — accepts an OBO file body and returns the parsed
    ontology in the same shape the frontend builds locally from TSV uploads.
  * ``GET  /api/obo/fetch?url=…`` — proxies a remote OBO fetch (CORS-safe),
    refuses hosts that are not public, enforces a size cap, and returns the
    parsed result.

Parsing itself is delegated to ``ontoloviz_server.obo_parser`` so it stays
unit-testable without spinning the HTTP stack.

The ``/fetch`` route memoises results in a small in-process LRU+TTL cache
keyed on ``(url, root_id, min_node_size)``. OBO Foundry releases are daily
at most, so re-downloading 50–150 MB on every preset click is wasteful.
The cache is cleared by process restart — no disk persistence.
"""

from __future__ import annotations

import asyncio
import ipaddress
import logging
import socket
from collections import OrderedDict
from dataclasses import dataclass
from time import monotonic

import httpx
from fastapi import APIRouter, HTTPException, Query
from starlette.concurrency import run_in_threadpool

from ..obo_parser import parse_obo
from ..schemas import Ontology, ParseObooRequest

router = APIRouter(tags=["obo"])
logger = logging.getLogger(__name__)

# Per network operation (connect, each read); _FETCH_DEADLINE bounds the whole
# download so a slow drip cannot hold a worker forever.
_FETCH_TIMEOUT = 30.0
_FETCH_DEADLINE = 300.0
_MAX_REDIRECTS = 5
# 150 MB cap. Covers HPO/GO/MONDO/UBERON comfortably and chebi_lite (~53 MB);
# the full `chebi.obo` (~260 MB) is still rejected — that release ships
# structures/formulas we don't visualize.
_MAX_BYTES = 150 * 1024 * 1024

_CACHE_TTL_SECONDS = 24 * 60 * 60
_CACHE_MAX_ENTRIES = 8


@dataclass(frozen=True)
class _CacheEntry:
    ontology: Ontology
    inserted_at: float


_CacheKey = tuple[str, str | None, int | None]
_cache: OrderedDict[_CacheKey, _CacheEntry] = OrderedDict()


def _cache_get(key: _CacheKey) -> Ontology | None:
    """Return the cached ontology if fresh; evict and miss otherwise."""
    entry = _cache.get(key)
    if entry is None:
        return None
    if monotonic() - entry.inserted_at > _CACHE_TTL_SECONDS:
        _cache.pop(key, None)
        return None
    _cache.move_to_end(key)  # LRU touch
    return entry.ontology


def _cache_put(key: _CacheKey, ontology: Ontology) -> None:
    _cache[key] = _CacheEntry(ontology=ontology, inserted_at=monotonic())
    _cache.move_to_end(key)
    while len(_cache) > _CACHE_MAX_ENTRIES:
        _cache.popitem(last=False)


def _reset_cache() -> None:
    """Test helper — drop all cached entries."""
    _cache.clear()


@router.post("/parse", response_model=Ontology)
def parse_obo_endpoint(payload: ParseObooRequest) -> Ontology:
    """Parse an OBO document and return the resulting ontology."""
    if not payload.text.strip():
        raise HTTPException(status_code=400, detail="empty OBO body")
    return parse_obo(
        payload.text,
        root_id=payload.root_id,
        min_node_size=payload.min_node_size,
    )


@router.get("/fetch", response_model=Ontology)
async def fetch_obo(
    url: str,
    root_id: str | None = Query(default=None, alias="rootId"),
    min_node_size: int | None = Query(default=None, alias="minNodeSize", ge=1),
) -> Ontology:
    """Fetch an OBO file from ``url`` and return the parsed ontology.

    Optional ``rootId`` / ``minNodeSize`` query params mirror the desktop
    GUI's per-ontology overrides (e.g. HPO → ``HP:0000118``) so the web
    client can produce the same per-system subtree split.

    Results are cached for 24h keyed on ``(url, root_id, min_node_size)``;
    a second request for the same triple returns immediately without
    re-downloading or re-parsing.
    """
    if not url:
        raise HTTPException(status_code=400, detail="url query parameter required")
    _require_http_scheme(url)

    cache_key: _CacheKey = (url, root_id, min_node_size)
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    try:
        async with asyncio.timeout(_FETCH_DEADLINE):
            body = await _download(httpx.URL(url))
    except (httpx.HTTPError, TimeoutError) as exc:
        logger.warning("OBO fetch from %s failed: %r", url, exc)
        raise HTTPException(status_code=502, detail="could not fetch the OBO file") from exc

    try:
        text = body.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise HTTPException(status_code=415, detail="OBO body is not utf-8") from exc

    ontology = await run_in_threadpool(
        parse_obo, text, root_id=root_id, min_node_size=min_node_size
    )
    _cache_put(cache_key, ontology)
    return ontology


def _require_http_scheme(url: str | httpx.URL) -> None:
    if not str(url).startswith(("http://", "https://")):
        raise HTTPException(status_code=400, detail="url must be http(s)")


async def _resolve(host: str) -> list[str]:
    infos = await asyncio.get_running_loop().getaddrinfo(
        host, None, type=socket.SOCK_STREAM
    )
    return [str(info[4][0]) for info in infos]


async def _require_public_host(url: httpx.URL) -> None:
    """Reject URLs whose host is, or resolves to, a non-public address.

    The endpoint is an unauthenticated proxy; without this it reaches loopback,
    the LAN and cloud metadata (169.254.169.254) on the server's behalf.
    """
    # shortcut: httpx resolves the host again when it connects, so a DNS-rebinding
    # host can still swap in a private address after this check;
    # upgrade: pin the vetted IP in a custom transport once the endpoint is reachable
    # without the d4-apps nginx in front, or if fetch logs show rebinding attempts;
    # review-by: 2027-03-15
    host = url.host
    try:
        addresses = [host] if _is_ip_literal(host) else await _resolve(host)
    except OSError as exc:
        logger.warning("OBO fetch could not resolve %s: %r", host, exc)
        raise HTTPException(status_code=502, detail="could not resolve the OBO host") from exc
    if not addresses or not all(_is_public(a) for a in addresses):
        raise HTTPException(status_code=400, detail="url must point to a public host")


def _is_ip_literal(host: str) -> bool:
    try:
        ipaddress.ip_address(host)
    except ValueError:
        return False
    return True


def _is_public(address: str) -> bool:
    ip = ipaddress.ip_address(address.split("%", 1)[0])  # drop an IPv6 zone id
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return ip.is_global


async def _download(url: httpx.URL) -> bytes:
    """GET ``url``, following redirects by hand so every hop is vetted.

    The body is streamed and counted after decompression, so neither a huge
    file nor a gzip bomb is buffered past ``_MAX_BYTES``.
    """
    async with httpx.AsyncClient(timeout=_FETCH_TIMEOUT) as client:
        for _ in range(_MAX_REDIRECTS + 1):
            await _require_public_host(url)
            async with client.stream("GET", url) as resp:
                if resp.is_redirect:
                    url = url.join(resp.headers["location"])
                    _require_http_scheme(url)
                    continue
                if resp.status_code != 200:
                    raise HTTPException(
                        status_code=502,
                        detail=f"OBO host answered HTTP {resp.status_code}",
                    )
                chunks: list[bytes] = []
                size = 0
                async for chunk in resp.aiter_bytes():
                    size += len(chunk)
                    if size > _MAX_BYTES:
                        raise HTTPException(
                            status_code=413,
                            detail=f"OBO file exceeds {_MAX_BYTES // (1024 * 1024)} MB cap",
                        )
                    chunks.append(chunk)
                return b"".join(chunks)
    raise HTTPException(status_code=502, detail="too many redirects")
