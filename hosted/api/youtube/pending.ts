import { adminClient, authenticatedUser, config, cookieValue, decryptSecret, encryptSecret, json, logServerError, methodNotAllowed, pendingCookie, requireSameOrigin, withErrors, ApiError } from '../../server/youtube.mjs';

async function loadPending(request: Request, ownerId: string) {
  const id = cookieValue(request, 'snipcast_youtube_pending');
  if (!id) return null;
  const db = adminClient();
  const { data, error } = await db.from('youtube_oauth_pending').select('*').eq('id', id).eq('owner_id', ownerId).gt('expires_at', new Date().toISOString()).maybeSingle();
  if (error) {
    logServerError('supabase.youtube_oauth.pending.load_failed', { ownerId }, error);
    throw new ApiError(503, 'Could not load the pending YouTube authorization.');
  }
  return data;
}

export default { async fetch(request: Request) {
  return withErrors(async () => {
    if (!['GET', 'POST', 'DELETE'].includes(request.method)) return methodNotAllowed('GET, POST, DELETE');
    const user = await authenticatedUser(request);
    const pending = await loadPending(request, user.id);
    if (request.method === 'DELETE') {
      requireSameOrigin(request);
      if (pending) {
        const db = adminClient();
        const { error } = await db.from('youtube_oauth_pending').delete().eq('id', pending.id).eq('owner_id', user.id);
        if (error) {
          logServerError('supabase.youtube_oauth.pending.cancel_failed', { ownerId: user.id }, error);
          throw new ApiError(503, 'Could not clear the pending YouTube authorization.');
        }
      }
      return json({ cancelled: true }, 200, { 'Set-Cookie': pendingCookie() });
    }
    if (!pending) return json({ error: 'No pending YouTube account selection was found. Restart the connection flow.' }, 404, { 'Set-Cookie': pendingCookie() });
    if (request.method === 'GET') return json({ googleAccount: pending.google_email, channels: pending.channels });

    requireSameOrigin(request);
    const input = await request.json().catch(() => ({}));
    const requestedIds = Array.isArray(input.channel_ids) ? [...new Set(input.channel_ids.filter((id: unknown) => typeof id === 'string'))] : [];
    const candidates = new Map((pending.channels as any[]).map((channel) => [channel.id, channel]));
    if (requestedIds.length === 0 || requestedIds.length > 50 || requestedIds.some((id: string) => !candidates.has(id))) throw new ApiError(400, 'Select at least one valid YouTube channel.');
    const refreshToken = decryptSecret(pending.refresh_token_encrypted, `${user.id}:${pending.id}`);
    const rows = requestedIds.map((id: string) => {
      const channel: any = candidates.get(id);
      return {
        owner_id: user.id, google_subject: pending.google_subject, google_email: pending.google_email,
        channel_id: channel.id, channel_title: channel.title, channel_thumbnail_url: channel.thumbnail_url,
        scopes: pending.scopes,
        refresh_token_encrypted: encryptSecret(refreshToken, `${user.id}:${channel.id}`),
        status: 'connected', connected_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      };
    });
    const db = adminClient();
    const { error } = await db.from('youtube_connections').upsert(rows, { onConflict: 'owner_id,channel_id' });
    if (error) {
      logServerError('supabase.youtube_connections.save_failed', { ownerId: user.id, selectedCount: requestedIds.length }, error);
      throw new ApiError(503, 'Could not save the selected YouTube channels.');
    }
    const { error: deleteError } = await db.from('youtube_oauth_pending').delete().eq('id', pending.id).eq('owner_id', user.id);
    if (deleteError) {
      logServerError('supabase.youtube_oauth.pending.cleanup_failed', { ownerId: user.id }, deleteError);
      throw new ApiError(503, 'Channels were saved, but pending authorization cleanup failed.');
    }
    return json({ saved: requestedIds.length }, 200, { 'Set-Cookie': pendingCookie() });
  }, request);
} };
