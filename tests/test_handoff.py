import json
import sqlite3

from app.handoff import build_document, write_document


def test_handoff_export_is_portable_and_provider_neutral(tmp_path):
    output = tmp_path / "batch"
    clip_path = output / "day_001" / "clip_0001.mp4"
    clip_path.parent.mkdir(parents=True)
    clip_path.write_bytes(b"clip bytes")

    job = {
        "id": "batch-123",
        "created": 1796457600,
        "output": str(output),
        "config": {"timezone": "Asia/Kolkata", "visibility": "private", "made_for_kids": "no"},
        "clips": [
            {
                "id": "clip-123",
                "part": 1,
                "path": str(clip_path),
                "duration": 12.5,
                "checksum": "abc123",
                "state": "ready",
                "media": '{"id":"legacy-media-reference"}',
            }
        ],
        "publications": [{"post_id": "legacy-post-id"}],
    }

    result = write_document(job)
    document = json.loads(result.read_text())

    assert result.name == "handoff.json"
    assert document["schema_version"] == 1
    assert document["batch_id"] == "batch-123"
    assert document["clips"] == [
        {
            "clip_id": "clip-123",
            "part": 1,
            "filename": "clip_0001.mp4",
            "relative_path": "day_001/clip_0001.mp4",
            "duration_seconds": 12.5,
            "size_bytes": len(b"clip bytes"),
            "sha256": "abc123",
            "drive_file_id": None,
            "status": "ready",
        }
    ]
    serialized = result.read_text()
    assert str(tmp_path) not in serialized
    assert "legacy-post-id" not in serialized
    assert "legacy-media-reference" not in serialized


def test_existing_database_migrates_drive_ids_and_handoff_roundtrips(tmp_path, monkeypatch):
    monkeypatch.setenv('APP_DATA', str(tmp_path / 'initial-data'))
    monkeypatch.setenv('MEDIA_ROOT', str(tmp_path))
    from app import db

    legacy_db = tmp_path / "legacy.sqlite3"
    monkeypatch.setattr(db, "DB", legacy_db)
    with sqlite3.connect(legacy_db) as connection:
        connection.executescript(
            """
            CREATE TABLE jobs (
              id TEXT PRIMARY KEY, fingerprint TEXT UNIQUE NOT NULL, config TEXT NOT NULL,
              output TEXT UNIQUE NOT NULL, state TEXT NOT NULL, requested TEXT NOT NULL DEFAULT '',
              progress REAL NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '', created REAL NOT NULL,
              updated REAL NOT NULL, mode TEXT NOT NULL, stage TEXT NOT NULL DEFAULT 'Waiting for worker');
            CREATE TABLE clips (
              id TEXT PRIMARY KEY, job_id TEXT REFERENCES jobs(id), part INTEGER, start REAL, duration REAL,
              path TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending', checksum TEXT, media TEXT,
              UNIQUE(job_id,part));
            INSERT INTO jobs VALUES ('job-1','fingerprint','{"timezone":"UTC"}','/tmp/job-1',
              'completed','',1,'',1796457600,1796457600,'demo','Done');
            INSERT INTO clips VALUES ('clip-1','job-1',1,0,5,'/tmp/job-1/clip.mp4','ready','sha256',NULL);
            """
        )

    db.init()
    with db.connect() as connection:
        job_columns = {row['name'] for row in connection.execute('PRAGMA table_info(jobs)')}
        clip_columns = {row['name'] for row in connection.execute('PRAGMA table_info(clips)')}
        assert 'drive_folder_id' in job_columns
        assert 'drive_file_id' in clip_columns
    db.set_drive_folder_id('job-1', 'folder-1')
    db.set_drive_file_id('clip-1', 'drive-file-1')

    with db.connect() as connection:
        job_row = dict(connection.execute('SELECT * FROM jobs WHERE id=?', ('job-1',)).fetchone())
        clip_row = dict(connection.execute('SELECT * FROM clips WHERE id=?', ('clip-1',)).fetchone())
    job_data = {
        **job_row,
        'config': json.loads(job_row['config']),
        'clips': [clip_row],
    }
    document = build_document(job_data)

    assert document['drive_folder_id'] == 'folder-1'
    assert document['clips'][0]['drive_file_id'] == 'drive-file-1'
