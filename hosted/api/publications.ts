import { inngest } from '../server/inngest.mjs';
import { cancelScheduledYoutubeVideo } from '../server/publication-worker.mjs';
import { validatePublicationInput } from '../server/publications.mjs';
import { adminClient, ApiError, authenticatedUser, json, logServerError, methodNotAllowed, requireSameOrigin, withErrors } from '../server/youtube.mjs';

async function parseBody(request: Request) {
  const input = await request.json().catch(() => { throw new ApiError(400, 'Request body must be valid JSON.'); });
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ApiError(400, 'Request body must be a JSON object.');
  return input;
}

async function enqueue(publicationId: string, scheduleRevision: number) {
  try {
    await inngest.send({
      id: `${publicationId}-${scheduleRevision}`,
      name: 'snipcast/publication.queued',
      data: { publicationId, scheduleRevision },
    });
  } catch (error) {
    logServerError('inngest.enqueue.failed', { publicationId, scheduleRevision }, error);
    const { error: statusError } = await adminClient().from('publications').update({
      status: 'failed',
      last_error: 'The publishing service could not accept this schedule. Try scheduling it again.',
      updated_at: new Date().toISOString(),
    }).eq('id', publicationId).eq('schedule_revision', scheduleRevision).eq('status', 'queued');
    if (statusError) logServerError('supabase.publication.enqueue_failure_status.save_failed', { publicationId, scheduleRevision }, statusError);
    throw new ApiError(503, 'The publishing service is temporarily unavailable. Try again in a moment.');
  }
}

export default { async fetch(request: Request) {
  return withErrors(async () => {
    if (!['POST', 'PUT', 'DELETE'].includes(request.method)) return methodNotAllowed('POST, PUT, DELETE');
    requireSameOrigin(request);
    const user = await authenticatedUser(request);
    const db = adminClient();
    const input = await parseBody(request);

    if (request.method === 'DELETE') {
      if (typeof input.id !== 'string') throw new ApiError(400, 'A scheduled publication ID is required.');
      const { data: current, error: lookupError } = await db.from('publications')
        .select('id,status').eq('id', input.id).eq('owner_id', user.id).maybeSingle();
      if (lookupError) {
        logServerError('supabase.publication.cancel_lookup.failed', { publicationId: input.id, ownerId: user.id }, lookupError);
        throw new ApiError(503, 'Could not load this schedule.');
      }
      if (!current) throw new ApiError(404, 'Scheduled publication not found.');
      if (current.status === 'scheduled') {
        try { await cancelScheduledYoutubeVideo(input.id, user.id); }
        catch (error: any) { throw new ApiError(409, error.message || 'Could not cancel this YouTube release.'); }
      } else if (current.status !== 'queued') {
        throw new ApiError(409, 'This clip is uploading or already published. Wait for the upload to finish or check YouTube Studio.');
      }
      const { data, error } = await db.from('publications').update({
        status: 'cancelled', last_error: null, updated_at: new Date().toISOString(),
      }).eq('id', input.id).eq('owner_id', user.id).eq('status', current.status).select('id').maybeSingle();
      if (error) {
        logServerError('supabase.publication.cancel_status.save_failed', { publicationId: input.id, ownerId: user.id }, error);
        throw new ApiError(503, 'YouTube was updated, but Snipcast could not save the cancellation.');
      }
      if (!data) throw new ApiError(409, 'This schedule changed while it was being cancelled. Refresh and check YouTube Studio.');
      return json({ cancelled: true });
    }

    let values;
    try { values = validatePublicationInput(input); }
    catch (error: any) { throw new ApiError(400, error.message); }

    const [{ data: clip, error: clipError }, { data: connection, error: connectionError }] = await Promise.all([
      db.from('clips').select('id').eq('id', values.clip_id).eq('owner_id', user.id).eq('status', 'staged').maybeSingle(),
      db.from('youtube_connections').select('id,scopes').eq('id', values.youtube_connection_id).eq('owner_id', user.id).eq('status', 'connected').maybeSingle(),
    ]);
    if (clipError || connectionError) {
      logServerError('supabase.publication.selection_validation.failed', {
        clipId: values.clip_id,
        youtubeConnectionId: values.youtube_connection_id,
        userId: user.id,
        timestamp: new Date().toISOString(),
      }, null, {
        clipError: clipError ? {
          message: clipError.message || null,
          code: clipError.code || null,
          details: clipError.details || null,
          hint: clipError.hint || null,
        } : null,
        connectionError: connectionError ? {
          message: connectionError.message || null,
          code: connectionError.code || null,
          details: connectionError.details || null,
          hint: connectionError.hint || null,
        } : null,
      });
      throw new ApiError(503, 'Could not verify the selected clip and YouTube channel.');
    }
    if (!clip) throw new ApiError(404, 'That staged clip was not found in your library.');
    if (!connection) throw new ApiError(400, 'Reconnect and select an active YouTube channel.');
    if (!connection.scopes?.includes('https://www.googleapis.com/auth/youtube.force-ssl')) {
      throw new ApiError(400, 'Reconnect this YouTube channel to approve video scheduling access.');
    }

    if (request.method === 'POST') {
      const { data, error } = await db.from('publications').insert({ ...values, owner_id: user.id })
        .select('id,schedule_revision').single();
      if (error) {
        logServerError('supabase.publication.create.failed', { clipId: values.clip_id, youtubeConnectionId: values.youtube_connection_id, ownerId: user.id }, error);
        if (error.code === '23505') throw new ApiError(409, 'This clip already has an active schedule.');
        throw new ApiError(503, 'Could not save the schedule.');
      }
      await enqueue(data.id, data.schedule_revision);
      return json({ scheduled: true, id: data.id }, 201);
    }

    if (typeof input.id !== 'string') throw new ApiError(400, 'A scheduled publication ID is required.');
    const { data: current, error: currentError } = await db.from('publications').select('id,status,schedule_revision')
      .eq('id', input.id).eq('owner_id', user.id).in('status', ['queued', 'failed']).maybeSingle();
    if (currentError) {
      logServerError('supabase.publication.update_lookup.failed', { publicationId: input.id, ownerId: user.id }, currentError);
      throw new ApiError(503, 'Could not load the queued schedule.');
    }
    if (!current) throw new ApiError(409, 'This schedule is no longer waiting in the queue. Refresh and try again.');
    const nextRevision = current.schedule_revision + 1;
    const { data, error } = await db.from('publications').update({
      ...values,
      status: 'queued',
      schedule_revision: nextRevision,
      last_error: null,
      updated_at: new Date().toISOString(),
    }).eq('id', current.id).eq('owner_id', user.id).eq('status', current.status)
      .eq('schedule_revision', current.schedule_revision).select('id').maybeSingle();
    if (error) {
      logServerError('supabase.publication.update.failed', { publicationId: current.id, scheduleRevision: nextRevision, ownerId: user.id }, error);
      throw new ApiError(503, 'Could not update the schedule.');
    }
    if (!data) throw new ApiError(409, 'This schedule changed while you were editing it. Refresh and try again.');
    await enqueue(current.id, nextRevision);
    return json({ scheduled: true, id: current.id, updated: true });
  }, request);
} };
