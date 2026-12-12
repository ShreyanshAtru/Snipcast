import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const required = [
  'SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_TEST_USER_A_EMAIL', 'SUPABASE_TEST_USER_A_PASSWORD',
  'SUPABASE_TEST_USER_B_EMAIL', 'SUPABASE_TEST_USER_B_PASSWORD',
];
const missing = required.filter((name) => !process.env[name]);
if (missing.length) throw new Error(`Set these environment variables before running: ${missing.join(', ')}`);

const makeClient = () => createClient(process.env.SUPABASE_URL, process.env.SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const userA = makeClient();
const userB = makeClient();
const service = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const suffix = randomUUID();
const localBatchId = `schedule-test-${suffix}`;
const localClipId = `schedule-test-${suffix}`;
const bytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50]);
let userAId;
let batchId;
let clipId;
let objectPath;
let publicationId;

async function signIn(client, emailName, passwordName) {
  const { data, error } = await client.auth.signInWithPassword({
    email: process.env[emailName], password: process.env[passwordName],
  });
  if (error) throw error;
  return data.user.id;
}

try {
  userAId = await signIn(userA, 'SUPABASE_TEST_USER_A_EMAIL', 'SUPABASE_TEST_USER_A_PASSWORD');
  const userBId = await signIn(userB, 'SUPABASE_TEST_USER_B_EMAIL', 'SUPABASE_TEST_USER_B_PASSWORD');
  assert.notEqual(userAId, userBId, 'test accounts must be separate users');

  const { data: batch, error: batchError } = await userA.from('batches')
    .insert({ owner_id: userAId, local_batch_id: localBatchId, title: 'Schedule isolation test' })
    .select('id').single();
  if (batchError) throw batchError;
  batchId = batch.id;
  objectPath = `${userAId}/${batchId}/${localClipId}.mp4`;
  const { error: uploadError } = await userA.storage.from('clips').upload(objectPath, bytes, { contentType: 'video/mp4' });
  if (uploadError) throw uploadError;

  const { data: clip, error: clipError } = await userA.from('clips').insert({
    owner_id: userAId, batch_id: batchId, local_clip_id: localClipId,
    part: 1, object_path: objectPath, duration_seconds: 1,
  }).select('id').single();
  if (clipError) throw clipError;
  clipId = clip.id;
  const { error: finalizeError } = await userA.rpc('finalize_clip_upload', {
    p_clip_id: clipId,
    p_sha256: createHash('sha256').update(bytes).digest('hex'),
  });
  if (finalizeError) throw finalizeError;

  const scheduledAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const { data: publication, error: scheduleError } = await service.from('publications').insert({
    owner_id: userAId, clip_id: clipId, scheduled_at: scheduledAt,
    timezone: 'Asia/Kolkata', title: 'Isolation test clip', description: '',
    tags: ['Shorts'], visibility: 'private', made_for_kids: false,
  }).select('id,status,scheduled_at,timezone').single();
  if (scheduleError) throw scheduleError;
  assert.equal(publication.status, 'queued');
  assert.equal(publication.timezone, 'Asia/Kolkata');
  publicationId = publication.id;

  const { data: userAJob, error: ownReadError } = await userA.from('publications')
    .select('id').eq('id', publication.id);
  if (ownReadError) throw ownReadError;
  assert.equal(userAJob.length, 1, 'User A should read their schedule');

  const { data: userBJob, error: foreignReadError } = await userB.from('publications')
    .select('id').eq('id', publication.id);
  if (foreignReadError) throw foreignReadError;
  assert.equal(userBJob.length, 0, 'User B must not read User A schedule');

  const { error: clientInsertError } = await userA.from('publications').insert({
    owner_id: userAId, clip_id: clipId, scheduled_at: scheduledAt,
    timezone: 'UTC', title: 'Browser writes should be rejected',
  });
  assert.ok(clientInsertError, 'Authenticated clients must create schedules through the hosted API');

  const editedTime = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  const { data: edited, error: editError } = await service.from('publications')
    .update({ title: 'Edited schedule', scheduled_at: editedTime }).eq('id', publication.id)
    .select('title,status').single();
  if (editError) throw editError;
  assert.equal(edited.title, 'Edited schedule');
  assert.equal(edited.status, 'queued');

  const { data: cancelled, error: cancelError } = await service.from('publications')
    .update({ status: 'cancelled' }).eq('id', publication.id).select('status').single();
  if (cancelError) throw cancelError;
  assert.equal(cancelled.status, 'cancelled');

  const { data: requeued, error: requeueError } = await userA.from('publications')
    .update({ status: 'queued' }).eq('id', publication.id).select('id');
  assert.ok(requeueError, 'authenticated users must not update publication status directly');
  assert.equal(requeued?.length || 0, 0, 'a cancelled schedule must not be re-queued by the user');
  const { data: remainsCancelled, error: statusError } = await userA.from('publications')
    .select('status').eq('id', publication.id).single();
  if (statusError) throw statusError;
  assert.equal(remainsCancelled.status, 'cancelled');

  const { error: directClipDeleteError } = await userA.from('clips').delete().eq('id', clipId);
  assert.ok(directClipDeleteError, 'clients must not delete clip metadata outside parent-batch cleanup');

  console.log('PASS: publication rows are user-isolated, clients cannot write schedules directly, and clip rows reject direct deletion.');
} finally {
  if (publicationId) await service.from('publications').delete().eq('id', publicationId);
  if (objectPath) await userA.storage.from('clips').remove([objectPath]);
  if (batchId) await userA.from('batches').delete().eq('id', batchId);
  await userA.auth.signOut();
  await userB.auth.signOut();
}
