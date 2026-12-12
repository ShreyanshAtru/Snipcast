import { inngest } from './inngest.mjs';
import {
  adminClient,
  config,
  decryptSecret,
  encryptSecret,
  googleTokenRequest,
  logServerError,
  logServerEvent,
} from './youtube.mjs';

export const YOUTUBE_UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
const MAX_SCHEDULE_HOURS = 12;
const MAX_PUBLICATION_CHECKS = 12;

async function externalErrorDetails(response) {
  const body = await response.clone().json().catch(() => null);
  const googleError = body?.error;
  const reasons = Array.isArray(googleError?.errors)
    ? googleError.errors.map(item => ({ reason: item.reason, message: item.message }))
    : [];
  return {
    httpStatus: response.status,
    statusText: response.statusText,
    providerCode: body?.code || body?.statusCode || (typeof googleError === 'string' ? googleError : googleError?.status) || null,
    providerMessage: body?.message || (typeof googleError === 'object' ? googleError?.message : null)
      || body?.error_description || (typeof googleError === 'string' ? googleError : null),
    reasons,
  };
}

async function logExternalFailure(event, response, context = {}) {
  logServerError(event, context, null, { external: await externalErrorDetails(response) });
}

function publicationContext(publication) {
  return {
    publicationId: publication?.id,
    scheduleRevision: publication?.schedule_revision,
    clipId: publication?.clip_id,
    youtubeConnectionId: publication?.youtube_connection_id,
  };
}

async function fetchForStage(event, context, url, options) {
  try {
    return await fetch(url, options);
  } catch (error) {
    logServerError(event, context, error);
    throw error;
  }
}

export function scheduledVideoMetadata(publication, now = new Date()) {
  const scheduledAt = new Date(publication.scheduled_at);
  if (!Number.isFinite(scheduledAt.valueOf())) throw new Error('Scheduled time is invalid.');
  if (scheduledAt <= now) throw new Error('Schedule time passed before the upload started. Reschedule this clip.');
  if (scheduledAt > new Date(now.valueOf() + MAX_SCHEDULE_HOURS * 60 * 60 * 1000)) {
    throw new Error('This schedule is outside the 12-hour publishing window. Reschedule this clip.');
  }
  const title = String(publication.title || '').trim();
  const description = String(publication.description || '');
  if (title.length < 1 || title.length > 100 || /[<>]/.test(title)) {
    throw new Error('YouTube titles must be 1–100 characters and cannot include < or >.');
  }
  if (description.length > 5000) throw new Error('YouTube descriptions cannot exceed 5,000 characters.');
  if (publication.visibility !== 'public') {
    throw new Error('Scheduled YouTube clips must be set to publish publicly.');
  }
  return {
    snippet: {
      title,
      description,
      categoryId: '22',
      tags: Array.isArray(publication.tags) ? publication.tags : [],
    },
    status: {
      privacyStatus: 'private',
      selfDeclaredMadeForKids: Boolean(publication.made_for_kids),
    },
  };
}

export function scheduledYoutubeStatus(publication, now = new Date()) {
  const scheduledAt = new Date(publication.scheduled_at);
  if (!Number.isFinite(scheduledAt.valueOf()) || scheduledAt <= now) {
    throw new Error('The release time passed before the clip finished uploading. Edit the schedule and try again.');
  }
  if (scheduledAt > new Date(now.valueOf() + MAX_SCHEDULE_HOURS * 60 * 60 * 1000)) {
    throw new Error('This schedule is outside the 12-hour publishing window. Edit the schedule and try again.');
  }
  return {
    privacyStatus: 'private',
    publishAt: scheduledAt.toISOString(),
    selfDeclaredMadeForKids: Boolean(publication.made_for_kids),
  };
}

export function parseNextOffset(response, totalBytes) {
  const range = response.headers.get('range') || '';
  const match = /^bytes=0-(\d+)$/.exec(range);
  const nextOffset = match ? Number(match[1]) + 1 : 0;
  if (!Number.isSafeInteger(nextOffset) || nextOffset < 0 || nextOffset >= totalBytes) {
    throw new Error('YouTube returned an invalid resumable upload offset.');
  }
  return nextOffset;
}

function assertYoutubeUploadUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || !['www.googleapis.com', 'youtube.googleapis.com'].includes(url.hostname)) {
    throw new Error('YouTube returned an invalid upload session URL.');
  }
  return url.toString();
}

