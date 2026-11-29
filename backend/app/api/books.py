from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Optional

import jwt
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile, status
from fastapi.responses import FileResponse
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel, Field

from app.config import Settings
from app.core.deps import CurrentUser, bearer_scheme, get_app_settings, get_current_user, get_db
from app.core.security import decode_access_token, decrypt_api_key
from app.db.database import Database, get_system_settings_dict, utcnow_iso
from app.engines.novel.cards import (
    VALID_CARD_TYPES,
    discover_key_entities,
    generate_or_update_card,
    list_book_cards,
    serialize_card_row,
    sync_card_to_aliases,
)
from app.engines.novel.external_source import fetch_public_cover_bytes, resolve_external_book
from app.engines.novel.indexer import (
    append_book_chapters,
    ingest_book,
    rebuild_book_fts,
    split_book_volumes,
)
from app.engines.novel.parser import SUPPORTED_NOVEL_EXTENSIONS, parse_novel_bytes
from app.engines.novel.volume_summarizer import VolumeSummarizerManager
from app.llm.factory import create_adapter

router = APIRouter(prefix="/api/v1/books", tags=["books"])


def _require_owned_book(conn: sqlite3.Connection, book_id: int, user_id: int) -> sqlite3.Row:
    row = conn.execute(
        "SELECT * FROM books WHERE id = ? AND user_id = ?",
        (book_id, user_id),
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Book not found")
    return row


def _serialize_book(row: sqlite3.Row) -> dict:
    data = dict(row)
    cover_path = str(data.pop("cover_path", "") or "")
    has_cover = bool(cover_path)
    data["has_cover"] = has_cover
    data["cover_url"] = f"/api/v1/books/{data['id']}/cover" if has_cover else None
    data["source_type"] = str(data.get("source_type") or "local")
    data["source_platform"] = str(data.get("source_platform") or "")
    data["source_url"] = str(data.get("source_url") or "")
    data["synopsis"] = str(data.get("synopsis") or "")
    data["has_full_text"] = int(data.get("total_chars") or 0) > 0
    return data


def _save_book_cover(
    settings: Settings,
    db: Database,
    book_id: int,
    cover_bytes: bytes | None,
    cover_ext: str,
) -> None:
    if not cover_bytes:
        return
    ext = cover_ext if cover_ext in (".jpg", ".png", ".webp") else ".jpg"
    covers_dir = settings.resolved_data_dir() / "covers"
    covers_dir.mkdir(parents=True, exist_ok=True)
    rel_name = f"book_{book_id}{ext}"
    (covers_dir / rel_name).write_bytes(cover_bytes)
    with db.session() as conn:
        conn.execute("UPDATE books SET cover_path = ? WHERE id = ?", (rel_name, book_id))


def _delete_book_cover_file(settings: Settings, cover_path: str) -> None:
    if not cover_path:
        return
    try:
        target = settings.resolved_data_dir() / "covers" / Path(cover_path).name
        if target.exists():
            target.unlink()
    except OSError:
        pass


def _get_summarizer(request: Request) -> VolumeSummarizerManager:
    return request.app.state.summarizer


def _read_upload_with_limit(file: UploadFile, db: Database) -> tuple[str, bytes, int]:
    filename = file.filename or "novel.txt"
    ext = Path(filename).suffix.lower()
    if ext not in SUPPORTED_NOVEL_EXTENSIONS:
        supported = ", ".join(SUPPORTED_NOVEL_EXTENSIONS)
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported novel format '{ext or '(none)'}'. Supported: {supported}",
        )

    with db.session() as conn:
        max_mb = int(get_system_settings_dict(conn)["max_upload_mb"])
    max_bytes = max_mb * 1024 * 1024

    raw = file.file.read(max_bytes + 1)
    if len(raw) > max_bytes:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=f"File exceeds max upload size ({max_mb} MB)",
        )
    if not raw:
        raise HTTPException(status_code=400, detail="Uploaded file is empty")
    return filename, raw, max_bytes


