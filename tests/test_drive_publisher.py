import hashlib

import httpx

from app.google_drive import DriveClient
from app.publisher import publish_drive_file


def test_drive_clip_is_verified_before_youtube_upload():
    clip_bytes = b"verified clip bytes"
    clip_hash = hashlib.sha256(clip_bytes).hexdigest()
    seen = []

    def google_stub(request):
        seen.append(request)
        assert request.headers["Authorization"] == "Bearer drive-token"
        if request.url.params.get("alt") == "media":
            return httpx.Response(200, content=clip_bytes)
        assert request.url.path.endswith("/files/drive-1")
        return httpx.Response(
            200,
            json={
                "id": "drive-1", "name": "clip.mp4", "mimeType": "video/mp4",
                "size": str(len(clip_bytes)), "parents": ["folder-1"],
                "capabilities": {"canDownload": True},
            },
        )

    class FakeYouTube:
        def start_scheduled_upload(self, **kwargs):
            assert kwargs["size_bytes"] == len(clip_bytes)
            return "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=upload-1"

        def upload_chunk(self, session_uri, chunk, offset, total):
            assert session_uri.endswith("upload_id=upload-1")
            assert chunk == clip_bytes and offset == 0 and total == len(clip_bytes)
            return {"complete": True, "video_id": "youtube-1"}

    stored = []
    result = publish_drive_file(
        DriveClient("drive-token", transport=httpx.MockTransport(google_stub)),
        FakeYouTube(),
        drive_file_id="drive-1",
        drive_folder_id="folder-1",
        filename="clip.mp4",
        size_bytes=len(clip_bytes),
        sha256=clip_hash,
        metadata={"title": "Clip", "scheduled_at": "2026-12-10T10:00:00Z"},
        save_session=stored.append,
    )

    assert result["video_id"] == "youtube-1"
    assert stored == ["https://www.googleapis.com/upload/youtube/v3/videos?upload_id=upload-1"]
    assert len(seen) == 2
