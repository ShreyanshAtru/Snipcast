"""Resumable file-to-YouTube upload coordinator for a durable worker."""

import hashlib
from pathlib import Path
import tempfile
from typing import Callable

from .google_drive import DriveClient
from .youtube import YouTubeClient


def sha256_file(path: str | Path) -> str:
    digest = hashlib.sha256()
    with Path(path).open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def upload_file(
    youtube: YouTubeClient,
    path: str | Path,
    metadata: dict,
    *,
    session_uri: str = "",
    offset: int = 0,
    expected_sha256: str | None = None,
    save_session: Callable[[str], None] = lambda _uri: None,
    save_progress: Callable[[int], None] = lambda _offset: None,
    checkpoint: Callable[[], None] = lambda: None,
    chunk_size: int = 8 * 1024 * 1024,
) -> dict:
    """Upload one staged clip, saving resumable state after acknowledged chunks.

    A worker should persist the session URI before sending video bytes, then persist
    each acknowledged offset. On an exception, keep the session for recovery and
    reconcile it before initiating a replacement upload.
    """
    path = Path(path)
    if not path.is_file():
        raise ValueError("Clip file is missing")
    total = path.stat().st_size
    if total <= 0:
        raise ValueError("Clip file is empty")
    if chunk_size < 256 * 1024 or chunk_size % (256 * 1024) != 0:
        raise ValueError("Chunk size must be a positive multiple of 256 KiB")
    if offset < 0 or offset > total or (offset == total and not session_uri):
        raise ValueError("Saved upload offset is outside the clip")
    if expected_sha256 and sha256_file(path) != expected_sha256:
        raise ValueError("Clip checksum does not match the handoff manifest")

    if not session_uri:
        session_uri = youtube.start_scheduled_upload(
            title=metadata["title"],
            description=metadata.get("description", ""),
            scheduled_at=metadata["scheduled_at"],
            size_bytes=total,
            made_for_kids=metadata.get("made_for_kids", False),
            category_id=metadata.get("category_id", "22"),
            tags=metadata.get("tags"),
        )
        save_session(session_uri)
    else:
        status = youtube.query_upload_status(session_uri, total)
        if status.get("complete"):
            video_id = status.get("video_id")
            if not video_id:
                raise ValueError("YouTube completed upload without returning a video ID")
            save_progress(total)
            return {"video_id": video_id, "session_uri": session_uri, "size_bytes": total}
        offset = status.get("next_offset")
        if not isinstance(offset, int) or not 0 <= offset < total:
            raise ValueError("YouTube returned an invalid resumable upload offset")
        save_progress(offset)

    with path.open("rb") as source:
        source.seek(offset)
        while offset < total:
            checkpoint()
            chunk = source.read(min(chunk_size, total - offset))
            if not chunk:
                raise ValueError("Could not read the next clip upload chunk")
            receipt = youtube.upload_chunk(session_uri, chunk, offset, total)
            if receipt.get("complete"):
                video_id = receipt.get("video_id")
                if not video_id:
                    raise ValueError("YouTube completed upload without returning a video ID")
                save_progress(total)
                return {"video_id": video_id, "session_uri": session_uri, "size_bytes": total}

            next_offset = receipt.get("next_offset")
            if not isinstance(next_offset, int) or not 0 <= next_offset <= offset + len(chunk):
                raise ValueError("YouTube returned an invalid resumable upload offset")
            if next_offset == offset:
                raise ValueError("YouTube did not acknowledge upload progress; retry after reconciliation")
            save_progress(next_offset)
            offset = next_offset
            source.seek(offset)

    raise ValueError("YouTube upload ended before returning a video ID")


def publish_drive_file(
    drive: DriveClient,
    youtube: YouTubeClient,
    *,
    drive_file_id: str,
    drive_folder_id: str,
    filename: str,
    size_bytes: int,
    sha256: str,
    metadata: dict,
    session_uri: str = "",
    offset: int = 0,
    save_session: Callable[[str], None] = lambda _uri: None,
    save_progress: Callable[[int], None] = lambda _offset: None,
    checkpoint: Callable[[], None] = lambda: None,
    chunk_size: int = 8 * 1024 * 1024,
) -> dict:
    """Download one verified Drive clip and stream it onward in resumable chunks."""
    drive.verify_uploaded_file(drive_file_id, drive_folder_id, size_bytes, filename)
    with tempfile.TemporaryDirectory(prefix="snipcast-publish-") as workdir:
        local_copy = Path(workdir) / filename
        drive.download_to_file(drive_file_id, local_copy, size_bytes, sha256)
        return upload_file(
            youtube,
            local_copy,
            metadata,
            session_uri=session_uri,
            offset=offset,
            expected_sha256=sha256,
            save_session=save_session,
            save_progress=save_progress,
            checkpoint=checkpoint,
            chunk_size=chunk_size,
        )