async function accessTokenFor(connection, context = {}) {
  const { googleClientId, googleClientSecret } = config();
  if (!googleClientId || !googleClientSecret) throw new Error('YouTube publishing is not configured on the server.');
  const refreshToken = decryptSecret(connection.refresh_token_encrypted, `${connection.owner_id}:${connection.channel_id}`);
  logServerEvent('youtube.oauth.refresh.started', { ...context, youtubeConnectionId: connection.id });
  try {
    const token = await googleTokenRequest({
      client_id: googleClientId,
      client_secret: googleClientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    });
    if (!token.access_token) throw new Error('Google did not return an access token.');
    if (token.refresh_token) {
      const db = adminClient();
      const { error } = await db.from('youtube_connections').update({
        refresh_token_encrypted: encryptSecret(token.refresh_token, `${connection.owner_id}:${connection.channel_id}`),
        updated_at: new Date().toISOString(),
      }).eq('id', connection.id).eq('owner_id', connection.owner_id);
      if (error) {
        logServerError('supabase.youtube.refresh_token.save_failed', {
          ...context, youtubeConnectionId: connection.id,
        }, error);
        throw new Error('Could not save the refreshed YouTube credentials.');
      }
    }
    logServerEvent('youtube.oauth.refresh.completed', { ...context, youtubeConnectionId: connection.id });
    return token.access_token;
  } catch (error) {
    const message = String(error?.message || '');
    const providerCode = /^(invalid_grant|invalid_client|unauthorized_client):/i.exec(message)?.[1] || null;
    const providerDescription = providerCode ? message.slice(providerCode.length + 1).trim() : message;
    logServerError('youtube.oauth.refresh.failed', {
      ...context,
      youtubeConnectionId: connection.id,
      httpStatus: error?.status || null,
      providerCode,
    }, error, { providerDescription });
    if (error?.status === 401 || /invalid_grant/i.test(error?.message || '')) {
      const db = adminClient();
      await db.from('youtube_connections').update({
        status: 'reauthorization_required',
        updated_at: new Date().toISOString(),
      }).eq('id', connection.id).eq('owner_id', connection.owner_id);
      throw new Error('Google authorization expired or was revoked. Reconnect this channel.');
    }
    throw error;
  }
}

async function getPublicationContext(publicationId) {
  const db = adminClient();
  const { data: publication, error: publicationError } = await db.from('publications')
    .select('id,owner_id,clip_id,scheduled_at,title,description,tags,visibility,made_for_kids,status,youtube_connection_id,youtube_video_id,youtube_upload_session_encrypted,upload_offset,upload_size_bytes,schedule_revision')
    .eq('id', publicationId).maybeSingle();
  if (publicationError || !publication) {
    logServerError('supabase.publication.load_failed', { publicationId }, publicationError || new Error('No publication row found'));
    throw new Error('Scheduled publication could not be loaded.');
  }

  const [{ data: clip, error: clipError }, { data: connection, error: connectionError }] = await Promise.all([
    db.from('clips').select('id,owner_id,object_path,size_bytes,sha256,status').eq('id', publication.clip_id).eq('owner_id', publication.owner_id).maybeSingle(),
    db.from('youtube_connections').select('id,owner_id,channel_id,refresh_token_encrypted,scopes,status').eq('id', publication.youtube_connection_id).eq('owner_id', publication.owner_id).maybeSingle(),
  ]);
  if (clipError || !clip || clip.status !== 'staged' || !clip.object_path || !clip.size_bytes) {
    if (clipError) logServerError('supabase.clip.load_failed', publicationContext(publication), clipError);
    else logServerError('supabase.clip.unavailable', publicationContext(publication), new Error('Clip row missing, not staged, or missing storage metadata'));
    throw new Error('The staged clip is missing or unavailable.');
  }
  if (!clip.object_path.startsWith(`${publication.owner_id}/`)) throw new Error('The clip storage path is invalid.');
  if (connectionError || !connection || connection.status !== 'connected' || !connection.refresh_token_encrypted) {
    if (connectionError) logServerError('supabase.youtube_connection.load_failed', publicationContext(publication), connectionError);
    else logServerError('supabase.youtube_connection.unavailable', publicationContext(publication), new Error('Connection row missing, disconnected, or missing encrypted refresh token'));
    throw new Error('Reconnect the YouTube channel assigned to this schedule.');
  }
  if (!connection.scopes?.includes('https://www.googleapis.com/auth/youtube.force-ssl')) {
    throw new Error('Reconnect the YouTube channel and approve video scheduling access.');
  }
  return { publication, clip, connection };
}

