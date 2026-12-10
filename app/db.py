import contextlib, json, sqlite3, time
from .settings import DATA
DB = DATA / 'jobs.sqlite3'
@contextlib.contextmanager
def connect():
    c = sqlite3.connect(DB, timeout=30)
    c.row_factory = sqlite3.Row
    c.execute('PRAGMA foreign_keys=ON')
    try:
        yield c
        c.commit()
    except BaseException:
        c.rollback(); raise
    finally: c.close()
def init():
    with connect() as c:
        c.execute('PRAGMA journal_mode=WAL')
        c.executescript('''
        CREATE TABLE IF NOT EXISTS jobs (
          id TEXT PRIMARY KEY, fingerprint TEXT UNIQUE NOT NULL, config TEXT NOT NULL,
          output TEXT UNIQUE NOT NULL, state TEXT NOT NULL, requested TEXT NOT NULL DEFAULT '',
          progress REAL NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '', created REAL NOT NULL,
          updated REAL NOT NULL, mode TEXT NOT NULL, stage TEXT NOT NULL DEFAULT 'Waiting for worker',
          drive_folder_id TEXT NOT NULL DEFAULT '', owner_id TEXT NOT NULL DEFAULT 'local');
        CREATE TABLE IF NOT EXISTS clips (
          id TEXT PRIMARY KEY, job_id TEXT REFERENCES jobs(id), part INTEGER, start REAL, duration REAL,
          path TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending', checksum TEXT,
          drive_file_id TEXT, UNIQUE(job_id,part));
        CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, job_id TEXT, at REAL, message TEXT);
        ''')
        # Additive migrations for existing local databases.
        job_columns = {r['name'] for r in c.execute('PRAGMA table_info(jobs)')}
        if 'drive_folder_id' not in job_columns:
            c.execute("ALTER TABLE jobs ADD COLUMN drive_folder_id TEXT NOT NULL DEFAULT ''")
        if 'owner_id' not in job_columns:
            c.execute("ALTER TABLE jobs ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'local'")
        c.execute('CREATE INDEX IF NOT EXISTS jobs_owner_created ON jobs(owner_id,created DESC)')
        clip_columns = {r['name'] for r in c.execute('PRAGMA table_info(clips)')}
        if 'drive_file_id' not in clip_columns:
            c.execute('ALTER TABLE clips ADD COLUMN drive_file_id TEXT')
def job(jid, owner_id=None):
    with connect() as c:
        if owner_id is None:
            row=c.execute('SELECT * FROM jobs WHERE id=?',(jid,)).fetchone()
        else:
            row=c.execute('SELECT * FROM jobs WHERE id=? AND owner_id=?',(jid,owner_id)).fetchone()
    if not row: raise ValueError('Batch not found')
    return dict(row)
def update(jid, **fields):
    allowed={'state','requested','progress','error','stage'}
    if not set(fields)<=allowed: raise ValueError('Invalid job field')
    fields['updated']=time.time()
    with connect() as c:
        c.execute('UPDATE jobs SET '+','.join(f'{k}=?' for k in fields)+' WHERE id=?',(*fields.values(),jid))
def event(jid, message):
    with connect() as c: c.execute('INSERT INTO events(job_id,at,message) VALUES(?,?,?)',(jid,time.time(),message))

def set_drive_folder_id(jid, folder_id):
    folder_id = str(folder_id).strip()
    if not folder_id or len(folder_id) > 512:
        raise ValueError('Invalid Google Drive folder ID')
    with connect() as c:
        if not c.execute('SELECT 1 FROM jobs WHERE id=?', (jid,)).fetchone():
            raise ValueError('Batch not found')
        c.execute('UPDATE jobs SET drive_folder_id=?,updated=? WHERE id=?', (folder_id,time.time(),jid))

def set_drive_file_id(clip_id, file_id):
    file_id = str(file_id).strip()
    if not file_id or len(file_id) > 512:
        raise ValueError('Invalid Google Drive file ID')
    with connect() as c:
        row = c.execute('SELECT state,drive_file_id FROM clips WHERE id=?', (clip_id,)).fetchone()
        if not row:
            raise ValueError('Clip not found')
        if row['state'] != 'ready':
            raise ValueError('Only a ready clip can be staged to Drive')
        if row['drive_file_id'] and row['drive_file_id'] != file_id:
            raise ValueError('Clip is already linked to a different Drive file')
        c.execute('UPDATE clips SET drive_file_id=? WHERE id=?', (file_id, clip_id))

def details(jid, owner_id=None):
    data=job(jid, owner_id); data['config']=json.loads(data['config'])
    with connect() as c:
        data['clips']=[dict(r) for r in c.execute('SELECT * FROM clips WHERE job_id=? ORDER BY part',(jid,))]
        data['events']=[dict(r) for r in c.execute('SELECT at,message FROM events WHERE job_id=? ORDER BY id DESC LIMIT 100',(jid,))]
    return data
init()
