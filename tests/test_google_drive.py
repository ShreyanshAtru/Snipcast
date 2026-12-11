import json

import httpx

from app.google_drive import DriveClient


def test_resumable_session_and_completed_file_verification():
    requests = []
    session_url = "https://www.googleapis.com/upload/drive/v3/files?upload_id=session-123"

    def google_stub(request):
        requests.append(request)
        assert request.headers["Authorization"] == "Bearer access-token"
        if request.method == "POST":
            assert request.url.params["uploadType"] == "resumable"
            assert request.headers["X-Upload-Content-Length"] == "1234"
            assert json.loads(request.content) == {
                "name": "clip_0001.mp4",
                "mimeType": "video/mp4",
                "parents": ["folder-1"],
            }
            return httpx.Response(200, headers={"Location": session_url})
        assert request.method == "GET"
        assert request.url.path.endswith("/files/drive-file-1")
        return httpx.Response(
            200,
            json={
                "id": "drive-file-1",
                "name": "clip_0001.mp4",
                "mimeType": "video/mp4",
                "size": "1234",
                "parents": ["folder-1"],
                "capabilities": {"canDownload": True},
            },
        )

    drive = DriveClient("access-token", transport=httpx.MockTransport(google_stub))
    actual_session = drive.start_resumable_upload(
        "folder-1", "clip_0001.mp4", "video/mp4", 1234
    )
    metadata = drive.verify_uploaded_file(
        "drive-file-1", "folder-1", 1234, "clip_0001.mp4"
    )

    assert actual_session == session_url
    assert metadata["id"] == "drive-file-1"
    assert len(requests) == 2
