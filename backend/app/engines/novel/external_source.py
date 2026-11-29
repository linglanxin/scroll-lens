from __future__ import annotations

import ipaddress
import json
import re
import socket
from typing import Any
from urllib.parse import urlparse

import httpx
from bs4 import BeautifulSoup

URL_RE = re.compile(r"https?://[^\s<>\"'\]）)]+", re.IGNORECASE)
BRACKET_TITLE_RE = re.compile(r"《([^》]{1,80})》")
AUTHOR_RE = re.compile(r"(?:作者|著)[：:\s]+([^\s，,。|/\n]{1,40})")
CHAPTER_HINT_RE = re.compile(r"第\s*(\d{1,5})\s*章")
BOOK_ID_RE = re.compile(r"(?:/page/|/info/|/book/|book_id=)(\d{4,20})")
CHAPTER_COUNT_RE = re.compile(r"(?:共|已更新至?|连载至)\s*(\d{1,5})\s*章")
TITLE_SUFFIX_RE = re.compile(
    r"[\s_\-|]+(?:番茄小说官网|番茄小说|起点中文网|起点读书|免费在线阅读|全文免费阅读|最新章节).*$"
)


def _is_public_ip(ip_str: str) -> bool:
    try:
        ip_obj = ipaddress.ip_address(ip_str)
    except ValueError:
        return False
    return not (
        ip_obj.is_private
        or ip_obj.is_loopback
        or ip_obj.is_link_local
        or ip_obj.is_multicast
        or ip_obj.is_reserved
        or ip_obj.is_unspecified
    )


def _is_safe_public_url(url: str) -> bool:
    try:
        parsed = urlparse(url.strip())
    except Exception:
        return False
    if parsed.scheme.lower() not in ("http", "https"):
        return False
    host = (parsed.hostname or "").strip().lower()
    if not host or host == "localhost" or host.endswith(".local") or host.endswith(".internal"):
        return False

    # Reject direct non-public literal IPs
    try:
        ipaddress.ip_address(host)
        return _is_public_ip(host)
    except ValueError:
        pass

    # Best-effort DNS check to block loopback / private network targets
    try:
        infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80))
        if not infos:
            return False
        for info in infos:
            addr = info[4][0]
            if not _is_public_ip(addr):
                return False
    except OSError:
        # Unknown DNS error; let caller handle network failure cleanly, unless host is obviously numeric
        return False

    return True


def _detect_platform(text: str, url: str) -> str:
    combined = f"{url} {text}".lower()
    if "fanqienovel.com" in combined or "changdunovel.com" in combined or "番茄" in text:
        return "fanqie"
    if "qidian.com" in combined or "起点" in text:
        return "qidian"
    return "other"


def _clean_title(raw: str) -> str:
    cleaned = re.sub(r"\s+", " ", (raw or "")).strip()
    cleaned = TITLE_SUFFIX_RE.sub("", cleaned).strip("《》 \t\r\n")
    return cleaned[:100]


def parse_share_text_locally(raw_input: str) -> dict[str, Any]:
    """Parse pasted share links, share codes, or book titles locally without network."""
    text = (raw_input or "").strip()
    url_match = URL_RE.search(text)
    source_url = url_match.group(0).rstrip(".,;!?，。；！？") if url_match else ""
    platform = _detect_platform(text, source_url)

    book_id = ""
    if source_url:
        bid_m = BOOK_ID_RE.search(source_url)
        if bid_m:
            book_id = bid_m.group(1)

    title = ""
    title_m = BRACKET_TITLE_RE.search(text)
    if title_m:
        title = _clean_title(title_m.group(1))
    elif not source_url and "\n" not in text and 1 <= len(text) <= 60:
        title = _clean_title(text)

    author = ""
    auth_m = AUTHOR_RE.search(text)
    if auth_m:
        author = auth_m.group(1).strip()

    ch_hint = 0
    ch_m = CHAPTER_HINT_RE.search(text)
    if ch_m:
        ch_hint = int(ch_m.group(1))

    snippet = URL_RE.sub("", text).strip()
    snippet = re.sub(r"\s+", " ", snippet)[:400]

    return {
        "source_platform": platform,
        "source_url": source_url,
        "book_id": book_id,
        "title": title,
        "author": author,
        "synopsis": "",
        "cover_url_remote": "",
        "total_chapters": ch_hint,
        "read_progress_ch": ch_hint,
        "snippet": snippet,
    }


