import os
from pathlib import Path
from dotenv import load_dotenv
ROOT = Path(__file__).resolve().parents[1]
load_dotenv(ROOT / '.env')
DATA = Path(os.getenv('APP_DATA', str(ROOT / 'data'))).expanduser().resolve()
DATA.mkdir(parents=True, exist_ok=True)
ALLOWED_ROOT = Path(os.getenv('MEDIA_ROOT', str(Path.home()))).expanduser().resolve()
REDIS_URL = os.getenv('REDIS_URL', 'redis://127.0.0.1:6381/0')
ORIGIN = os.getenv('APP_ORIGIN', 'http://127.0.0.1:8787')
MAX_CLIPS = int(os.getenv('MAX_CLIPS', '500'))
SUPABASE_URL = os.getenv('SUPABASE_URL', '').strip().rstrip('/')
SUPABASE_PUBLISHABLE_KEY = os.getenv('SUPABASE_PUBLISHABLE_KEY', '').strip()
SUPABASE_ENABLED = bool(SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY)