def _parse_novel_bytes(
    filename: str,
    raw: bytes,
    title_override: str | None = None,
    max_uncompressed_bytes: int = 256 * 1024 * 1024,
):
    try:
        return parse_novel_bytes(
            filename,
            raw,
            title_override=title_override,
            max_uncompressed_bytes=max_uncompressed_bytes,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


class BookSettingsUpdate(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=200)
    author: Optional[str] = Field(default=None, max_length=120)
    read_progress_ch: Optional[int] = Field(default=None, ge=0)
    synopsis: Optional[str] = Field(default=None, max_length=4000)
    total_chapters: Optional[int] = Field(default=None, ge=0)


class ExternalBookPreviewRequest(BaseModel):
    input: str = Field(..., min_length=1, max_length=4000)


class ExternalBookCreateRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    author: str = Field(default="", max_length=120)
    source_platform: str = Field(default="other", pattern="^(fanqie|qidian|other|)$")
    source_url: str = Field(default="", max_length=1000)
    synopsis: str = Field(default="", max_length=4000)
    total_chapters: int = Field(default=0, ge=0)
    read_progress_ch: int = Field(default=0, ge=0)
    cover_url_remote: Optional[str] = Field(default=None, max_length=1000)


class VolumeSplitItem(BaseModel):
    title: str = Field(..., min_length=1, max_length=120)
    start_chapter: int = Field(..., ge=1)
    end_chapter: int = Field(..., ge=1)


class VolumeSplitRequest(BaseModel):
    volumes: list[VolumeSplitItem]


class SummarizeTriggerRequest(BaseModel):
    provider_id: Optional[int] = None


class AliasCreateRequest(BaseModel):
    canonical_name: str = Field(..., min_length=1, max_length=80)
    aliases: list[str] = Field(default_factory=list)
    reindex: bool = True


class WikiUpsertRequest(BaseModel):
    entity_name: str = Field(..., min_length=1, max_length=100)
    category: str = Field(default="人物", max_length=40)
    content_md: str = Field(..., min_length=1)
    source_chapters: list[int] = Field(default_factory=list)


class CardGenerateRequest(BaseModel):
    query_name: str = Field(..., min_length=1, max_length=80)
    card_type: Optional[str] = Field(default=None, max_length=20)
    provider_id: Optional[int] = None
    max_chapter: Optional[int] = Field(default=None, ge=1)
    card_id: Optional[int] = Field(default=None, ge=1)


class CardDiscoverRequest(BaseModel):
    provider_id: Optional[int] = None
    max_chapter: Optional[int] = Field(default=None, ge=1)


class CardUpdateRequest(BaseModel):
    card_type: Optional[str] = Field(default=None, max_length=20)
    real_name: Optional[str] = Field(default=None, min_length=1, max_length=80)
    role_badge: Optional[str] = Field(default=None, max_length=30)
    aliases: Optional[list[str]] = None
    titles: Optional[list[str]] = None
    status_summary: Optional[str] = Field(default=None, max_length=220)
    summary: Optional[str] = Field(default=None, max_length=800)
    attributes: Optional[list[dict]] = None
    timeline: Optional[list[dict]] = None
    relations: Optional[list[dict]] = None


def _resolve_user_provider(conn: sqlite3.Connection, user_id: int, provider_id: int | None) -> dict:
    if provider_id is not None:
        prov = conn.execute(
            "SELECT * FROM llm_providers WHERE id = ? AND user_id = ?",
            (provider_id, user_id),
        ).fetchone()
    else:
        prov = conn.execute(
            "SELECT * FROM llm_providers WHERE user_id = ? ORDER BY is_default DESC, id ASC LIMIT 1",
            (user_id,),
        ).fetchone()
    if prov is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="请先在设置页配置大模型 API Key",
        )
    return dict(prov)


@router.get("")
def list_books(
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
) -> list[dict]:
    with db.session() as conn:
        rows = conn.execute(
            "SELECT id, title, author, total_volumes, total_chapters, total_chars, "
            "read_progress_ch, cover_path, source_type, source_platform, source_url, synopsis, "
            "created_at, updated_at FROM books "
            "WHERE user_id = ? ORDER BY updated_at DESC, id DESC",
            (current_user.id,),
        ).fetchall()
    return [_serialize_book(r) for r in rows]


@router.post("/external/preview")
async def preview_external_book(
    body: ExternalBookPreviewRequest,
    current_user: CurrentUser = Depends(get_current_user),
) -> dict:
    _ = current_user
    return await resolve_external_book(body.input)


