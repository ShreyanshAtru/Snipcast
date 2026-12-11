import datetime as dt
import json
import os
import subprocess
import tempfile
from types import SimpleNamespace
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

ROOT = Path(tempfile.mkdtemp(prefix='snipcast-tests-'))
os.environ.update(
    APP_DATA=str(ROOT / 'data'),
    MEDIA_ROOT=str(ROOT),
    APP_PASSWORD='test-password',
    SESSION_SECRET='test-session-secret',
    SUPABASE_URL='',
    SUPABASE_PUBLISHABLE_KEY='',
)

from app import db, media, service, tasks
from app.main import app
from app.models import Batch


@pytest.fixture(scope='module')
def source():
    path = ROOT / 'sample.mp4'
    subprocess.run(
        [
            'ffmpeg', '-v', 'error', '-f', 'lavfi', '-i',
            'testsrc2=size=320x180:rate=30', '-f', 'lavfi', '-i',
            'sine=frequency=440', '-t', '2.3', '-c:v', 'libx264',
            '-threads', '1', '-pix_fmt', 'yuv420p', '-c:a', 'aac', str(path),
        ],
        check=True,
    )
    return path


def spec(source, folder, **values):
    defaults = {
        'source': str(source),
        'destination': str(ROOT),
        'folder': folder,
        'clip_seconds': 1,
        'start_date': (dt.date.today() + dt.timedelta(days=3)).isoformat(),
        'timezone': 'UTC',
    }
    defaults.update(values)
    return Batch(**defaults)


def test_clipping_completes_and_exports_provider_neutral_handoff(source):
    batch = spec(source, 'real-clips')
    jid = service.create(batch)
    tasks.run_job.run(jid)
    details = db.details(jid)

    assert details['state'] == 'completed', details['error']
    assert len(details['clips']) == 3
    assert service.create(batch) == jid
    for clip in details['clips']:
        path = Path(clip['path'])
        assert path.exists()
        assert path.parent == Path(details['output'])
        video = media.probe(path)
        assert (video['width'], video['height']) == (1080, 1920)
        assert abs(video['duration'] - clip['duration']) < .25
        assert video['audio']

    handoff = json.loads((Path(details['output']) / 'handoff.json').read_text())
    assert handoff['schema_version'] == 1
    assert handoff['clips'][0]['status'] == 'ready'
    assert handoff['publication_defaults']['title_template'] == batch.title
    assert str(ROOT) not in json.dumps(handoff)
    before = [clip['checksum'] for clip in details['clips']]
    tasks.run_job.run(jid)
    assert before == [clip['checksum'] for clip in db.details(jid)['clips']]


def test_local_auth_and_scheduler_routes_removed():
    with TestClient(app) as client:
        assert client.get('/api/jobs').status_code == 401
        assert client.post('/api/login', json={'password': 'test-password'}).status_code == 200
        assert client.get('/api/jobs').status_code == 200
        assert client.get('/api/channels').status_code == 404
        assert set(client.get('/api/status').json()) == {'ffmpeg', 'ffprobe', 'redis', 'media_root'}
        assert client.get('/api/files', params={'path': '/etc'}).status_code == 400
        assert client.post('/api/logout', json={}, headers={'origin': 'https://evil.example'}).status_code == 403
        assert client.get('/api/jobs', headers={'host': 'evil.example'}).status_code == 403


def test_supabase_authenticated_users_only_see_their_own_jobs(source, monkeypatch):
    monkeypatch.setattr('app.main.settings.SUPABASE_ENABLED', True)
    monkeypatch.setattr('app.main.settings.SUPABASE_URL', 'https://example.supabase.co')
    monkeypatch.setattr('app.main.settings.SUPABASE_PUBLISHABLE_KEY', 'publishable-test-key')

    def verify_token(url, headers, timeout, follow_redirects):
        token = headers['Authorization'].removeprefix('Bearer ')
        assert url == 'https://example.supabase.co/auth/v1/user'
        assert headers['apikey'] == 'publishable-test-key'
        assert follow_redirects is False
        user_id = {
            'aaa.bbb.ccc': 'b1330c75-05fa-44ed-a976-33929f970001',
            'ddd.eee.fff': 'b1330c75-05fa-44ed-a976-33929f970002',
        }[token]
        return SimpleNamespace(is_success=True, json=lambda: {'id': user_id})

    monkeypatch.setattr('app.main.httpx.get', verify_token)
    user_a_id = 'b1330c75-05fa-44ed-a976-33929f970001'
    user_b_id = 'b1330c75-05fa-44ed-a976-33929f970002'
    job_a = service.create(spec(source, 'user-a-batch'), user_a_id)
    job_b = service.create(spec(source, 'user-b-batch'), user_b_id)

    with TestClient(app) as user_a, TestClient(app) as user_b:
        assert user_a.post('/api/login', json={'access_token': 'aaa.bbb.ccc'}).status_code == 200
        assert user_b.post('/api/login', json={'access_token': 'ddd.eee.fff'}).status_code == 200
        assert [row['id'] for row in user_a.get('/api/jobs').json()] == [job_a]
        assert [row['id'] for row in user_b.get('/api/jobs').json()] == [job_b]
        assert user_b.get(f'/api/jobs/{job_a}').status_code == 400
        assert user_a.get(f'/api/jobs/{job_b}').status_code == 400


