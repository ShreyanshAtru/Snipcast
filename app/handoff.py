"""Versioned, provider-neutral export for moving locally generated clips."""

import datetime as dt
import json
import os
from pathlib import Path


def build_document(job_data: dict) -> dict:
    """Build a portable handoff document without exposing local absolute paths.

    Drive upload IDs are deliberately nullable in v1: the local clipper can write
    them after staging, while the initial export remains usable for clip-only jobs.
    """
    output = Path(job_data["output"]).resolve()
    config = job_data["config"]
    created = dt.datetime.fromtimestamp(
        float(job_data["created"]), tz=dt.timezone.utc
    ).isoformat(timespec="seconds").replace("+00:00", "Z")

    clips = []
    for clip in job_data["clips"]:
        path = Path(clip["path"]).resolve()
        try:
            relative_path = path.relative_to(output).as_posix()
        except ValueError as exc:
            raise ValueError("Handoff clip path is outside the batch output folder") from exc

        file_exists = path.is_file()
        drive_file_id = clip.get("drive_file_id") or None
        clips.append(
            {
                "clip_id": clip["id"],
                "part": clip["part"],
                "filename": path.name,
                "relative_path": relative_path,
                "duration_seconds": clip["duration"],
                "size_bytes": path.stat().st_size if file_exists else None,
                "sha256": clip.get("checksum"),
                "drive_file_id": drive_file_id,
                "status": "staged" if drive_file_id else (
                    "ready" if clip["state"] == "ready" and file_exists else "pending"
                ),
            }
        )

    return {
        "schema_version": 1,
        "batch_id": job_data["id"],
        "created_at": created,
        "timezone": config.get("timezone", "UTC"),
        "drive_folder_id": job_data.get("drive_folder_id") or None,
        "publication_defaults": {
            "title_template": config.get("title", "{video_name} — Part {part}"),
            "description": config.get("description", ""),
            "hashtags": config.get("hashtags", "#Shorts"),
            "privacy_status": config.get("visibility", "private"),
            "made_for_kids": config.get("made_for_kids", "no") == "yes",
            "schedule": {
                "start_date": config.get("start_date"),
                "clips_per_day": config.get("clips_per_day", 1),
                "window_start": config.get("window_start", "08:00"),
                "window_end": config.get("window_end", "20:00"),
                "timezone": config.get("timezone", "UTC"),
            },
        },
        "clips": clips,
    }


def write_document(job_data: dict) -> Path:
    """Atomically write handoff.json under an owned batch output directory."""
    output = Path(job_data["output"])
    target = output / "handoff.json"
    temp = output / "handoff.tmp"
    temp.write_text(json.dumps(build_document(job_data), indent=2) + "\n")
    os.replace(temp, target)
    return target