@router.post("/external", status_code=status.HTTP_201_CREATED)
async def create_external_book(
    body: ExternalBookCreateRequest,
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> dict:
    title = body.title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="书名不能为空")
    now = utcnow_iso()
    eff_progress = max(0, body.read_progress_ch)
    eff_total = max(body.total_chapters, eff_progress, 0)
    platform = body.source_platform or "other"

    with db.session() as conn:
        cur = conn.execute(
            "INSERT INTO books "
            "(user_id, title, author, total_volumes, total_chapters, total_chars, "
            "read_progress_ch, cover_path, source_type, source_platform, source_url, synopsis, created_at, updated_at) "
            "VALUES (?, ?, ?, 0, ?, 0, ?, '', 'external', ?, ?, ?, ?, ?)",
            (
                current_user.id,
                title,
                body.author.strip(),
                eff_total,
                eff_progress,
                platform,
                body.source_url.strip(),
                body.synopsis.strip(),
                now,
                now,
            ),
        )
        book_id = int(cur.lastrowid)

    cover = await fetch_public_cover_bytes(body.cover_url_remote)
    if cover is not None:
        _save_book_cover(settings, db, book_id, cover[0], cover[1])

    with db.session() as conn:
        row = _require_owned_book(conn, book_id, current_user.id)
    return _serialize_book(row)


