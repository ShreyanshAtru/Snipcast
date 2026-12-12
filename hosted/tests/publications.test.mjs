import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_SCHEDULE_AHEAD_MS,
  MIN_SCHEDULE_LEAD_MS,
  validatePublicationInput,
} from '../server/publications.mjs';

const now = new Date('2026-12-12T10:00:00.000Z');
const input = (overrides = {}) => ({
  clip_id: 'clip-1',
  youtube_connection_id: 'channel-1',
  scheduled_at: new Date(now.valueOf() + 60 * 60 * 1000).toISOString(),
  timezone: 'Asia/Calcutta',
  title: 'A clip worth sharing',
  description: 'Description',
  tags: [' #Shorts ', '#Shorts', 'travel'],
  made_for_kids: false,
  ...overrides,
});

test('normalizes an owned publication payload and fixes visibility to public release', () => {
  const result = validatePublicationInput(input({ visibility: 'private' }), now);
  assert.equal(result.visibility, 'public');
  assert.deepEqual(result.tags, ['#Shorts', 'travel']);
  assert.equal(result.scheduled_at, input().scheduled_at);
});

test('accepts schedules at the 15-minute and 12-hour boundaries', () => {
  assert.doesNotThrow(() => validatePublicationInput(input({ scheduled_at: new Date(now.valueOf() + MIN_SCHEDULE_LEAD_MS).toISOString() }), now));
  assert.doesNotThrow(() => validatePublicationInput(input({ scheduled_at: new Date(now.valueOf() + MAX_SCHEDULE_AHEAD_MS).toISOString() }), now));
});

test('rejects schedules that are too soon, too far ahead, or invalid', () => {
  assert.throws(() => validatePublicationInput(input({ scheduled_at: new Date(now.valueOf() + MIN_SCHEDULE_LEAD_MS - 1).toISOString() }), now), /at least 15 minutes/);
  assert.throws(() => validatePublicationInput(input({ scheduled_at: new Date(now.valueOf() + MAX_SCHEDULE_AHEAD_MS + 1).toISOString() }), now), /up to 12 hours/);
  assert.throws(() => validatePublicationInput(input({ scheduled_at: 'bad-date' }), now), /valid publishing date/);
});

test('rejects missing destination, invalid title, and malformed tags', () => {
  assert.throws(() => validatePublicationInput(input({ youtube_connection_id: '' }), now), /choose a YouTube channel/);
  assert.throws(() => validatePublicationInput(input({ title: 'bad < title' }), now), /YouTube titles/);
  assert.throws(() => validatePublicationInput(input({ tags: 'not-an-array' }), now), /Tags must be a list/);
  assert.throws(() => validatePublicationInput(input({ timezone: 'not/a-timezone' }), now), /valid timezone/);
});