async function startUpload(publicationId) {
  const { publication, clip, connection } = await getPublicationContext(publicationId);
  const context = publicationContext(publication);
  logServerEvent('youtube.upload.start', { ...context, clipBytes: Number(clip.size_bytes) });
  if (publication.youtube_video_id) return { alreadyScheduled: true };
  if (publication.youtube_upload_session_encrypted) {
    logServerEvent('youtube.upload.session.resumed', context);
    return { resumed: true };
  }
  if (Number(clip.size_bytes) <= 0) throw new Error('The clip file is empty.');
  const body = scheduledVideoMetadata(publication);
  const accessToken = await accessTokenFor(connection, context);
  const response = await fetchForStage('youtube.upload.session.request_failed', context, 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': 'video/mp4',
      'X-Upload-Content-Length': String(clip.size_bytes),
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    await logExternalFailure('youtube.upload.session.create_failed', response, context);
    throw new Error(`YouTube could not start the upload (HTTP ${response.status}).`);
  }
  const location = response.headers.get('location');
  if (!location) throw new Error('YouTube did not return a resumable upload session.');
  const sessionUrl = assertYoutubeUploadUrl(location);
  logServerEvent('youtube.upload.session.created', { ...context, totalBytes: Number(clip.size_bytes) });
  const { error } = await adminClient().from('publications').update({
    youtube_upload_session_encrypted: encryptSecret(sessionUrl, `${publication.owner_id}:${publication.id}`),
    upload_size_bytes: clip.size_bytes,
    upload_offset: 0,
    updated_at: new Date().toISOString(),
  }).eq('id', publication.id).eq('status', 'uploading');
  if (error) {
    logServerError('supabase.youtube_upload_session.save_failed', context, error);
    throw new Error('Could not persist the resumable YouTube session.');
  }
  logServerEvent('publication.upload_session.persisted', context);
  return { sessionStarted: true };
}

async function youtubeUploadStatus(sessionUrl, accessToken, totalBytes, context = {}) {
  const response = await fetchForStage('youtube.upload.status_check.request_failed', context, sessionUrl, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Length': '0',
      'Content-Range': `bytes */${totalBytes}`,
    },
  });
  if (response.status === 308) return { complete: false, offset: parseNextOffset(response, totalBytes) };
  if (response.status === 200 || response.status === 201) {
    const body = await response.json().catch(() => ({}));
    if (!body.id) throw new Error('YouTube completed the upload without returning a video ID.');
    return { complete: true, videoId: body.id };
  }
  await logExternalFailure('youtube.upload.status_check_failed', response, { ...context, totalBytes });
  throw new Error(`YouTube upload-session check failed (HTTP ${response.status}).`);
}

async function createSignedDownloadUrl(clip, context = {}) {
  const { data, error } = await adminClient().storage.from('clips').createSignedUrl(clip.object_path, 300);
  if (error || !data?.signedUrl) {
    logServerError('supabase.storage.signed_url.create_failed', {
      ...context, clipId: clip.id,
    }, error || new Error('Supabase Storage returned no signed URL'));
    throw new Error('Could not access the staged clip in Supabase Storage.');
  }
  return data.signedUrl;
}

async function saveUploadComplete(publication, totalBytes, videoId) {
  const { error } = await adminClient().from('publications').update({
    status: 'scheduled',
    youtube_video_id: videoId,
    youtube_scheduled_at: publication.scheduled_at,
    youtube_upload_session_encrypted: null,
    upload_offset: totalBytes,
    upload_size_bytes: totalBytes,
    last_error: null,
    updated_at: new Date().toISOString(),
  }).eq('id', publication.id).eq('status', 'uploading');
  if (error) {
    logServerError('supabase.publication.scheduled_status.save_failed', publicationContext(publication), error, { youtubeVideoId: videoId });
    throw new Error('YouTube accepted the video, but Snipcast could not save its publication status.');
  }
  logServerEvent('publication.status.scheduled', { ...publicationContext(publication), youtubeVideoId: videoId });
}

async function scheduleUploadedVideo(publication, connection, videoId) {
  const context = publicationContext(publication);
  const accessToken = await accessTokenFor(connection, context);
  const response = await fetchForStage('youtube.video.schedule.request_failed', context, 'https://www.googleapis.com/youtube/v3/videos?part=status', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: videoId, status: scheduledYoutubeStatus(publication) }),
  });
  if (!response.ok) {
    await logExternalFailure('youtube.video.schedule_failed', response, { ...context, youtubeVideoId: videoId });
    throw new Error(`YouTube could not schedule the uploaded clip (HTTP ${response.status}). Edit the schedule and retry.`);
  }
  logServerEvent('youtube.video.schedule.confirmed', { ...context, youtubeVideoId: videoId, scheduledAt: publication.scheduled_at });
}

