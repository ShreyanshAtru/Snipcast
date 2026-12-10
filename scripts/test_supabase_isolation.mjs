import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const required = [
  'SUPABASE_URL',
  'SUPABASE_PUBLISHABLE_KEY',
  'SUPABASE_TEST_USER_A_EMAIL',
  'SUPABASE_TEST_USER_A_PASSWORD',
  'SUPABASE_TEST_USER_B_EMAIL',
  'SUPABASE_TEST_USER_B_PASSWORD',
];
const missing = required.filter((key) => !process.env[key]);
if (missing.length) {
  throw new Error(`Set these environment variables before running: ${missing.join(', ')}`);
}

const options = { auth: { persistSession: false, autoRefreshToken: false } };
const client = () => createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_PUBLISHABLE_KEY,
  options,
);

const userA = client();
const userB = client();

async function signIn(instance, emailKey, passwordKey) {
  const { data, error } = await instance.auth.signInWithPassword({
    email: process.env[emailKey],
    password: process.env[passwordKey],
  });
  if (error) throw new Error(`Sign in failed for ${emailKey}: ${error.message}`);
  assert.ok(data.user?.id, `${emailKey} should have a Supabase user ID`);
  return data.user.id;
}

const batchId = randomUUID();
const localBatchId = `rls-test-${batchId}`;
const localClipId = `rls-test-${batchId}`;
let userAId;
let objectPath;
let batchCreated = false;

try {
  userAId = await signIn(userA, 'SUPABASE_TEST_USER_A_EMAIL', 'SUPABASE_TEST_USER_A_PASSWORD');
  const userBId = await signIn(userB, 'SUPABASE_TEST_USER_B_EMAIL', 'SUPABASE_TEST_USER_B_PASSWORD');
  assert.notEqual(userAId, userBId, 'test accounts must be different users');

  const { data: batch, error: batchError } = await userA
    .from('batches')
    .insert({ owner_id: userAId, local_batch_id: localBatchId, title: 'Isolation test' })
    .select('id, owner_id')
    .single();
  if (batchError) throw batchError;
  batchCreated = true;
  assert.equal(batch.owner_id, userAId);

  objectPath = `${userAId}/${batch.id}/${localClipId}.mp4`;
  const bytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50]);
  const { error: uploadError } = await userA.storage
    .from('clips')
    .upload(objectPath, bytes, { contentType: 'video/mp4', upsert: false });
  if (uploadError) throw uploadError;

  const { data: clip, error: clipError } = await userA
    .from('clips')
    .insert({
      owner_id: userAId,
      batch_id: batch.id,
      local_clip_id: localClipId,
      part: 1,
      object_path: objectPath,
      duration_seconds: 1,
    })
    .select('id, owner_id')
    .single();
  if (clipError) throw clipError;
  assert.equal(clip.owner_id, userAId);

  const { error: directStatusError } = await userA
    .from('clips').update({ status: 'staged' }).eq('id', clip.id);
  assert.ok(directStatusError, 'clients must not mark clips staged directly');

  const digest = createHash('sha256').update(bytes).digest('hex');
  const { error: finalizeError } = await userA.rpc('finalize_clip_upload', {
    p_clip_id: clip.id,
    p_sha256: digest,
  });
  if (finalizeError) throw finalizeError;
  const { data: stagedClip, error: stagedClipError } = await userA
    .from('clips').select('status, size_bytes, sha256').eq('id', clip.id).single();
  if (stagedClipError) throw stagedClipError;
  assert.equal(stagedClip.status, 'staged', 'only verified uploads should be staged');
  assert.equal(stagedClip.size_bytes, bytes.length);
  assert.equal(stagedClip.sha256, digest);

  const { data: ownRows, error: ownRowsError } = await userA
    .from('batches').select('id').eq('id', batch.id);
  if (ownRowsError) throw ownRowsError;
  assert.equal(ownRows.length, 1, 'User A should read their batch');

  const { data: foreignRows, error: foreignRowsError } = await userB
    .from('batches').select('id').eq('id', batch.id);
  if (foreignRowsError) throw foreignRowsError;
  assert.equal(foreignRows.length, 0, 'User B must not read User A batch metadata');

  const { data: foreignClips, error: foreignClipsError } = await userB
    .from('clips').select('id').eq('batch_id', batch.id);
  if (foreignClipsError) throw foreignClipsError;
  assert.equal(foreignClips.length, 0, 'User B must not read User A clip metadata');

  const { data: foreignFile, error: foreignDownloadError } = await userB.storage
    .from('clips').download(objectPath);
  assert.ok(foreignDownloadError || !foreignFile, 'User B must not download User A clip');

  const { data: listedFiles, error: listError } = await userB.storage
    .from('clips').list(userAId);
  if (listError) throw listError;
  assert.equal(listedFiles.length, 0, 'User B must not list User A clip files');

  const { error: overwriteError } = await userB.storage
    .from('clips')
    .upload(objectPath, new Uint8Array([1, 2, 3]), { contentType: 'video/mp4', upsert: true });
  assert.ok(overwriteError, 'User B must not overwrite User A clip');

  const { data: removedFiles, error: removeFileError } = await userB.storage
    .from('clips').remove([objectPath]);
  assert.ok(removeFileError || !removedFiles?.length, 'User B must not delete User A clip');

  const { data: changedRows, error: updateError } = await userB
    .from('batches').update({ title: 'Tampered' }).eq('id', batch.id).select('id');
  if (updateError) throw updateError;
  assert.equal(changedRows.length, 0, 'User B must not update User A batch metadata');

  const { data: changedClips, error: updateClipError } = await userB
    .from('clips').update({ status: 'failed' }).eq('batch_id', batch.id).select('id');
  assert.ok(updateClipError || changedClips.length === 0, 'User B must not update User A clip metadata');

  const { data: deletedRows, error: deleteError } = await userB
    .from('batches').delete().eq('id', batch.id).select('id');
  if (deleteError) throw deleteError;
  assert.equal(deletedRows.length, 0, 'User B must not delete User A batch metadata');
  const { data: deletedClips, error: deleteClipError } = await userB
    .from('clips').delete().eq('batch_id', batch.id).select('id');
  if (deleteClipError) throw deleteClipError;
  assert.equal(deletedClips.length, 0, 'User B must not delete User A clip metadata');

  console.log('PASS: two Supabase users are isolated from each other’s batch rows and clip files.');
} finally {
  if (userAId && objectPath) await userA.storage.from('clips').remove([objectPath]);
  if (userAId && batchCreated) {
    const { data: batch } = await userA
      .from('batches').select('id').eq('local_batch_id', localBatchId).maybeSingle();
    if (batch?.id) {
      await userA.from('clips').delete().eq('batch_id', batch.id);
      await userA.from('batches').delete().eq('id', batch.id);
    }
  }
  await userA.auth.signOut();
  await userB.auth.signOut();
}
