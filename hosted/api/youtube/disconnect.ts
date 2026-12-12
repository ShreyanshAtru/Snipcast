import { adminClient, authenticatedUser, json, logServerError, methodNotAllowed, requireSameOrigin, withErrors, ApiError } from '../../server/youtube.mjs';

export default { async fetch(request: Request) {
  return withErrors(async () => {
    if (request.method !== 'POST') return methodNotAllowed('POST');
    requireSameOrigin(request);
    const user = await authenticatedUser(request);
    const input = await request.json().catch(() => ({}));
    if (typeof input.id !== 'string') throw new ApiError(400, 'A YouTube connection ID is required.');
    const db = adminClient();
    const { data, error } = await db.from('youtube_connections').update({ status: 'disconnected', refresh_token_encrypted: null, updated_at: new Date().toISOString() }).eq('id', input.id).eq('owner_id', user.id).select('id').maybeSingle();
    if (error) {
      logServerError('supabase.youtube_connection.disconnect_failed', { youtubeConnectionId: input.id, ownerId: user.id }, error);
      throw new ApiError(503, 'Could not disconnect the YouTube channel.');
    }
    if (!data) throw new ApiError(404, 'YouTube connection not found.');
    return json({ disconnected: true });
  }, request);
} };
