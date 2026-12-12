export const MIN_SCHEDULE_LEAD_MS = 15 * 60 * 1000;
export const MAX_SCHEDULE_AHEAD_MS = 12 * 60 * 60 * 1000;

export function validatePublicationInput(input, now = new Date()) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Schedule details are required.');
  const clipId = typeof input.clip_id === 'string' ? input.clip_id.trim() : '';
  const connectionId = typeof input.youtube_connection_id === 'string' ? input.youtube_connection_id.trim() : '';
  if (!clipId) throw new Error('Choose a staged clip.');
  if (!connectionId) throw new Error('Connect and choose a YouTube channel first.');
  const scheduledAt = new Date(input.scheduled_at);
  if (!Number.isFinite(scheduledAt.valueOf())) throw new Error('Choose a valid publishing date and time.');
  if (scheduledAt.valueOf() < now.valueOf() + MIN_SCHEDULE_LEAD_MS) throw new Error('Choose a publishing time at least 15 minutes from now.');
  if (scheduledAt.valueOf() > now.valueOf() + MAX_SCHEDULE_AHEAD_MS) throw new Error('Schedules can be set up to 12 hours ahead.');
  const timezone = typeof input.timezone === 'string' ? input.timezone.trim() : '';
  if (!timezone || timezone.length > 100) throw new Error('A valid timezone is required.');
  try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }); }
  catch { throw new Error('Choose a valid timezone.'); }
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title || title.length > 100 || /[<>]/.test(title)) throw new Error('YouTube titles must be 1–100 characters and cannot include < or >.');
  const description = typeof input.description === 'string' ? input.description.trim() : '';
  if (description.length > 5000) throw new Error('YouTube descriptions cannot exceed 5,000 characters.');
  if (input.tags !== undefined && !Array.isArray(input.tags)) throw new Error('Tags must be a list of text values.');
  const tags = Array.isArray(input.tags) ? input.tags : [];
  if (tags.length > 30 || tags.some((tag) => typeof tag !== 'string' || tag.length > 100)) throw new Error('Use up to 30 YouTube tags, with no tag longer than 100 characters.');
  const normalizedTags = [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))];
  if (normalizedTags.reduce((total, tag) => total + tag.length, 0) > 500) throw new Error('YouTube tags cannot exceed 500 characters combined.');
  return {
    clip_id: clipId,
    youtube_connection_id: connectionId,
    scheduled_at: scheduledAt.toISOString(),
    timezone,
    title,
    description,
    tags: normalizedTags,
    visibility: 'public',
    made_for_kids: input.made_for_kids === true,
  };
}
