from __future__ import annotations

import base64
from typing import AsyncIterator

import pytest

from app.engines.novel.external_source import (
    _is_safe_public_url,
    parse_share_text_locally,
    resolve_external_book,
)
from app.llm.base import BaseLLMAdapter, LLMMessage, StreamEvent, ToolDefinition


def test_parse_share_text_and_ssrf_guard() -> None:
    fq = parse_share_text_locally(
        "我在番茄小说看《十日终焉》，作者：杀虫队队员，看到第128章 https://fanqienovel.com/page/7143038691944959011"
    )
    assert fq["source_platform"] == "fanqie"
    assert fq["book_id"] == "7143038691944959011"
    assert fq["title"] == "十日终焉"
    assert fq["author"] == "杀虫队队员"
    assert fq["read_progress_ch"] == 128

    qd = parse_share_text_locally(
        "我在起点读书看《诡秘之主》 https://www.qidian.com/book/1010868264/"
    )
    assert qd["source_platform"] == "qidian"
    assert qd["book_id"] == "1010868264"
    assert qd["title"] == "诡秘之主"

    plain = parse_share_text_locally("宿命之环")
    assert plain["title"] == "宿命之环"
    assert plain["source_platform"] == "other"

    assert not _is_safe_public_url("http://127.0.0.1:8000/admin")
    assert not _is_safe_public_url("http://169.254.169.254/latest/meta-data")
    assert not _is_safe_public_url("http://localhost/secret")
    assert not _is_safe_public_url("file:///etc/passwd")


@pytest.mark.asyncio
async def test_resolve_external_book_remote_and_graceful_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        "app.engines.novel.external_source._is_safe_public_url",
        lambda url: url.startswith("https://"),
    )

    async def fake_fetch(url: str, timeout: float) -> str:
        return """
        <html>
          <head>
            <title>十日终焉_番茄小说官网</title>
            <meta property="og:title" content="十日终焉_番茄小说官网" />
            <meta property="og:novel:author" content="杀虫队队员" />
            <meta property="og:description" content="当世界坠入终焉游戏，齐夏必须破局。连载至 820 章" />
            <meta property="og:image" content="https://cdn.example.com/cover.jpg" />
          </head>
        </html>
        """

    monkeypatch.setattr("app.engines.novel.external_source._polite_fetch_html", fake_fetch)
    res = await resolve_external_book("https://fanqienovel.com/page/7143038691944959011")
    assert res["fetched_remote"] is True
    assert res["source_platform"] == "fanqie"
    assert res["title"] == "十日终焉"
    assert res["author"] == "杀虫队队员"
    assert res["total_chapters"] == 820
    assert res["cover_url_remote"] == "https://cdn.example.com/cover.jpg"

    async def failing_fetch(url: str, timeout: float) -> str:
        raise RuntimeError("403 Forbidden")

    monkeypatch.setattr("app.engines.novel.external_source._polite_fetch_html", failing_fetch)
    fallback = await resolve_external_book(
        "推荐一本《道诡异仙》 https://www.qidian.com/book/1031940621/"
    )
    assert fallback["fetched_remote"] is False
    assert fallback["title"] == "道诡异仙"
    assert fallback["source_platform"] == "qidian"
    assert fallback["note"]


class _CaptureImageAdapter(BaseLLMAdapter):
    def __init__(self) -> None:
        super().__init__("https://mock.local/v1", "sk-mock", "vision-mock")
        self.captured_messages: list[LLMMessage] = []
        self.captured_system: str = ""

    async def stream_chat(
        self,
        messages: list[LLMMessage],
        tools: list[ToolDefinition] | None = None,
        system_prompt: str = "",
        temperature: float = 0.3,
    ) -> AsyncIterator[StreamEvent]:
        self.captured_messages = list(messages)
        self.captured_system = system_prompt
        yield StreamEvent(type="text_delta", text="已收到你在伴读模式下的阅读截图，陈平安当前处于第 120 章阶段。")
        yield StreamEvent(type="done")

    async def fetch_models(self) -> list[str]:
        return ["vision-mock"]


def test_external_book_companion_chat_screenshot_and_upgrade(
    app_client, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = app_client
    reg = client.post(
        "/api/v1/auth/register",
        json={"username": "reader_ext", "password": "password123"},
    ).json()
    hdr = {"Authorization": f"Bearer {reg['access_token']}"}

    prov_id = client.post(
        "/api/v1/providers",
        headers=hdr,
        json={
            "name": "Vision Mock",
            "protocol": "openai_compat",
            "base_url": "https://mock.local/v1",
            "api_key": "sk-mock",
            "model_name": "vision-mock",
        },
    ).json()["id"]

    async def no_cover(url, timeout=8.0):
        return None

    monkeypatch.setattr("app.api.books.fetch_public_cover_bytes", no_cover)

    created = client.post(
        "/api/v1/books/external",
        headers=hdr,
        json={
            "title": "剑来",
            "author": "烽火戏诸侯",
            "source_platform": "qidian",
            "source_url": "https://www.qidian.com/book/1010400217/",
            "synopsis": "大千世界，无奇不有。",
            "read_progress_ch": 120,
        },
    )
    assert created.status_code == 201
    book = created.json()
    book_id = book["id"]
    assert book["source_type"] == "external"
    assert book["source_platform"] == "qidian"
    assert book["has_full_text"] is False
    assert book["read_progress_ch"] == 120

    # Advancing reading progress on external book works without clamping to 0
    patched = client.patch(
        f"/api/v1/books/{book_id}/settings",
        headers=hdr,
        json={"read_progress_ch": 240},
    )
    assert patched.status_code == 200
    assert patched.json()["read_progress_ch"] == 240
    assert patched.json()["total_chapters"] >= 240

    adapter = _CaptureImageAdapter()
    monkeypatch.setattr("app.api.chat.create_adapter", lambda **kwargs: adapter)

    tiny_png = base64.b64encode(b"\x89PNG\r\n\x1a\nfake_png_bytes").decode("ascii")
    with client.stream(
        "POST",
        "/api/v1/chat/stream",
        headers=hdr,
        json={
            "mode": "novel",
            "target_id": book_id,
            "provider_id": prov_id,
            "message": "",
            "images": [{"data_base64": f"data:image/png;base64,{tiny_png}", "mime_type": "image/png"}],
        },
    ) as resp:
        assert resp.status_code == 200
        raw_sse = resp.read().decode("utf-8")

    assert "伴读模式" in adapter.captured_system
    assert "第 240 章" in adapter.captured_system
    assert len(adapter.captured_messages[-1].images) == 1
    assert adapter.captured_messages[-1].images[0].data == b"\x89PNG\r\n\x1a\nfake_png_bytes"
    assert "event: delta" in raw_sse
    assert "event: done" in raw_sse

    # Upgrade external companion book by appending local TXT
    novel_txt = (
        "第1章 惊蛰\n陈平安住在泥瓶巷。\n"
        "第2章 泥瓶巷\n小镇风雪交加。\n"
    ).encode("utf-8")
    upgraded = client.post(
        f"/api/v1/books/{book_id}/append",
        headers=hdr,
        files={"file": ("jianlai.txt", novel_txt, "text/plain")},
    )
    assert upgraded.status_code == 200
    up_book = upgraded.json()["book"]
    assert up_book["source_type"] == "local"
    assert up_book["has_full_text"] is True
    assert up_book["total_chapters"] == 2
