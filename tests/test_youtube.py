import datetime as dt
import json

import httpx

from app.youtube import YouTubeClient


def test_scheduled_private_upload_session_and_chunk_resume():
    requests = []
    session_url = "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=session-abc"
    scheduled_at = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=2)).isoformat()

    def google_stub(request):
        requests.append(request)
        assert request.headers["Authorization"] == "Bearer youtube-token"
        if request.method == "POST":
            body = json.loads(request.content)
            assert body["snippet"]["title"] == "A short clip"
            assert body["status"]["privacyStatus"] == "private"
            assert body["status"]["publishAt"].endswith("Z")
            assert request.headers["X-Upload-Content-Length"] == str(256 * 1024 + 4)
            return httpx.Response(200, headers={"Location": session_url})
        assert request.method == "PUT"
        assert request.headers["Content-Range"] in (
            f"bytes 0-{256 * 1024 - 1}/{256 * 1024 + 4}",
            f"bytes {256 * 1024}-{256 * 1024 + 3}/{256 * 1024 + 4}",
        )
        if request.headers["Content-Range"].startswith("bytes 0-"):
            return httpx.Response(308, headers={"Range": f"bytes=0-{256 * 1024 - 1}"})
        return httpx.Response(201, json={"id": "youtube-video-1"})

    youtube = YouTubeClient("youtube-token", transport=httpx.MockTransport(google_stub))
    uri = youtube.start_scheduled_upload(
        title="A short clip",
        description="Caption",
        scheduled_at=scheduled_at,
        size_bytes=256 * 1024 + 4,
        made_for_kids=False,
    )
    first = youtube.upload_chunk(uri, b"1" * (256 * 1024), 0, 256 * 1024 + 4)
    final = youtube.upload_chunk(uri, b"5678", first["next_offset"], 256 * 1024 + 4)

    assert uri == session_url
    assert first == {"complete": False, "next_offset": 256 * 1024}
    assert final["complete"] is True
    assert final["video_id"] == "youtube-video-1"
    assert len(requests) == 3


def test_saved_session_reconciles_completed_video_without_reupload():
    calls = []
    session_url = "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=already-done"

    def google_stub(request):
        calls.append(request)
        assert request.method == "PUT"
        assert request.headers["Content-Range"] == "bytes */100"
        return httpx.Response(200, json={"id": "video-already-created"})

    youtube = YouTubeClient("youtube-token", transport=httpx.MockTransport(google_stub))
    status = youtube.query_upload_status(session_url, 100)

    assert status["complete"] is True
    assert status["video_id"] == "video-already-created"
    assert len(calls) == 1
