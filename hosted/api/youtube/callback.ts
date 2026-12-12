import { randomUUID } from 'node:crypto';
import { adminClient, encryptSecret, googleGet, googleTokenRequest, json, logServerError, pendingCookie, requireGoogleConfig, sha256, ApiError } from '../../server/youtube.mjs';

function redirect(path: string, cookie?: string) {
  const { appUrl } = requireGoogleConfig();
  const target = new URL(path, appUrl);
  return new Response(null, { status: 302, headers: { Location: target.toString(), ...(cookie ? { 'Set-Cookie': cookie } : {}), 'Cache-Control': 'no-store' } });
}

export default { async fetch(request: Request) {
  try {
    if (request.method !== 'GET') return new Response('Method not allowed.', { status: 405, headers: { Allow: 'GET' } });
    const requestUrl = new URL(request.url);
    const state = requestUrl.searchParams.get('state');
    const oauthError = requestUrl.searchParams.get('error');
    const code = requestUrl.searchParams.get('code');
    if (!state || state.length > 256) return redirect('/?youtube_error=invalid_callback', pendingCookie());

    const { googleClientId, googleClientSecret, googleRedirectUri } = requireGoogleConfig();
    const db = adminClient();
    const consumedAt = new Date().toISOString();
    const { data: stateRow, error: stateError } = await db.from('youtube_oauth_states')
      .update({ consumed_at: consumedAt })
      .eq('state_hash', sha256(state)).is('consumed_at', null).gt('expires_at', consumedAt)
      .select('owner_id').maybeSingle();
    if (stateError || !stateRow) return redirect('/?youtube_error=expired_state', pendingCookie());
    if (oauthError) return redirect(`/?youtube_error=${encodeURIComponent(oauthError === 'access_denied' ? 'access_denied' : 'oauth_failed')}`, pendingCookie());
    if (!code) return redirect('/?youtube_error=invalid_callback', pendingCookie());

    const tokens = await googleTokenRequest({
      code, client_id: googleClientId, client_secret: googleClientSecret,
      redirect_uri: googleRedirectUri, grant_type: 'authorization_code',
    });
    if (!tokens.access_token || !tokens.refresh_token) return redirect('/?youtube_error=missing_refresh_token', pendingCookie());
    const scopes = String(tokens.scope || '').split(/\s+/).filter(Boolean);
    if (!scopes.includes('https://www.googleapis.com/auth/youtube.upload')
      || !scopes.includes('https://www.googleapis.com/auth/youtube.readonly')
      || !scopes.includes('https://www.googleapis.com/auth/youtube.force-ssl')) {
      return redirect('/?youtube_error=missing_scope', pendingCookie());
    }

    const identity = await googleGet('https://openidconnect.googleapis.com/v1/userinfo', tokens.access_token);
    if (!identity.sub || !identity.email || identity.email_verified !== true) return redirect('/?youtube_error=identity_unavailable', pendingCookie());
    const channelUrl = new URL('https://www.googleapis.com/youtube/v3/channels');
    channelUrl.search = new URLSearchParams({ part: 'id,snippet', mine: 'true', maxResults: '50' }).toString();
    const channelData = await googleGet(channelUrl.toString(), tokens.access_token);
    const channels = (channelData.items || []).filter((channel: any) => channel.id && channel.snippet?.title).map((channel: any) => ({
      id: channel.id,
      title: channel.snippet.title,
      thumbnail_url: channel.snippet.thumbnails?.default?.url || channel.snippet.thumbnails?.medium?.url || null,
    }));
    if (!channels.length) return redirect('/?youtube_error=no_channel', pendingCookie());

    const pendingId = randomUUID();
    const encrypted = encryptSecret(tokens.refresh_token, `${stateRow.owner_id}:${pendingId}`);
    const { error: pendingError } = await db.from('youtube_oauth_pending').insert({
      id: pendingId,
      owner_id: stateRow.owner_id,
      google_subject: identity.sub,
      google_email: identity.email,
      refresh_token_encrypted: encrypted,
      scopes,
      channels,
      expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    });
    if (pendingError) {
      logServerError('supabase.youtube_oauth.pending.save_failed', { ownerId: stateRow.owner_id }, pendingError);
      throw new ApiError(503, 'Could not finish saving the YouTube connection.');
    }
    return redirect('/?youtube=choose', pendingCookie(pendingId, 600));
  } catch (error: any) {
    logServerError('youtube.oauth.callback.failed', { route: '/api/youtube/callback', method: request.method }, error);
    try { return redirect('/?youtube_error=callback_failed', pendingCookie()); }
    catch { return json({ error: 'YouTube authorization could not be completed.' }, 500); }
  }
} };
