import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNextOffset, scheduledVideoMetadata, scheduledYoutubeStatus } from '../server/publication-worker.mjs';

test('upload metadata stays private and release time is applied only after upload completes', () => {
  const now = new Date('2026-12-12T10:00:00.000Z');
  const metadata = scheduledVideoMetadata({
    scheduled_at: '2026-12-12T11:00:00.000Z',
    title: 'My short clip',
    description: 'Description',
    tags: ['#Shorts'],
    visibility: 'public',
    made_for_kids: false,
  }, now);
  assert.equal(metadata.status.privacyStatus, 'private');
  assert.equal('publishAt' in metadata.status, false);
  assert.equal(metadata.snippet.title, 'My short clip');
  const status = scheduledYoutubeStatus({ scheduled_at: '2026-12-12T11:00:00.000Z', made_for_kids: false }, now);
  assert.equal(status.privacyStatus, 'private');
  assert.equal(status.publishAt, '2026-12-12T11:00:00.000Z');
});

test('scheduled upload metadata rejects a time outside its 12-hour window', () => {
  assert.throws(() => scheduledVideoMetadata({
    scheduled_at: '2026-12-13T00:00:00.000Z', title: 'Clip', visibility: 'public',
  }, new Date('2026-12-12T10:00:00.000Z')), /12-hour publishing window/);
});

test('resumable upload offsets come from YouTube acknowledged byte ranges', () => {
  const response = new Response(null, { status: 308, headers: { range: 'bytes=0-8388607' } });
  assert.equal(parseNextOffset(response, 20_000_000), 8_388_608);
  assert.equal(parseNextOffset(new Response(null, { status: 308 }), 20_000_000), 0);
  assert.throws(() => parseNextOffset(new Response(null, { status: 308, headers: { range: 'bytes=0-19999999' } }), 20_000_000), /invalid resumable upload offset/);
});