def _extract_html_metadata(html: str, parsed: dict[str, Any]) -> None:
    soup = BeautifulSoup(html, "lxml")

    def meta_val(*selectors: tuple[str, str]) -> str:
        for attr, key in selectors:
            tag = soup.find("meta", attrs={attr: key})
            if tag and tag.get("content"):
                val = str(tag["content"]).strip()
                if val:
                    return val
        return ""

    og_book_name = meta_val(("property", "og:novel:book_name"))
    og_title = meta_val(("property", "og:title"), ("name", "title"))
    page_title = soup.title.string.strip() if soup.title and soup.title.string else ""
    candidate_title = og_book_name or og_title or page_title
    if candidate_title:
        cleaned = _clean_title(candidate_title)
        if cleaned:
            parsed["title"] = cleaned

    og_author = meta_val(("property", "og:novel:author"), ("name", "author"))
    if og_author:
        parsed["author"] = og_author[:60]

    og_desc = meta_val(("property", "og:description"), ("name", "description"))
    if og_desc:
        parsed["synopsis"] = re.sub(r"\s+", " ", og_desc).strip()[:1200]
        cnt_m = CHAPTER_COUNT_RE.search(og_desc)
        if cnt_m:
            parsed["total_chapters"] = max(int(parsed.get("total_chapters") or 0), int(cnt_m.group(1)))

    og_image = meta_val(("property", "og:image"), ("name", "og:image"))
    if og_image and og_image.startswith(("http://", "https://")):
        parsed["cover_url_remote"] = og_image

    # JSON-LD fallback if present
    for script in soup.find_all("script", attrs={"type": "application/ld+json"}):
        raw_json = (script.string or "").strip()
        if not raw_json:
            continue
        try:
            ld = json.loads(raw_json)
        except Exception:
            continue
        items = ld if isinstance(ld, list) else [ld]
        for obj in items:
            if not isinstance(obj, dict):
                continue
            if not parsed["title"] and isinstance(obj.get("name"), str):
                parsed["title"] = _clean_title(obj["name"])
            if not parsed["author"]:
                au = obj.get("author")
                if isinstance(au, dict) and isinstance(au.get("name"), str):
                    parsed["author"] = au["name"].strip()[:60]
                elif isinstance(au, str):
                    parsed["author"] = au.strip()[:60]
            if not parsed["synopsis"] and isinstance(obj.get("description"), str):
                parsed["synopsis"] = re.sub(r"\s+", " ", obj["description"]).strip()[:1200]
            if not parsed["cover_url_remote"] and isinstance(obj.get("image"), str):
                img = obj["image"].strip()
                if img.startswith(("http://", "https://")):
                    parsed["cover_url_remote"] = img


async def _polite_fetch_html(url: str, timeout: float) -> str:
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
        ),
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9",
    }
    async with httpx.AsyncClient(follow_redirects=True, timeout=timeout) as client:
        resp = await client.get(url, headers=headers)
        if not _is_safe_public_url(str(resp.url)):
            return ""
        resp.raise_for_status()
        return resp.text[:512_000]


async def fetch_public_cover_bytes(cover_url: str | None, timeout: float = 8.0) -> tuple[bytes, str] | None:
    if not cover_url or not _is_safe_public_url(cover_url):
        return None
    try:
        async with httpx.AsyncClient(follow_redirects=True, timeout=timeout) as client:
            resp = await client.get(
                cover_url,
                headers={"User-Agent": "ScrollLens/1.0 (+cover-preview)"},
            )
            if not _is_safe_public_url(str(resp.url)):
                return None
            resp.raise_for_status()
            ctype = (resp.headers.get("content-type") or "").lower()
            if not ctype.startswith("image/"):
                return None
            raw = resp.content
            if not raw or len(raw) > 5 * 1024 * 1024:
                return None
            if "png" in ctype:
                ext = ".png"
            elif "webp" in ctype:
                ext = ".webp"
            else:
                ext = ".jpg"
            return raw, ext
    except Exception:
        return None


async def resolve_external_book(raw_input: str, timeout: float = 8.0) -> dict[str, Any]:
    """
    Resolve a Fanqie / Qidian share text, URL, or book title into public metadata.
    Never scrapes gated chapter bodies and degrades gracefully if blocked or offline.
    """
    parsed = parse_share_text_locally(raw_input)
    source_url = parsed["source_url"]
    fetched_remote = False
    note = ""

    if source_url:
        if not _is_safe_public_url(source_url):
            note = "链接地址非公开公网 URL，已跳过远端抓取，可手动补全书名与作者。"
        else:
            try:
                html = await _polite_fetch_html(source_url, timeout=timeout)
                if html:
                    _extract_html_metadata(html, parsed)
                    fetched_remote = bool(parsed["title"] or parsed["synopsis"])
                if not fetched_remote:
                    note = "页面受反爬限制或未提供公开元信息，请核对或手动补全书名后加入书架。"
            except Exception:
                note = "无法直连该外部页面（可能受平台反爬或网络限制），已根据分享文本识别，请确认书名。"
    else:
        note = "已按书名/分享口令识别；建议顺手填上当前已读章节号，开启防剧透伴读。"

    return {
        **parsed,
        "fetched_remote": fetched_remote,
        "note": note,
    }
