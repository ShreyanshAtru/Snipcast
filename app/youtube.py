"""YouTube Data API adapter for scheduled, resumable video uploads."""

import datetime as dt
import re
from urllib.parse import urlsplit

import httpx


API_ROOT = "https://www.googleapis.com"
UTC = dt.timezone.utc


class YouTubeError(Exception):
    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.status = status


def _google_upload_url(value: str) -> bool:
    parsed = urlsplit(value or "")
    host = (parsed.hostname or "").lower()
    return (
        parsed.scheme == "https"
        and host == "www.googleapis.com"
        and not parsed.username
        and not parsed.password
    )


class YouTubeClient:
    def __init__(self, access_token: str, transport=None):
        token = str(access_token or "").strip()
        if not token:
            raise YouTubeError("YouTube access token is missing")
        self._token = token
        self._transport = transport

    def _client(self):
        return httpx.Client(
            timeout=httpx.Timeout(60, connect=10),
            follow_redirects=False,
            transport=self._transport,
        )

    def start_scheduled_upload(
        self,
        *,
        title: str,
        description: str,
        scheduled_at: str,
        size_bytes: int,
        made_for_kids: bool = False,
        category_id: str = "22",
        tags: list[str] | None = None,
    ) -> str:
        title = str(title or "").strip()
        description = str(description or "")
        try:
            publish_at = dt.datetime.fromisoformat(
                str(scheduled_at).replace("Z", "+00:00")
            )
        except ValueError as exc:
            raise YouTubeError("Scheduled time must be ISO 8601") from exc
        if publish_at.tzinfo is None:
            raise YouTubeError("Scheduled time must include a timezone")
        publish_at = publish_at.astimezone(UTC)
        if publish_at <= dt.datetime.now(UTC):
            raise YouTubeError("Scheduled time must be in the future")
        if not 2 <= len(title) <= 100:
            raise YouTubeError("YouTube title must be 2–100 characters")
        if len(description) > 5000:
            raise YouTubeError("YouTube description exceeds 5000 characters")
        if not isinstance(size_bytes, int) or size_bytes <= 0:
            raise YouTubeError("Upload size must be a positive integer")
        if not isinstance(made_for_kids, bool):
            raise YouTubeError("made_for_kids must be true or false")
        if tags is not None and (not isinstance(tags, list) or any(not isinstance(t, str) for t in tags)):
            raise YouTubeError("Tags must be a list of strings")

        body = {
            "snippet": {
                "title": title,
                "description": description,
                "categoryId": str(category_id),
                "tags": tags or [],
            },
            "status": {
                "privacyStatus": "private",
                "publishAt": publish_at.isoformat(timespec="seconds").replace("+00:00", "Z"),
                "selfDeclaredMadeForKids": made_for_kids,
            },
        }
        try:
            with self._client() as client:
                response = client.post(
                    f"{API_ROOT}/upload/youtube/v3/videos",
                    params={"uploadType": "resumable", "part": "snippet,status"},
                    headers={
                        "Authorization": f"Bearer {self._token}",
                        "Content-Type": "application/json; charset=UTF-8",
                        "X-Upload-Content-Type": "video/mp4",
                        "X-Upload-Content-Length": str(size_bytes),
                    },
                    json=body,
                )
        except httpx.HTTPError as exc:
            raise YouTubeError("YouTube upload session request failed") from exc
        if not response.is_success:
            raise YouTubeError(f"YouTube returned HTTP {response.status_code}", response.status_code)
        session_uri = response.headers.get("Location", "")
        if not _google_upload_url(session_uri):
            raise YouTubeError("YouTube returned an invalid resumable upload URL")
        return session_uri

    def upload_chunk(self, session_uri: str, chunk: bytes, offset: int, total: int) -> dict:
        if not _google_upload_url(session_uri):
            raise YouTubeError("Invalid YouTube upload session URL")
        if not isinstance(chunk, bytes) or not chunk:
            raise YouTubeError("Upload chunk must contain bytes")
        if not isinstance(offset, int) or not isinstance(total, int) or offset < 0 or total <= offset:
            raise YouTubeError("Invalid upload chunk range")
        end = offset + len(chunk) - 1
        if end >= total:
            raise YouTubeError("Upload chunk exceeds the declared file size")
        if end < total - 1 and len(chunk) % (256 * 1024) != 0:
            raise YouTubeError("Non-final upload chunks must be multiples of 256 KiB")
        try:
            with self._client() as client:
                response = client.put(
                    session_uri,
                    headers={
                        "Authorization": f"Bearer {self._token}",
                        "Content-Type": "video/mp4",
                        "Content-Length": str(len(chunk)),
                        "Content-Range": f"bytes {offset}-{end}/{total}",
                    },
                    content=chunk,
                )
        except httpx.HTTPError as exc:
            raise YouTubeError("YouTube chunk upload result is uncertain") from exc

        if response.status_code == 308:
            match = re.fullmatch(r"bytes=0-(\d+)", response.headers.get("Range", ""))
            next_offset = int(match.group(1)) + 1 if match else 0
            return {"complete": False, "next_offset": next_offset}
        if response.status_code not in (200, 201):
            raise YouTubeError(f"YouTube returned HTTP {response.status_code}", response.status_code)
        try:
            video = response.json()
        except ValueError as exc:
            raise YouTubeError("YouTube upload response was invalid") from exc
        if not isinstance(video, dict) or not video.get("id"):
            raise YouTubeError("YouTube upload response did not include a video ID")
        return {"complete": True, "video_id": video["id"], "resource": video}

    def query_upload_status(self, session_uri: str, total: int) -> dict:
        """Ask YouTube what a saved resumable session accepted before retrying."""
        if not _google_upload_url(session_uri):
            raise YouTubeError("Invalid YouTube upload session URL")
        if not isinstance(total, int) or total <= 0:
            raise YouTubeError("Upload size must be a positive integer")
        try:
            with self._client() as client:
                response = client.put(
                    session_uri,
                    headers={
                        "Authorization": f"Bearer {self._token}",
                        "Content-Length": "0",
                        "Content-Range": f"bytes */{total}",
                    },
                )
        except httpx.HTTPError as exc:
            raise YouTubeError("YouTube upload status is uncertain") from exc
        if response.status_code == 308:
            match = re.fullmatch(r"bytes=0-(\d+)", response.headers.get("Range", ""))
            next_offset = int(match.group(1)) + 1 if match else 0
            return {"complete": False, "next_offset": next_offset}
        if response.status_code not in (200, 201):
            raise YouTubeError(f"YouTube returned HTTP {response.status_code}", response.status_code)
        try:
            video = response.json()
        except ValueError as exc:
            raise YouTubeError("YouTube upload status response was invalid") from exc
        if not isinstance(video, dict) or not video.get("id"):
            raise YouTubeError("Completed YouTube upload did not include a video ID")
        return {"complete": True, "video_id": video["id"], "resource": video}
