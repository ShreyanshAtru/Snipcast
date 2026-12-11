import json
import sys
from pathlib import Path

from celery import Celery

from . import db, media, settings
from .notifications import notify_slack
from .service import export_manifest

if sys.platform == 'win32':
    import msvcrt

    def _lock_file(file):
        try:
            msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
            return True
        except (OSError, IOError):
            return False

    def _unlock_file(file):
        try:
            file.seek(0)
            msvcrt.locking(file.fileno(), msvcrt.LK_UNLCK, 1)
        except (OSError, IOError):
            pass
else:
    import fcntl

    def _lock_file(file):
        try:
            fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return True
        except (BlockingIOError, OSError):
            return False

    def _unlock_file(file):
        try:
            fcntl.flock(file, fcntl.LOCK_UN)
        except (OSError, IOError):
            pass


celery = Celery('clipdesk', broker=settings.REDIS_URL)
celery.conf.update(
    task_serializer='json',
    accept_content=['json'],
    task_acks_late=True,
    task_reject_on_worker_lost=True,
    worker_prefetch_multiplier=1,
    broker_connection_retry_on_startup=True,
    broker_transport_options={'visibility_timeout': 86400},
    task_ignore_result=True,
    beat_schedule={
        'dispatch-saved-jobs': {'task': 'app.tasks.dispatch', 'schedule': 10.0},
    },
)


def has_lock(jid):
    db.job(jid)
    lock_file = settings.DATA / (jid + '.lock')
    with lock_file.open('a+') as file:
        file.seek(0)
        if _lock_file(file):
            _unlock_file(file)
            return False
        return True


def checkpoint(jid):
    job = db.job(jid)
    if job['requested']:
        raise media.Interrupted(job['requested'])


@celery.task(name='app.tasks.dispatch')
def dispatch():
    with db.connect() as connection:
        ids = [row['id'] for row in connection.execute("SELECT id FROM jobs WHERE state='queued'")]
    for jid in ids:
        run_job.delay(jid)


@celery.task(name='app.tasks.run_job')
def run_job(jid):
    lock_file = settings.DATA / (jid + '.lock')
    with lock_file.open('a+') as lock:
        lock.seek(0)
        if not _lock_file(lock):
            return
        try:
            job = db.job(jid)
            if job['state'] not in ('queued', 'running'):
                return
            config = json.loads(job['config'])
            source = media.local_path(config['source'])
            if [source.stat().st_size, source.stat().st_mtime_ns] != config['source_stat']:
                raise ValueError('Source file changed since planning')
            checkpoint(jid)

            output = media.local_path(job['output'], False)
            if output.exists():
                marker = output / '.clipdesk-job'
                if not marker.is_file() or marker.read_text() != jid:
                    raise ValueError('Output folder is not owned by this batch')
            else:
                output.mkdir()
                (output / '.clipdesk-job').write_text(jid)

            db.update(jid, state='running', error='', stage='🎬 Clipping')
            clips = db.details(jid)['clips']
            total = len(clips)
            all_ready = total > 0 and all(
                clip['state'] == 'ready'
                and media.local_path(clip['path'], False).exists()
                and media.checksum(media.local_path(clip['path'], False)) == clip['checksum']
                for clip in clips
            )
            if all_ready:
                db.event(jid, f'⚡ All {total} clips already encoded on disk; skipping clipping')
            else:
                for index, clip in enumerate(clips):
                    checkpoint(jid)
                    path = media.local_path(clip['path'], False)
                    if clip['state'] == 'ready' and path.exists() and media.checksum(path) == clip['checksum']:
                        continue
                    path.parent.mkdir(parents=True, exist_ok=True)
                    digest = media.encode(
                        source,
                        path,
                        clip['start'],
                        clip['duration'],
                        config['framing'],
                        lambda: checkpoint(jid),
                        lambda progress: db.update(
                            jid,
                            progress=(index + progress) / total,
                            stage=f'🎬 Clipping {index + 1} of {total}',
                        ),
                    )
                    with db.connect() as connection:
                        connection.execute(
                            "UPDATE clips SET state='ready',checksum=? WHERE id=?",
                            (digest, clip['id']),
                        )
                    db.event(jid, f'🎬 Clip {clip["part"]} ready')
                    export_manifest(jid)

            checkpoint(jid)
            db.update(jid, state='completed', progress=1, stage='✅ Clips ready')
            db.event(jid, f'🎉 Batch completed. {total} local clip(s) are ready.')
            export_manifest(jid)
            notify_slack(
                f"✅ Clips Ready: {config.get('folder', jid)}",
                f"Batch '{config.get('folder', jid)}' is clipped and ready for Drive staging.",
                status='success',
            )
        except media.Interrupted as exc:
            action = str(exc)
            db.update(
                jid,
                state='cancelled' if action == 'cancel' else 'paused',
                stage='Cancelled' if action == 'cancel' else 'Paused',
            )
            db.event(jid, f'Local clipping {action}ed by user.')
            notify_slack(
                f"⏸️ Batch {action.capitalize()}: {config.get('folder', jid)}",
                f"Batch '{config.get('folder', jid)}' was {action}ed.",
                status='info',
            )
        except Exception as exc:
            db.update(jid, state='failed', error=str(exc), stage='Needs attention')
            db.event(jid, str(exc))
            notify_slack(
                f"❌ Batch Failed: {config.get('folder', jid) if 'config' in locals() else jid}",
                f"Clipping error: {str(exc)}",
                status='error',
            )
        finally:
            export_manifest(jid)
            _unlock_file(lock)
