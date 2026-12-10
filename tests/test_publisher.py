import hashlib

from app.publisher import upload_file


def test_file_upload_persists_session_and_acknowledged_offsets(tmp_path):
    clip = tmp_path / "clip.mp4"
    clip.write_bytes(b"x" * (256 * 1024 + 4))
    events = []

    class FakeYouTube:
        def start_scheduled_upload(self, **kwargs):
            assert kwargs["size_bytes"] == clip.stat().st_size
            events.append(("started", kwargs["title"]))
            return "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=session"

        def upload_chunk(self, session_uri, chunk, offset, total):
            assert session_uri.endswith("upload_id=session")
            if offset == 0:
                assert len(chunk) == 256 * 1024
                return {"complete": False, "next_offset": 256 * 1024}
            assert offset == 256 * 1024
            assert len(chunk) == 4 and total == 256 * 1024 + 4
            return {"complete": True, "video_id": "video-123"}

    result = upload_file(
        FakeYouTube(),
        clip,
        {"title": "A clip", "scheduled_at": "2026-12-10T10:00:00Z"},
        expected_sha256=hashlib.sha256(clip.read_bytes()).hexdigest(),
        save_session=lambda uri: events.append(("session", uri)),
        save_progress=lambda offset: events.append(("offset", offset)),
        chunk_size=256 * 1024,
    )

    assert result["video_id"] == "video-123"
    assert [event[0] for event in events] == ["started", "session", "offset", "offset"]
    assert events[2][1] == 256 * 1024
    assert events[3][1] == clip.stat().st_size


def test_restart_queries_session_before_sending_more_bytes(tmp_path):
    clip = tmp_path / "clip.mp4"
    clip.write_bytes(b"already uploaded")
    events = []

    class FakeYouTube:
        def query_upload_status(self, session_uri, total):
            assert session_uri.endswith("upload_id=saved")
            assert total == clip.stat().st_size
            return {"complete": True, "video_id": "video-from-reconcile"}

        def upload_chunk(self, *args):
            raise AssertionError("Completed session must not be uploaded again")

    result = upload_file(
        FakeYouTube(),
        clip,
        {"title": "A clip", "scheduled_at": "2026-12-10T10:00:00Z"},
        session_uri="https://www.googleapis.com/upload/youtube/v3/videos?upload_id=saved",
        offset=4,
        save_progress=events.append,
    )

    assert result["video_id"] == "video-from-reconcile"
    assert events == [clip.stat().st_size]
