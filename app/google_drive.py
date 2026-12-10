"""Minimal Google Drive API adapter for private clip staging and retrieval."""

import hashlib
import os
import tempfile
from urllib.parse import quote, urlsplit
from pathlib import Path

import httpx


API_ROOT = "https://www.googleapis.com"


class DriveError(Exception):
    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.status = status


class DriveClient:
    def __init__(self, access_token: str, transport=None):
        token = str(access_token or "").strip()
        if not token:
            raise DriveError("Google Drive access token is missing")
        self._token = token
        self._transport = transport

    def _request(self, method: str, url: str, **kwargs):
        headers = kwargs.pop("headers", {})
        headers["Authorization"] = f"Bearer {self._token}"
        try:
            with httpx.Client(
                timeout=httpx.Timeout(60, connect=10),
                follow_redirects=False,
                transport=self._transport,
            ) as client:
                response = client.request(method, url, headers=headers, **kwargs)
        except httpx.HTTPError as exc:
            raise DriveError("Google Drive connection failed") from exc
        if not response.is_success:
            raise DriveError(f"Google Drive returned HTTP {response.status_code}", response.status_code)
        return response

    def start_resumable_upload(
        self, folder_id: str, filename: str, mime_type: str, size_bytes: int
    ) -> str:
        folder_id = str(folder_id or "").strip()
        filename = str(filename or "").strip()
        mime_type = str(mime_type or "").strip()
        if not folder_id or len(folder_id) > 512:
            raise DriveError("Invalid Google Drive folder ID")
        if not filename or len(filename) > 255 or "/" in filename or "\\" in filename:
            raise DriveError("Invalid upload filename")
        if not mime_type.startswith("video/"):
            raise DriveError("Clip MIME type must be video/*")
        if not isinstance(size_bytes, int) or size_bytes <= 0:
            raise DriveError("Upload size must be a positive integer")

        response = self._request(
            "POST",
            f"{API_ROOT}/upload/drive/v3/files",
            params={"uploadType": "resumable", "supportsAllDrives": "true"},
            headers={
                "Content-Type": "application/json; charset=UTF-8",
                "X-Upload-Content-Type": mime_type,
                "X-Upload-Content-Length": str(size_bytes),
            },
            json={"name": filename, "mimeType": mime_type, "parents": [folder_id]},
        )
        session_uri = response.headers.get("Location", "")
        parsed = urlsplit(session_uri)
        hostname = (parsed.hostname or "").lower()
        if (
            parsed.scheme != "https"
            or hostname != "www.googleapis.com"
            or parsed.username
            or parsed.password
        ):
            raise DriveError("Google Drive returned an invalid upload session URL")
        return session_uri

    def verify_uploaded_file(
        self, file_id: str, folder_id: str, expected_size: int, expected_name: str | None = None
    ) -> dict:
        file_id = str(file_id or "").strip()
        folder_id = str(folder_id or "").strip()
        if not file_id or len(file_id) > 512 or not folder_id or len(folder_id) > 512:
            raise DriveError("Invalid Google Drive file or folder ID")
        response = self._request(
            "GET",
            f"{API_ROOT}/drive/v3/files/{quote(file_id, safe='')}",
            params={
                "fields": "id,name,mimeType,size,parents,capabilities(canDownload)",
                "supportsAllDrives": "true",
            },
        )
        try:
            metadata = response.json()
            size = int(metadata.get("size", -1))
        except (ValueError, TypeError, AttributeError) as exc:
            raise DriveError("Google Drive returned invalid file metadata") from exc
        if metadata.get("id") != file_id:
            raise DriveError("Google Drive returned a different file ID")
        if folder_id not in metadata.get("parents", []):
            raise DriveError("Uploaded clip is not in the selected Drive folder")
        if size != expected_size:
            raise DriveError("Uploaded clip size does not match the local file")
        if not str(metadata.get("mimeType", "")).startswith("video/"):
            raise DriveError("Uploaded Drive file is not a video")
        if expected_name and metadata.get("name") != expected_name:
            raise DriveError("Uploaded clip name does not match the local file")
        if metadata.get("capabilities", {}).get("canDownload") is False:
            raise DriveError("Uploaded clip cannot be downloaded by Snipcast")
        return metadata

    def download_to_file(
        self,
        file_id: str,
        target: str | Path,
        expected_size: int,
        expected_sha256: str | None = None,
    ) -> Path:
        file_id = str(file_id or "").strip()
        if not file_id or len(file_id) > 512:
            raise DriveError("Invalid Google Drive file ID")
        target = Path(target)
        target.parent.mkdir(parents=True, exist_ok=True)
        temp_path = None
        digest = hashlib.sha256()
        size = 0
        try:
            with httpx.Client(
                timeout=httpx.Timeout(300, connect=10),
                follow_redirects=False,
                transport=self._transport,
            ) as client:
                with client.stream(
                    "GET",
                    f"{API_ROOT}/drive/v3/files/{quote(file_id, safe='')}",
                    params={"alt": "media", "supportsAllDrives": "true"},
                    headers={"Authorization": f"Bearer {self._token}"},
                ) as response:
                    if not response.is_success:
                        raise DriveError(
                            f"Google Drive returned HTTP {response.status_code}", response.status_code
                        )
                    with tempfile.NamedTemporaryFile(
                        mode="wb", prefix=f".{target.name}.", suffix=".partial",
                        dir=target.parent, delete=False
                    ) as output:
                        temp_path = Path(output.name)
                        for chunk in response.iter_bytes(1024 * 1024):
                            if not chunk:
                                continue
                            output.write(chunk)
                            digest.update(chunk)
                            size += len(chunk)
        except httpx.HTTPError as exc:
            raise DriveError("Google Drive download failed") from exc
        except BaseException:
            if temp_path:
                temp_path.unlink(missing_ok=True)
            raise

        actual_hash = digest.hexdigest()
        if size != expected_size or (expected_sha256 and actual_hash != expected_sha256):
            if temp_path:
                temp_path.unlink(missing_ok=True)
            raise DriveError("Downloaded Drive clip failed size or checksum verification")
        os.replace(temp_path, target)
        return target