export async function cancelScheduledYoutubeVideo(publicationId, ownerId) {
  const { publication, connection } = await getPublicationContext(publicationId);
  if (publication.owner_id !== ownerId) throw new Error('Scheduled publication was not found.');
  if (publication.status !== 'scheduled' || !publication.youtube_video_id) {
    throw new Error('This YouTube release is no longer scheduled. Refresh the queue and try again.');
  }
  const context = publicationContext(publication);
  const accessToken = await accessTokenFor(connection, context);
  const response = await fetchForStage('youtube.video.cancel.request_failed', publicationContext(publication), 'https://www.googleapis.com/youtube/v3/videos?part=status', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: publication.youtube_video_id, status: { privacyStatus: 'private' } }),
  });
  if (!response.ok) {
    await logExternalFailure('youtube.video.cancel_failed', response, { ...publicationContext(publication), youtubeVideoId: publication.youtube_video_id });
    throw new Error(`YouTube could not cancel the scheduled release (HTTP ${response.status}). Reconnect the channel if needed.`);
  }
  const result = await response.json().catch(() => ({}));
  if (result.status?.privacyStatus !== 'private' || result.status?.publishAt) {
    throw new Error('YouTube did not confirm that the release time was removed. Check YouTube Studio before retrying.');
  }
}

async function checkYoutubePublished(publicationId) {
  const { publication, connection } = await getPublicationContext(publicationId);
  if (publication.status !== 'scheduled') return { published: false, cancelled: true };
  if (!publication.youtube_video_id) return { published: false };
  const accessToken = await accessTokenFor(connection, publicationContext(publication));
  const url = new URL('https://www.googleapis.com/youtube/v3/videos');
  url.searchParams.set('part', 'status');
  url.searchParams.set('id', publication.youtube_video_id);
  const response = await fetchForStage('youtube.publication.status_check.request_failed', publicationContext(publication), url, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!response.ok) {
    await logExternalFailure('youtube.publication.status_check_failed', response, { ...publicationContext(publication), youtubeVideoId: publication.youtube_video_id });
    throw new Error(`Could not confirm YouTube publication status (HTTP ${response.status}).`);
  }
  const data = await response.json().catch(() => ({}));
  const published = data.items?.[0]?.status?.privacyStatus === 'public';
  if (published) {
    const { error } = await adminClient().from('publications').update({
      status: 'published', published_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    }).eq('id', publicationId).eq('status', 'scheduled');
    if (error) {
      logServerError('supabase.publication.published_status.save_failed', publicationContext(publication), error, { youtubeVideoId: publication.youtube_video_id });
      throw new Error('YouTube published the video, but Snipcast could not save its final status.');
    }
    logServerEvent('publication.status.published', { ...publicationContext(publication), youtubeVideoId: publication.youtube_video_id });
  }
  return { published };
}

async function monitorRelease(step, publicationId, scheduledAt) {
  await step.sleepUntil('wait-for-scheduled-release', new Date(scheduledAt));
  for (let attempt = 0; attempt < MAX_PUBLICATION_CHECKS; attempt += 1) {
    const result = await step.run(`check-youtube-release-${attempt + 1}`, () => checkYoutubePublished(publicationId));
    if (result.published) return { published: true };
    if (result.cancelled) return { published: false, cancelled: true };
    if (attempt < MAX_PUBLICATION_CHECKS - 1) await step.sleep(`wait-before-release-check-${attempt + 1}`, '5m');
  }
  return { published: false, reason: 'YouTube is still processing the scheduled release.' };
}

