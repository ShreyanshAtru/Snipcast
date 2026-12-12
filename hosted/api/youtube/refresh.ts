import { adminClient, authenticatedUser, decryptSecret, encryptSecret, googleGet, googleTokenRequest, json, logServerError, methodNotAllowed, requireGoogleConfig, requireSameOrigin, withErrors, ApiError } from '../../server/youtube.mjs';

export default { async fetch(request: Request) {
  return withErrors(async () => {
    if (request.method !== 'POST') return methodNotAllowed('POST');
    requireSameOrigin(request);
    const user = await authenticatedUser(request);
    const input = await request.json().catch(() => ({}));
    if (typeof input.id !== 'string') throw new ApiError(400, 'A YouTube connection ID is required.');
    const db = adminClient();
    const { data: connection, error } = await db.from('youtube_connections').select('id,channel_id,refresh_token_encrypted,status').eq('id', input.id).eq('owner_id', user.id).maybeSingle();
    if (error) {
      logServerError('supabase.youtube_connection.refresh_lookup_failed', { youtubeConnectionId: input.id, ownerId: user.id }, error);
      throw new ApiError(503, 'Could not load the YouTube connection.');
    }
    if (!connection || !connection.refresh_token_encrypted || connection.status === 'disconnected') throw new ApiError(404, 'Reconnect this YouTube channel before checking it.');
    const { googleClientId, googleClientSecret } = requireGoogleConfig();
    try {
      const refreshToken = decryptSecret(connection.refresh_token_encrypted, `${user.id}:${connection.channel_id}`);
      const tokens = await googleTokenRequest({ client_id: googleClientId, client_secret: googleClientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' });
      const channelUrl = new URL('https://www.googleapis.com/youtube/v3/channels');
      channelUrl.search = new URLSearchParams({ part: 'id', mine: 'true', maxResults: '50' }).toString();
      const data = await googleGet(channelUrl.toString(), tokens.access_token);
      const stillAuthorized = (data.items || []).some((channel: any) => channel.id === connection.channel_id);
      if (!stillAuthorized) throw new ApiError(401, 'The selected channel is no longer available to this Google account. Reconnect it.');
      const update: Record<string, string> = { status: 'connected', updated_at: new Date().toISOString() };
      if (tokens.refresh_token) update.refresh_token_encrypted = encryptSecret(tokens.refresh_token, `${user.id}:${connection.channel_id}`);
      const { error: updateError } = await db.from('youtube_connections').update(update).eq('id', connection.id).eq('owner_id', user.id);
      if (updateError) {
        logServerError('supabase.youtube_connection.refresh_status.save_failed', { youtubeConnectionId: connection.id, ownerId: user.id }, updateError);
        throw new ApiError(503, 'YouTube token refreshed, but connection state could not be updated.');
      }
      return json({ status: 'connected' });
    } catch (refreshError: any) {
      logServerError('youtube.oauth.connection_check.failed', { youtubeConnectionId: connection.id, ownerId: user.id, httpStatus: refreshError?.status || null }, refreshError);
      if (refreshError?.status === 401 || /invalid_grant|expired or revoked|no longer available/i.test(refreshError?.message || '')) {
        const { error: statusError } = await db.from('youtube_connections').update({ status: 'reauthorization_required', updated_at: new Date().toISOString() }).eq('id', connection.id).eq('owner_id', user.id);
        if (statusError) logServerError('supabase.youtube_connection.reauthorization_status.save_failed', { youtubeConnectionId: connection.id, ownerId: user.id }, statusError);
        throw new ApiError(409, 'Google authorization expired or was revoked. Reconnect this channel.');
      }
      throw refreshError;
    }
  }, request);
} };
