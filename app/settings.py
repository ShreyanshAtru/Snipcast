import os
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit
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


def validated_supabase_base_url(value=None):
    """Return a safe Supabase origin, rejecting malformed or non-Supabase URLs."""
    candidate = (SUPABASE_URL if value is None else value).strip().rstrip('/')
    try:
        parsed = urlsplit(candidate)
        hostname = (parsed.hostname or '').lower()
        port = parsed.port
    except (AttributeError, ValueError):
        raise ValueError('SUPABASE_URL must be a valid Supabase project URL') from None

    local_host = hostname in {'localhost', '127.0.0.1', '::1'}
    local_url = parsed.scheme == 'http' and local_host and port in {None, 54321}
    cloud_url = (
        parsed.scheme == 'https'
        and hostname.endswith('.supabase.co')
        and port in {None, 443}
    )
    if (
        not (local_url or cloud_url)
        or not parsed.netloc
        or parsed.username is not None
        or parsed.password is not None
        or parsed.path not in {'', '/'}
        or parsed.query
        or parsed.fragment
        or any(char in candidate for char in '\r\n\\')
    ):
        raise ValueError('SUPABASE_URL must be an HTTPS Supabase project URL')

    return urlunsplit((parsed.scheme, parsed.netloc, '', '', ''))