def test_supabase_login_rejects_invalid_token_before_network_request(monkeypatch):
    monkeypatch.setattr('app.main.settings.SUPABASE_ENABLED', True)
    monkeypatch.setattr('app.main.settings.SUPABASE_URL', 'https://example.supabase.co')
    monkeypatch.setattr('app.main.httpx.get', lambda *args, **kwargs: pytest.fail('must not send malformed token'))
    with TestClient(app) as client:
        response = client.post('/api/login', json={'access_token': 'not-a-jwt\r\nX-Evil: yes'})
    assert response.status_code == 401


def test_supabase_login_rejects_untrusted_project_url(monkeypatch):
    monkeypatch.setattr('app.main.settings.SUPABASE_ENABLED', True)
    monkeypatch.setattr('app.main.settings.SUPABASE_URL', 'https://attacker.example')
    monkeypatch.setattr('app.main.httpx.get', lambda *args, **kwargs: pytest.fail('must not call untrusted URL'))
    with TestClient(app) as client:
        response = client.post('/api/login', json={'access_token': 'aaa.bbb.ccc'})
    assert response.status_code == 503


def test_supabase_login_rejects_invalid_identity_response(monkeypatch):
    monkeypatch.setattr('app.main.settings.SUPABASE_ENABLED', True)
    monkeypatch.setattr('app.main.settings.SUPABASE_URL', 'https://example.supabase.co')
    monkeypatch.setattr('app.main.httpx.get', lambda *args, **kwargs: SimpleNamespace(
        is_success=True, json=lambda: {'id': 'not-a-uuid'}
    ))
    with TestClient(app) as client:
        response = client.post('/api/login', json={'access_token': 'aaa.bbb.ccc'})
    assert response.status_code == 401


@pytest.mark.parametrize('url', [
    'http://example.supabase.co',
    'https://attacker.example',
    'https://example.supabase.co/auth',
    'https://user@example.supabase.co',
    'https://example.supabase.co?next=attacker.example',
])
def test_supabase_url_validation_rejects_unsafe_urls(url):
    from app.settings import validated_supabase_base_url

    with pytest.raises(ValueError):
        validated_supabase_base_url(url)


def test_supabase_url_validation_accepts_cloud_and_local_projects():
    from app.settings import validated_supabase_base_url

    assert validated_supabase_base_url('https://example.supabase.co/') == 'https://example.supabase.co'
    assert validated_supabase_base_url('http://127.0.0.1:54321') == 'http://127.0.0.1:54321'


def test_paused_batch_does_not_process(source):
    jid = service.create(spec(source, 'paused'))
    db.update(jid, state='paused', requested='pause')
    tasks.run_job.run(jid)
    assert not Path(db.job(jid)['output']).exists()


def test_changed_source_refused(source):
    copy = ROOT / 'changed.mp4'
    copy.write_bytes(source.read_bytes())
    jid = service.create(spec(copy, 'changed-output'))
    copy.write_bytes(copy.read_bytes() + b'changed')
    tasks.run_job.run(jid)
    assert 'changed' in db.job(jid)['error']


def test_preview_changes_require_review(source):
    batch = spec(source, 'reviewed')
    plan = service.prepare(batch)
    with pytest.raises(ValueError, match='changed since preview'):
        service.create(batch.model_copy(update={
            'preview_token': plan['preview_token'],
            'hashtags': '#different',
        }))


def test_invalid_title_template_returns_actionable_message(source):
    with pytest.raises(ValueError, match='Title templates may use only'):
        service.prepare(spec(source, 'invalid-title', title='{Jawai trip } — Part {1}'))


def test_foreign_output_is_preserved(source):
    jid = service.create(spec(source, 'foreign'))
    output = Path(db.job(jid)['output'])
    output.mkdir()
    marker = output / 'keep.txt'
    marker.write_text('keep')
    tasks.run_job.run(jid)
    assert db.job(jid)['state'] == 'failed'
    assert marker.read_text() == 'keep'


def test_fit_without_audio_and_pause(source):
    silent = ROOT / 'silent.mp4'
    subprocess.run(['ffmpeg', '-v', 'error', '-i', str(source), '-an', '-c:v', 'copy', str(silent)], check=True)
    target = ROOT / 'fit.mp4'
    media.encode(silent, target, 0, .5, 'fit', lambda: None, lambda _progress: None)
    assert not media.probe(target)['audio']

    def stop():
        raise media.Interrupted('pause')

    with pytest.raises(media.Interrupted):
        media.encode(silent, ROOT / 'interrupted.mp4', 0, 2, 'crop', stop, lambda _progress: None)
    assert not (ROOT / 'interrupted.mp4').exists()
    assert not (ROOT / 'interrupted.partial.mp4').exists()