async function uploadOneChunk(publicationId, expectedOffset) {
  const { publication, clip, connection } = await getPublicationContext(publicationId);
  const context = publicationContext(publication);
  if (publication.youtube_video_id) return { complete: true, videoId: publication.youtube_video_id, nextOffset: clip.size_bytes };
  if (!publication.youtube_upload_session_encrypted) throw new Error('The YouTube upload session is missing. Retry this schedule.');
  const totalBytes = Number(clip.size_bytes);
  if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0) throw new Error('The staged clip has an invalid size.');
  const accessToken = await accessTokenFor(connection, context);
  const sessionUrl = assertYoutubeUploadUrl(decryptSecret(
    publication.youtube_upload_session_encrypted,
    `${publication.owner_id}:${publication.id}`,
  ));
  const status = await youtubeUploadStatus(sessionUrl, accessToken, totalBytes, context);
  if (status.complete) {
    await scheduleUploadedVideo(publication, connection, status.videoId);
    await saveUploadComplete(publication, totalBytes, status.videoId);
    return { complete: true, videoId: status.videoId, nextOffset: totalBytes };
  }

  const offset = status.offset;
  if (offset !== expectedOffset && offset !== Number(publication.upload_offset)) {
    throw new Error('The YouTube upload offset could not be reconciled. The schedule needs attention.');
  }
  const endExclusive = Math.min(offset + YOUTUBE_UPLOAD_CHUNK_BYTES, totalBytes);
  logServerEvent('youtube.upload.chunk.started', { ...context, offset, chunkBytes: endExclusive - offset, totalBytes });
  logServerEvent('supabase.clip.download.started', { ...context, offset, endExclusive, totalBytes });
  const signedUrl = await createSignedDownloadUrl(clip, context);
  const fileResponse = await fetchForStage('supabase.clip.download.request_failed', { ...context, offset, endExclusive, totalBytes }, signedUrl, { headers: { Range: `bytes=${offset}-${endExclusive - 1}` } });
  if (fileResponse.status !== 206) {
    await logExternalFailure('supabase.clip.download.failed', fileResponse, { ...context, offset, endExclusive, totalBytes });
    throw new Error(`Supabase Storage did not return the requested clip range (HTTP ${fileResponse.status}).`);
  }
  const bytes = Buffer.from(await fileResponse.arrayBuffer());
  if (bytes.length !== endExclusive - offset) {
    logServerError('supabase.clip.download.incomplete', context, new Error('Downloaded range length did not match the requested range'), {
      offset, expectedBytes: endExclusive - offset, actualBytes: bytes.length, totalBytes,
    });
    throw new Error('The clip download returned an incomplete range.');
  }
  logServerEvent('supabase.clip.download.completed', { ...context, offset, downloadedBytes: bytes.length, totalBytes });

  const uploadResponse = await fetchForStage('youtube.upload.chunk.request_failed', { ...context, offset, chunkBytes: bytes.length, totalBytes }, sessionUrl, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'video/mp4',
      'Content-Length': String(bytes.length),
      'Content-Range': `bytes ${offset}-${endExclusive - 1}/${totalBytes}`,
    },
    body: bytes,
  });
  if (uploadResponse.status === 308) {
    const nextOffset = parseNextOffset(uploadResponse, totalBytes);
    if (nextOffset <= offset) throw new Error('YouTube did not acknowledge progress for the current upload chunk.');
    const { error } = await adminClient().from('publications').update({ upload_offset: nextOffset, updated_at: new Date().toISOString() })
      .eq('id', publication.id).eq('status', 'uploading');
    if (error) {
      logServerError('supabase.publication.upload_progress.save_failed', context, error, { offset, nextOffset, totalBytes });
      throw new Error('Could not save YouTube upload progress.');
    }
    logServerEvent('youtube.upload.chunk.completed', { ...context, offset, nextOffset, totalBytes });
    return { complete: false, nextOffset };
  }
  if (uploadResponse.status !== 200 && uploadResponse.status !== 201) {
    await logExternalFailure('youtube.upload.chunk.rejected', uploadResponse, { ...context, offset, chunkBytes: bytes.length, totalBytes });
    throw new Error(`YouTube rejected the upload chunk (HTTP ${uploadResponse.status}).`);
  }
  const body = await uploadResponse.json().catch(() => ({}));
  if (!body.id) throw new Error('YouTube completed the upload without returning a video ID.');
  await scheduleUploadedVideo(publication, connection, body.id);
  await saveUploadComplete(publication, totalBytes, body.id);
  logServerEvent('youtube.upload.completed', { ...context, youtubeVideoId: body.id, totalBytes });
  logServerEvent('youtube.upload.chunk.completed', { ...context, offset, nextOffset: totalBytes, totalBytes });
  return { complete: true, videoId: body.id, nextOffset: totalBytes };
}

