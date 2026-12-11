import datetime as dt
import hashlib
import json
import math
import shutil
import time
import uuid
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from . import db, settings
from .handoff import write_document
from .media import local_path, probe
from .models import Batch


def prepare(spec: Batch):
    source = local_path(spec.source)
    destination = local_path(spec.destination)
    if not source.is_file() or not destination.is_dir():
        raise ValueError('Choose a video file and an existing destination directory')
    try:
        ZoneInfo(spec.timezone)
        dt.date.fromisoformat(spec.start_date)
        start_time = dt.time.fromisoformat(spec.window_start)
        end_time = dt.time.fromisoformat(spec.window_end)
    except (ZoneInfoNotFoundError, ValueError):
        raise ValueError('Invalid timezone, start date, or posting window')
    if end_time <= start_time:
        raise ValueError('Posting window end must be after its start')

    info = probe(source)
    count = math.ceil(info['duration'] / spec.clip_seconds)
    if count > settings.MAX_CLIPS:
        raise ValueError(f'Batch exceeds {settings.MAX_CLIPS} clips')
    if not shutil.which('ffmpeg'):
        raise ValueError('FFmpeg is not installed')

    estimate = int(info['duration'] * 1_500_000)
    free = shutil.disk_usage(destination).free
    if free < max(estimate, 256 * 1024 * 1024):
        raise ValueError('Not enough free space for estimated output; choose another destination')

    config = spec.model_dump(exclude={'preview_token'})
    config['source'] = str(source)
    config['destination'] = str(destination)
    config['source_stat'] = [source.stat().st_size, source.stat().st_mtime_ns]
    config['duration'] = info['duration']
    output = local_path(str(destination / spec.folder), False)
    config['output'] = str(output)
    fingerprint = hashlib.sha256(json.dumps(config, sort_keys=True).encode()).hexdigest()
    clips = [
        {
            'part': part,
            'start': (part - 1) * spec.clip_seconds,
            'duration': min(spec.clip_seconds, info['duration'] - (part - 1) * spec.clip_seconds),
        }
        for part in range(1, count + 1)
    ]

    rendered_titles = []
    for clip in clips:
        try:
            title = spec.title.format(video_name=source.stem, part=clip['part'])
        except (KeyError, ValueError, IndexError, AttributeError) as exc:
            raise ValueError(
                'Title templates may use only {video_name} and {part}. '
                'Example: {video_name} — Part {part}. For a fixed title, remove the braces.'
            ) from exc
        if not 2 <= len(title) <= 100:
            raise ValueError('Rendered title must be 2–100 characters')
        rendered_titles.append(title)
    description = (spec.description + '\n\n' + spec.hashtags).strip()
    if len(description) > 5000:
        raise ValueError('Description and hashtags exceed 5000 characters')

    token = hashlib.sha256(json.dumps([fingerprint, clips], sort_keys=True).encode()).hexdigest()
    return {
        'preview_token': token,
        'config': config,
        'fingerprint': fingerprint,
        'count': count,
        'clips': clips,
        'titles': rendered_titles,
        'output': str(output),
        'video': info,
        'estimated_bytes': estimate,
        'free_bytes': free,
    }


def create(spec: Batch, owner_id: str = 'local'):
    plan = prepare(spec)
    jid = uuid.uuid4().hex
    output = Path(plan['output'])
    fingerprint = plan['fingerprint']
    if owner_id != 'local':
        fingerprint = hashlib.sha256(
            json.dumps([fingerprint, owner_id], separators=(',', ':')).encode()
        ).hexdigest()
    with db.connect() as connection:
        connection.execute('BEGIN IMMEDIATE')
        existing = connection.execute(
            'SELECT id FROM jobs WHERE fingerprint=? AND owner_id=?', (fingerprint, owner_id)
        ).fetchone()
        if existing:
            return existing['id']
        if spec.preview_token and spec.preview_token != plan['preview_token']:
            raise ValueError('The batch changed since preview. Preview again before starting.')
        if output.exists():
            raise ValueError('Output folder already exists. Choose a new folder name or resume the existing batch.')
        now = time.time()
        connection.execute(
            'INSERT INTO jobs(id,fingerprint,config,output,state,created,updated,mode,owner_id) '
            'VALUES(?,?,?,?,?,?,?,?,?)',
            (jid, fingerprint, json.dumps(plan['config']), str(output), 'queued', now, now, 'local', owner_id),
        )
        for clip in plan['clips']:
            clip_id = uuid.uuid4().hex
            path = str(output / f"clip_{clip['part']:04d}.mp4")
            connection.execute(
                'INSERT INTO clips(id,job_id,part,start,duration,path) VALUES(?,?,?,?,?,?)',
                (clip_id, jid, clip['part'], clip['start'], clip['duration'], path),
            )
    db.event(jid, 'Batch saved. Waiting for local clip worker.')
    return jid


def export_manifest(jid):
    data = db.details(jid)
    output = Path(data['output'])
    marker = output / '.clipdesk-job'
    if not output.exists() or not marker.is_file() or marker.read_text() != jid:
        return
    target = output / 'manifest.json'
    temp = output / 'manifest.tmp'
    temp.write_text(json.dumps(data, indent=2))
    temp.replace(target)
    write_document(data)
