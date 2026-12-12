import { adminClient, authenticatedUser, json, logServerError, methodNotAllowed, withErrors } from '../../server/youtube.mjs';

export default { async fetch(request: Request) {
  return withErrors(async () => {
    if (request.method !== 'GET') return methodNotAllowed('GET');
    const user = await authenticatedUser(request);
    const db = adminClient();
    const [{ data, error }, { data: schedules, error: schedulesError }] = await Promise.all([
      db.from('youtube_connections').select('id,google_email,channel_id,channel_title,channel_thumbnail_url,scopes,status,connected_at').eq('owner_id', user.id).order('connected_at', { ascending: false }),
      db.from('publications').select('youtube_connection_id').eq('owner_id', user.id).in('status', ['queued', 'uploading', 'scheduled']),
    ]);
    if (error || schedulesError) {
      if (error) logServerError('supabase.youtube_connections.list_failed', { ownerId: user.id }, error);
      if (schedulesError) logServerError('supabase.publication.connection_counts.load_failed', { ownerId: user.id }, schedulesError);
      throw new Error('Could not load YouTube connection metadata.');
    }
    const countByConnection = new Map<string, number>();
    (schedules || []).forEach((row: any) => { if (row.youtube_connection_id) countByConnection.set(row.youtube_connection_id, (countByConnection.get(row.youtube_connection_id) || 0) + 1); });
    return json({ accounts: (data || []).map((row: any) => ({
      id: row.id, channelId: row.channel_id, channelName: row.channel_title, channelThumbnailUrl: row.channel_thumbnail_url,
      googleAccount: row.google_email,
      status: row.status === 'connected' && !row.scopes?.includes('https://www.googleapis.com/auth/youtube.force-ssl') ? 'reauthorization_required' : row.status,
      connectedAt: row.connected_at,
      scheduledCount: countByConnection.get(row.id) || 0,
    })) });
  }, request);
} };