async function claimPublication(publicationId, scheduleRevision) {
  const { data, error } = await adminClient().rpc('claim_publication_for_upload', {
    p_publication_id: publicationId,
    p_schedule_revision: scheduleRevision,
  });
  if (error) {
    logServerError('supabase.publication.claim_failed', { publicationId, scheduleRevision }, error);
    throw new Error('Could not claim this scheduled publication. Apply the publisher migration first.');
  }
  // Never return the database row to Inngest: it contains encrypted upload-session credentials.
  const claimed = Array.isArray(data) ? data.length > 0 : Boolean(data);
  logServerEvent('publication.claimed', { publicationId, scheduleRevision, claimed });
  return { claimed };
}

async function markFailed(publicationId, scheduleRevision, message) {
  if (!publicationId || !Number.isInteger(scheduleRevision)) return;
  const db = adminClient();
  const { error: uploadingError } = await db.from('publications').update({
    status: 'failed',
    last_error: message || 'YouTube upload failed. Retry the schedule or reconnect the channel.',
    updated_at: new Date().toISOString(),
  }).eq('id', publicationId).eq('schedule_revision', scheduleRevision).in('status', ['queued', 'uploading']);
  if (uploadingError) logServerError('supabase.publication.failure_status.save_failed', { publicationId, scheduleRevision }, uploadingError);
  const { error: scheduledError } = await db.from('publications').update({
    last_error: message || 'YouTube has not confirmed the scheduled release. Check the channel and try reconnecting.',
    updated_at: new Date().toISOString(),
  }).eq('id', publicationId).eq('schedule_revision', scheduleRevision).eq('status', 'scheduled');
  if (scheduledError) logServerError('supabase.publication.failure_details.save_failed', { publicationId, scheduleRevision }, scheduledError);
}

export const publishYoutubePublication = inngest.createFunction(
  {
    id: 'publish-youtube-publication',
    triggers: { event: 'snipcast/publication.queued' },
    retries: 3,
    concurrency: { limit: 2 },
    onFailure: async ({ error, event, step }) => {
      const original = event?.data?.event?.data || {};
      logServerError('inngest.publication.worker.failed', {
        publicationId: original.publicationId,
        scheduleRevision: original.scheduleRevision,
        functionId: 'publish-youtube-publication',
      }, error);
      await step.run('record-youtube-publication-failure', () => markFailed(
        original.publicationId,
        original.scheduleRevision,
        error?.message || 'YouTube upload failed after retries. Retry the schedule or reconnect the channel.',
      ));
    },
  },
  async ({ event, step }) => {
    const { publicationId, scheduleRevision } = event.data || {};
    logServerEvent('publication.worker.started', { publicationId, scheduleRevision, functionId: 'publish-youtube-publication' });
    if (typeof publicationId !== 'string' || !Number.isInteger(scheduleRevision)) {
      throw new Error('The publication event is missing its ID or schedule revision.');
    }
    const claimed = await step.run('claim-publication', () => claimPublication(publicationId, scheduleRevision));
    if (!claimed.claimed) {
      const context = await getPublicationContext(publicationId);
      if (context.publication.status === 'scheduled' && context.publication.youtube_video_id) {
        return monitorRelease(step, publicationId, context.publication.scheduled_at);
      }
      return { skipped: true, reason: 'cancelled-or-stale-schedule' };
    }

    await step.run('start-or-resume-youtube-upload', () => startUpload(publicationId));
    let { publication, clip } = await getPublicationContext(publicationId);
    logServerEvent('publication.context.loaded', { ...publicationContext(publication), clipBytes: Number(clip.size_bytes) });
    if (publication.youtube_video_id) return monitorRelease(step, publicationId, publication.scheduled_at);

    let offset = Number(publication.upload_offset) || 0;
    const totalBytes = Number(clip.size_bytes);
    let chunks = 0;
    while (offset < totalBytes) {
      if (++chunks > 1024) throw new Error('Upload exceeded the safe chunk limit. Contact support before retrying.');
      const result = await step.run(`upload-chunk-${offset}`, () => uploadOneChunk(publicationId, offset));
      if (result.complete) {
        const context = await getPublicationContext(publicationId);
        return monitorRelease(step, publicationId, context.publication.scheduled_at);
      }
      if (!Number.isInteger(result.nextOffset) || result.nextOffset <= offset) {
        throw new Error('YouTube upload made no progress. The schedule needs attention.');
      }
      offset = result.nextOffset;
      ({ publication, clip } = await getPublicationContext(publicationId));
      if (publication.youtube_video_id) return monitorRelease(step, publicationId, publication.scheduled_at);
    }
    throw new Error('YouTube upload ended without a video ID.');

  },
);