@router.post("", status_code=status.HTTP_201_CREATED)
def upload_book(
    file: UploadFile = File(...),
    title: Optional[str] = Form(default=None),
    author: Optional[str] = Form(default=None),
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> dict:
    filename, raw, max_bytes = _read_upload_with_limit(file, db)
    parsed = _parse_novel_bytes(
        filename,
        raw,
        title,
        max_uncompressed_bytes=max(max_bytes * 3, 256 * 1024 * 1024),
    )
    book_id = ingest_book(db, current_user.id, parsed, author_override=author)
    if parsed.cover_bytes:
        _save_book_cover(settings, db, book_id, parsed.cover_bytes, parsed.cover_ext)
    with db.session() as conn:
        row = _require_owned_book(conn, book_id, current_user.id)
    return _serialize_book(row)


@router.get("/{book_id}/cover")
def get_book_cover(
    book_id: int,
    token: Optional[str] = Query(default=None),
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
):
    raw_token = (credentials.credentials if credentials else None) or token
    if not raw_token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Missing authentication token")
    try:
        payload = decode_access_token(raw_token, settings.resolved_secret_key())
        user_id = int(payload["sub"])
    except (jwt.PyJWTError, KeyError, ValueError):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired token")

    with db.session() as conn:
        row = _require_owned_book(conn, book_id, user_id)
        cover_path = str(row["cover_path"] or "")
    if not cover_path:
        raise HTTPException(status_code=404, detail="Cover not found")
    file_path = settings.resolved_data_dir() / "covers" / Path(cover_path).name
    if not file_path.exists():
        raise HTTPException(status_code=404, detail="Cover file missing")
    media_map = {".png": "image/png", ".webp": "image/webp", ".jpg": "image/jpeg"}
    media_type = media_map.get(file_path.suffix.lower(), "image/jpeg")
    return FileResponse(
        path=str(file_path),
        media_type=media_type,
        headers={"Cache-Control": "private, max-age=86400"},
    )


@router.get("/{book_id}")
def get_book(
    book_id: int,
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
) -> dict:
    with db.session() as conn:
        row = _require_owned_book(conn, book_id, current_user.id)
        alias_cnt = conn.execute(
            "SELECT COUNT(*) FROM book_aliases WHERE book_id = ?", (book_id,)
        ).fetchone()[0]
        wiki_cnt = conn.execute(
            "SELECT COUNT(*) FROM wiki_notes WHERE book_id = ?", (book_id,)
        ).fetchone()[0]
    data = _serialize_book(row)
    data["alias_count"] = alias_cnt
    data["wiki_count"] = wiki_cnt
    return data


@router.delete("/{book_id}")
def delete_book(
    book_id: int,
    request: Request,
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> dict:
    _get_summarizer(request).pause_book(book_id)
    with db.session() as conn:
        row = _require_owned_book(conn, book_id, current_user.id)
        cover_path = str(row["cover_path"] or "")
        db.drop_book_fts(conn, book_id)
        conn.execute(
            "DELETE FROM chat_sessions WHERE user_id = ? AND mode = 'novel' AND target_id = ?",
            (current_user.id, book_id),
        )
        conn.execute("DELETE FROM books WHERE id = ? AND user_id = ?", (book_id, current_user.id))
    _delete_book_cover_file(settings, cover_path)
    return {"deleted": True, "book_id": book_id}


@router.post("/{book_id}/append")
def append_book(
    book_id: int,
    file: UploadFile = File(...),
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> dict:
    with db.session() as conn:
        book = _require_owned_book(conn, book_id, current_user.id)
        existing_title = str(book["title"])
        has_cover = bool(book["cover_path"])

    filename, raw, max_bytes = _read_upload_with_limit(file, db)
    parsed = _parse_novel_bytes(
        filename,
        raw,
        existing_title,
        max_uncompressed_bytes=max(max_bytes * 3, 256 * 1024 * 1024),
    )
    result = append_book_chapters(db, book_id, parsed)
    if not has_cover and parsed.cover_bytes:
        _save_book_cover(settings, db, book_id, parsed.cover_bytes, parsed.cover_ext)
    with db.session() as conn:
        updated = _require_owned_book(conn, book_id, current_user.id)
    return {**result, "book": _serialize_book(updated)}


@router.patch("/{book_id}/settings")
def update_book_settings(
    book_id: int,
    body: BookSettingsUpdate,
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
) -> dict:
    with db.session() as conn:
        book = _require_owned_book(conn, book_id, current_user.id)
        new_title = body.title.strip() if body.title is not None else book["title"]
        new_author = body.author.strip() if body.author is not None else book["author"]
        new_synopsis = body.synopsis.strip() if body.synopsis is not None else str(book["synopsis"] or "")
        has_full_text = int(book["total_chars"] or 0) > 0
        cur_total = int(book["total_chapters"] or 0)

        if has_full_text:
            new_total = cur_total
            new_progress = (
                min(body.read_progress_ch, cur_total)
                if body.read_progress_ch is not None
                else int(book["read_progress_ch"] or 0)
            )
        else:
            new_progress = (
                max(0, body.read_progress_ch)
                if body.read_progress_ch is not None
                else int(book["read_progress_ch"] or 0)
            )
            requested_total = body.total_chapters if body.total_chapters is not None else cur_total
            new_total = max(requested_total, new_progress)

        conn.execute(
            "UPDATE books SET title = ?, author = ?, synopsis = ?, total_chapters = ?, read_progress_ch = ?, updated_at = ? WHERE id = ?",
            (new_title, new_author, new_synopsis, new_total, new_progress, utcnow_iso(), book_id),
        )
        updated = _require_owned_book(conn, book_id, current_user.id)
    return _serialize_book(updated)


@router.get("/{book_id}/volumes")
def get_volumes(
    book_id: int,
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
) -> list[dict]:
    with db.session() as conn:
        book = _require_owned_book(conn, book_id, current_user.id)
        progress = int(book["read_progress_ch"])
        rows = conn.execute(
            "SELECT id, volume_num, title, start_chapter, end_chapter, summary_md, summary_status, summary_progress "
            "FROM volumes WHERE book_id = ? ORDER BY volume_num ASC",
            (book_id,),
        ).fetchall()
    out: list[dict] = []
    for r in rows:
        locked = int(r["end_chapter"]) > progress
        prog_obj = None
        if r["summary_progress"]:
            try:
                prog_obj = json.loads(r["summary_progress"])
            except Exception:
                prog_obj = None
        out.append(
            {
                "id": r["id"],
                "volume_num": r["volume_num"],
                "title": r["title"],
                "start_chapter": r["start_chapter"],
                "end_chapter": r["end_chapter"],
                "summary_status": r["summary_status"],
                "summary_locked": locked,
                "summary_md": "" if locked else r["summary_md"],
                "summary_progress": prog_obj,
            }
        )
    return out


@router.post("/{book_id}/volumes/split")
def split_volumes_endpoint(
    book_id: int,
    body: VolumeSplitRequest,
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
) -> list[dict]:
    with db.session() as conn:
        _require_owned_book(conn, book_id, current_user.id)
    try:
        return split_book_volumes(
            db,
            book_id,
            [v.model_dump() for v in body.volumes],
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/{book_id}/volumes/{volume_id}/summarize")
async def summarize_single_volume(
    book_id: int,
    volume_id: int,
    request: Request,
    body: SummarizeTriggerRequest = SummarizeTriggerRequest(),
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> dict:
    with db.session() as conn:
        _require_owned_book(conn, book_id, current_user.id)
    mgr = _get_summarizer(request)
    try:
        queued = mgr.start_volumes(
            db, settings, current_user.id, book_id, [volume_id], provider_id=body.provider_id
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"started": True, "queued_volume_ids": queued}


@router.post("/{book_id}/volumes/summarize-all")
async def summarize_all_volumes(
    book_id: int,
    request: Request,
    body: SummarizeTriggerRequest = SummarizeTriggerRequest(),
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> dict:
    with db.session() as conn:
        _require_owned_book(conn, book_id, current_user.id)
        rows = conn.execute(
            "SELECT id FROM volumes WHERE book_id = ? AND summary_status != 'ready' ORDER BY volume_num ASC",
            (book_id,),
        ).fetchall()
        vol_ids = [int(r["id"]) for r in rows]
    if not vol_ids:
        return {"started": False, "queued_volume_ids": [], "message": "All volumes already summarized"}
    mgr = _get_summarizer(request)
    try:
        queued = mgr.start_volumes(
            db, settings, current_user.id, book_id, vol_ids, provider_id=body.provider_id
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"started": True, "queued_volume_ids": queued}


@router.post("/{book_id}/volumes/summarize-pause")
def pause_summarization(
    book_id: int,
    request: Request,
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
) -> dict:
    with db.session() as conn:
        _require_owned_book(conn, book_id, current_user.id)
    paused = _get_summarizer(request).pause_book(book_id)
    return {"pause_requested": paused}


@router.get("/{book_id}/volumes/summarize-status")
def summarize_status(
    book_id: int,
    request: Request,
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
) -> dict:
    with db.session() as conn:
        _require_owned_book(conn, book_id, current_user.id)
        rows = conn.execute(
            "SELECT id, volume_num, title, summary_status, summary_progress "
            "FROM volumes WHERE book_id = ? ORDER BY volume_num ASC",
            (book_id,),
        ).fetchall()
    volumes = []
    for r in rows:
        prog = None
        if r["summary_progress"]:
            try:
                prog = json.loads(r["summary_progress"])
            except Exception:
                prog = None
        volumes.append(
            {
                "id": r["id"],
                "volume_num": r["volume_num"],
                "title": r["title"],
                "summary_status": r["summary_status"],
                "summary_progress": prog,
            }
        )
    return {"running": _get_summarizer(request).is_running(book_id), "volumes": volumes}


@router.get("/{book_id}/chapters")
def list_chapters(
    book_id: int,
    volume_id: Optional[int] = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
) -> dict:
    with db.session() as conn:
        _require_owned_book(conn, book_id, current_user.id)
        offset = (page - 1) * page_size
        if volume_id is not None:
            total = conn.execute(
                "SELECT COUNT(*) FROM chapters WHERE book_id = ? AND volume_id = ?",
                (book_id, volume_id),
            ).fetchone()[0]
            rows = conn.execute(
                "SELECT id, volume_id, chapter_num, title, char_count FROM chapters "
                "WHERE book_id = ? AND volume_id = ? ORDER BY chapter_num ASC LIMIT ? OFFSET ?",
                (book_id, volume_id, page_size, offset),
            ).fetchall()
        else:
            total = conn.execute(
                "SELECT COUNT(*) FROM chapters WHERE book_id = ?",
                (book_id,),
            ).fetchone()[0]
            rows = conn.execute(
                "SELECT id, volume_id, chapter_num, title, char_count FROM chapters "
                "WHERE book_id = ? ORDER BY chapter_num ASC LIMIT ? OFFSET ?",
                (book_id, page_size, offset),
            ).fetchall()
    return {
        "total": total,
        "page": page,
        "page_size": page_size,
        "items": [dict(r) for r in rows],
    }


@router.get("/{book_id}/chapters/{chapter_num}")
def read_chapter_endpoint(
    book_id: int,
    chapter_num: int,
    highlight: Optional[str] = Query(default=None),
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
) -> dict:
    with db.session() as conn:
        _require_owned_book(conn, book_id, current_user.id)
        row = conn.execute(
            "SELECT c.id, c.book_id, c.volume_id, c.chapter_num, c.title, c.content, c.char_count, "
            "v.volume_num, v.title AS volume_title "
            "FROM chapters c JOIN volumes v ON v.id = c.volume_id "
            "WHERE c.book_id = ? AND c.chapter_num = ?",
            (book_id, chapter_num),
        ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Chapter not found")
    data = dict(row)
    positions: list[dict[str, int]] = []
    if highlight and highlight.strip():
        kw = highlight.strip()
        content_lower = data["content"].lower()
        kw_lower = kw.lower()
        pos = 0
        while len(positions) < 50:
            idx = content_lower.find(kw_lower, pos)
            if idx == -1:
                break
            positions.append({"start": idx, "end": idx + len(kw)})
            pos = idx + len(kw)
    data["highlight_positions"] = positions
    return data


@router.get("/{book_id}/aliases")
def list_aliases(
    book_id: int,
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
) -> list[dict]:
    with db.session() as conn:
        _require_owned_book(conn, book_id, current_user.id)
        rows = conn.execute(
            "SELECT id, canonical_name, aliases_json FROM book_aliases WHERE book_id = ? ORDER BY id ASC",
            (book_id,),
        ).fetchall()
    return [
        {
            "id": r["id"],
            "canonical_name": r["canonical_name"],
            "aliases": json.loads(r["aliases_json"]),
        }
        for r in rows
    ]


@router.post("/{book_id}/aliases", status_code=status.HTTP_201_CREATED)
def upsert_alias(
    book_id: int,
    body: AliasCreateRequest,
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
) -> dict:
    canonical = body.canonical_name.strip()
    clean_aliases = sorted({a.strip() for a in body.aliases if a.strip() and a.strip() != canonical})
    with db.session() as conn:
        _require_owned_book(conn, book_id, current_user.id)
        conn.execute(
            "INSERT INTO book_aliases (book_id, canonical_name, aliases_json) VALUES (?, ?, ?) "
            "ON CONFLICT(book_id, canonical_name) DO UPDATE SET aliases_json = excluded.aliases_json",
            (book_id, canonical, json.dumps(clean_aliases, ensure_ascii=False)),
        )
        row = conn.execute(
            "SELECT id, canonical_name, aliases_json FROM book_aliases WHERE book_id = ? AND canonical_name = ?",
            (book_id, canonical),
        ).fetchone()
    if body.reindex:
        rebuild_book_fts(db, book_id)
    return {
        "id": row["id"],
        "canonical_name": row["canonical_name"],
        "aliases": json.loads(row["aliases_json"]),
    }


@router.delete("/{book_id}/aliases/{alias_id}")
def delete_alias(
    book_id: int,
    alias_id: int,
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
) -> dict:
    with db.session() as conn:
        _require_owned_book(conn, book_id, current_user.id)
        cur = conn.execute(
            "DELETE FROM book_aliases WHERE id = ? AND book_id = ?",
            (alias_id, book_id),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Alias entry not found")
    return {"deleted": True, "alias_id": alias_id}


@router.post("/{book_id}/aliases/reindex")
def reindex_book_aliases(
    book_id: int,
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
) -> dict:
    with db.session() as conn:
        _require_owned_book(conn, book_id, current_user.id)
    count = rebuild_book_fts(db, book_id)
    return {"reindexed_chapters": count}


@router.get("/{book_id}/wiki")
def list_wiki_notes(
    book_id: int,
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
) -> list[dict]:
    with db.session() as conn:
        _require_owned_book(conn, book_id, current_user.id)
        rows = conn.execute(
            "SELECT id, entity_name, category, content_md, source_chapters_json, updated_at "
            "FROM wiki_notes WHERE book_id = ? ORDER BY updated_at DESC, id DESC",
            (book_id,),
        ).fetchall()
    return [
        {
            "id": r["id"],
            "entity_name": r["entity_name"],
            "category": r["category"],
            "content_md": r["content_md"],
            "source_chapters": json.loads(r["source_chapters_json"]),
            "updated_at": r["updated_at"],
        }
        for r in rows
    ]


@router.post("/{book_id}/wiki", status_code=status.HTTP_201_CREATED)
def upsert_wiki_note(
    book_id: int,
    body: WikiUpsertRequest,
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
) -> dict:
    now = utcnow_iso()
    entity = body.entity_name.strip()
    with db.session() as conn:
        _require_owned_book(conn, book_id, current_user.id)
        conn.execute(
            "INSERT INTO wiki_notes (book_id, entity_name, category, content_md, source_chapters_json, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(book_id, entity_name) DO UPDATE SET "
            "category = excluded.category, content_md = excluded.content_md, "
            "source_chapters_json = excluded.source_chapters_json, updated_at = excluded.updated_at",
            (
                book_id,
                entity,
                body.category.strip() or "人物",
                body.content_md.strip(),
                json.dumps(sorted(set(body.source_chapters))),
                now,
            ),
        )
        row = conn.execute(
            "SELECT id, entity_name, category, content_md, source_chapters_json, updated_at "
            "FROM wiki_notes WHERE book_id = ? AND entity_name = ?",
            (book_id, entity),
        ).fetchone()
    return {
        "id": row["id"],
        "entity_name": row["entity_name"],
        "category": row["category"],
        "content_md": row["content_md"],
        "source_chapters": json.loads(row["source_chapters_json"]),
        "updated_at": row["updated_at"],
    }


@router.delete("/{book_id}/wiki/{wiki_id}")
def delete_wiki_note(
    book_id: int,
    wiki_id: int,
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
) -> dict:
    with db.session() as conn:
        _require_owned_book(conn, book_id, current_user.id)
        cur = conn.execute(
            "DELETE FROM wiki_notes WHERE id = ? AND book_id = ?",
            (wiki_id, book_id),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Wiki note not found")
    return {"deleted": True, "wiki_id": wiki_id}


def _effective_book_max_chapter(book: sqlite3.Row, override: int | None = None) -> int:
    total = int(book["total_chapters"])
    prog = int(book["read_progress_ch"]) or total
    if override is not None:
        return max(1, min(override, prog)) if total > 0 else 0
    return max(1, min(prog, total)) if total > 0 else 0


@router.get("/{book_id}/cards")
def list_cards_endpoint(
    book_id: int,
    card_type: Optional[str] = Query(default=None),
    include_activity: bool = Query(default=True),
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
) -> list[dict]:
    with db.session() as conn:
        book = _require_owned_book(conn, book_id, current_user.id)
        max_ch = _effective_book_max_chapter(book)
        return list_book_cards(
            conn,
            book_id,
            max_chapter=max_ch,
            card_type=card_type,
            include_activity=include_activity,
        )


@router.get("/{book_id}/cards/{card_id}")
def get_card_endpoint(
    book_id: int,
    card_id: int,
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
) -> dict:
    with db.session() as conn:
        book = _require_owned_book(conn, book_id, current_user.id)
        row = conn.execute(
            "SELECT * FROM novel_cards WHERE id = ? AND book_id = ?",
            (card_id, book_id),
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Card not found")
        return serialize_card_row(
            row,
            conn=conn,
            max_chapter=_effective_book_max_chapter(book),
            include_activity=True,
        )


@router.post("/{book_id}/cards/generate", status_code=status.HTTP_201_CREATED)
async def generate_card_endpoint(
    book_id: int,
    body: CardGenerateRequest,
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> dict:
    secret_key = settings.resolved_secret_key()
    with db.session() as conn:
        book = _require_owned_book(conn, book_id, current_user.id)
        prov = _resolve_user_provider(conn, current_user.id, body.provider_id)
        max_ch = _effective_book_max_chapter(book, body.max_chapter)
        existing_card = None
        if body.card_id is not None:
            erow = conn.execute(
                "SELECT * FROM novel_cards WHERE id = ? AND book_id = ?",
                (body.card_id, book_id),
            ).fetchone()
            if erow is None:
                raise HTTPException(status_code=404, detail="Card not found")
            existing_card = serialize_card_row(erow, max_chapter=max_ch)

    api_key = decrypt_api_key(prov["api_key_enc"], secret_key)
    adapter = create_adapter(
        protocol=prov["protocol"],
        base_url=prov["base_url"],
        api_key=api_key,
        model_name=prov["model_name"],
        timeout=120.0,
    )
    use_react = bool(prov["use_react_fallback"]) or not bool(prov["supports_tools"])

    with db.session() as conn:
        return await generate_or_update_card(
            conn=conn,
            adapter=adapter,
            book_row=book,
            query_name=body.query_name,
            max_chapter=max_ch,
            card_type_hint=body.card_type,
            existing_card=existing_card,
            use_react_fallback=use_react,
        )


@router.post("/{book_id}/cards/discover")
async def discover_cards_endpoint(
    book_id: int,
    body: CardDiscoverRequest = CardDiscoverRequest(),
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> dict:
    secret_key = settings.resolved_secret_key()
    with db.session() as conn:
        book = _require_owned_book(conn, book_id, current_user.id)
        prov = _resolve_user_provider(conn, current_user.id, body.provider_id)
        max_ch = _effective_book_max_chapter(book, body.max_chapter)

    api_key = decrypt_api_key(prov["api_key_enc"], secret_key)
    adapter = create_adapter(
        protocol=prov["protocol"],
        base_url=prov["base_url"],
        api_key=api_key,
        model_name=prov["model_name"],
        timeout=90.0,
    )
    with db.session() as conn:
        candidates = await discover_key_entities(
            conn=conn, adapter=adapter, book_row=book, max_chapter=max_ch
        )
    return {"candidates": candidates}


@router.put("/{book_id}/cards/{card_id}")
def update_card_endpoint(
    book_id: int,
    card_id: int,
    body: CardUpdateRequest,
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
) -> dict:
    with db.session() as conn:
        book = _require_owned_book(conn, book_id, current_user.id)
        row = conn.execute(
            "SELECT * FROM novel_cards WHERE id = ? AND book_id = ?",
            (card_id, book_id),
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Card not found")

        new_type = (
            body.card_type.strip().lower()
            if body.card_type and body.card_type.strip().lower() in VALID_CARD_TYPES
            else str(row["card_type"])
        )
        new_name = body.real_name.strip() if body.real_name is not None else str(row["real_name"])
        new_badge = body.role_badge.strip() if body.role_badge is not None else str(row["role_badge"])
        new_aliases = (
            json.dumps(sorted({a.strip() for a in body.aliases if a.strip() and a.strip() != new_name}), ensure_ascii=False)
            if body.aliases is not None
            else str(row["aliases_json"])
        )
        new_titles = (
            json.dumps(sorted({t.strip() for t in body.titles if t.strip()}), ensure_ascii=False)
            if body.titles is not None
            else str(row["titles_json"])
        )
        new_status = body.status_summary.strip() if body.status_summary is not None else str(row["status_summary"])
        new_summary = body.summary.strip() if body.summary is not None else str(row["summary"])
        new_attrs = json.dumps(body.attributes, ensure_ascii=False) if body.attributes is not None else str(row["attributes_json"])
        new_tl = json.dumps(body.timeline, ensure_ascii=False) if body.timeline is not None else str(row["timeline_json"])
        new_rel = json.dumps(body.relations, ensure_ascii=False) if body.relations is not None else str(row["relations_json"])

        try:
            conn.execute(
                "UPDATE novel_cards SET card_type = ?, real_name = ?, role_badge = ?, "
                "aliases_json = ?, titles_json = ?, status_summary = ?, summary = ?, "
                "attributes_json = ?, timeline_json = ?, relations_json = ?, updated_at = ? "
                "WHERE id = ? AND book_id = ?",
                (
                    new_type,
                    new_name,
                    new_badge,
                    new_aliases,
                    new_titles,
                    new_status,
                    new_summary,
                    new_attrs,
                    new_tl,
                    new_rel,
                    utcnow_iso(),
                    card_id,
                    book_id,
                ),
            )
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=409, detail="该书中已存在同名档案卡") from exc

        updated = conn.execute(
            "SELECT * FROM novel_cards WHERE id = ? AND book_id = ?", (card_id, book_id)
        ).fetchone()
        return serialize_card_row(
            updated,
            conn=conn,
            max_chapter=_effective_book_max_chapter(book),
            include_activity=True,
        )


@router.post("/{book_id}/cards/{card_id}/sync-aliases")
def sync_card_aliases_endpoint(
    book_id: int,
    card_id: int,
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
) -> dict:
    with db.session() as conn:
        _require_owned_book(conn, book_id, current_user.id)
    try:
        return sync_card_to_aliases(db, book_id, card_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.delete("/{book_id}/cards/{card_id}")
def delete_card_endpoint(
    book_id: int,
    card_id: int,
    current_user: CurrentUser = Depends(get_current_user),
    db: Database = Depends(get_db),
) -> dict:
    with db.session() as conn:
        _require_owned_book(conn, book_id, current_user.id)
        cur = conn.execute(
            "DELETE FROM novel_cards WHERE id = ? AND book_id = ?",
            (card_id, book_id),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Card not found")
    return {"deleted": True, "card_id": card_id}
