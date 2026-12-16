const assert = require('node:assert/strict');
const test = require('node:test');
const loadTs = require('./helpers/load-ts.cjs');

const { supabaseStep, timedFetch } = loadTs('backend/infrastructure/supabase/timed-fetch.ts');

test('slow-request log names only the step, never emails, ids or file names', () => {
  assert.equal(supabaseStep('https://x.supabase.co/rest/v1/users?select=id&email=eq.anna%40mail.kz'), 'rest users');
  assert.equal(supabaseStep('https://x.supabase.co/rest/v1/rpc/app_ranking'), 'rpc app_ranking');
  assert.equal(supabaseStep('https://x.supabase.co/auth/v1/signup'), 'auth signup');
  assert.equal(supabaseStep('https://x.supabase.co/storage/v1/object/sign/avatars/user-1/photo.jpg'), 'storage object sign avatars');
  assert.equal(supabaseStep('https://x.supabase.co/storage/v1/object/announcements/team/secret.png'), 'storage object announcements');
});

test('only requests slower than the threshold are logged', async () => {
  const logged = [], original = { fetch: global.fetch, warn: console.warn, now: performance.now };
  let clock = 0;
  global.fetch = async () => ({ status: 200 });
  console.warn = (...args) => logged.push(args);
  performance.now = () => clock;
  try {
    const run = timedFetch();
    clock = 0; const fast = run('https://x.supabase.co/rest/v1/tasks'); clock = 120; await fast;
    assert.equal(logged.length, 0);
    const slow = run('https://x.supabase.co/auth/v1/signup', { method: 'POST' }); clock = 2120; await slow;
    assert.deepEqual(logged[0][1], { step: 'auth signup', method: 'POST', status: 200, ms: 2000 });
  } finally { global.fetch = original.fetch; console.warn = original.warn; performance.now = original.now; }
});

// 312 hung connections in two weeks of December: each waited 10 s and failed. Now 3 s, then one more try.
const failure = (code) => Object.assign(new TypeError('fetch failed'), { cause: { code } });

test('a hung or broken connection is tried once more, but a write that may have arrived is not repeated', () => {
  const { retryable, CONNECT_TIMEOUT_MS } = loadTs('backend/infrastructure/supabase/timed-fetch.ts');
  assert.ok(CONNECT_TIMEOUT_MS <= 3_000);
  assert.equal(retryable(failure('UND_ERR_CONNECT_TIMEOUT'), 'POST', '{"a":1}'), true, 'nothing was sent yet');
  assert.equal(retryable(failure('ECONNRESET'), 'GET', undefined), true);
  assert.equal(retryable(failure('ECONNRESET'), 'post', '{"a":1}'), false, 'the write may already be saved');
  assert.equal(retryable(failure('UND_ERR_HEADERS_TIMEOUT'), 'GET', undefined), false, 'the database is busy: asking again only adds load');
  assert.equal(retryable(failure('UND_ERR_CONNECT_TIMEOUT'), 'PUT', new ReadableStream()), false, 'a stream cannot be sent twice');
  assert.equal(retryable(new Error('boom'), 'GET', undefined), false);
});

test('the retry happens once and its answer is returned', async () => {
  const original = { fetch: global.fetch, warn: console.warn };
  const logged = [];
  let calls = 0;
  console.warn = (...args) => logged.push(args);
  try {
    global.fetch = async () => { calls++; if (calls === 1) throw failure('UND_ERR_CONNECT_TIMEOUT'); return { status: 200 }; };
    assert.equal((await timedFetch(20_000)('https://x.supabase.co/rest/v1/users')).status, 200);
    assert.equal(calls, 2);
    assert.equal(logged[0][0], 'Supabase request retried');
    calls = 0;
    global.fetch = async () => { calls++; throw failure('UND_ERR_CONNECT_TIMEOUT'); };
    await assert.rejects(timedFetch(20_000)('https://x.supabase.co/rest/v1/users'));
    assert.equal(calls, 2, 'not more than one retry');
  } finally { global.fetch = original.fetch; console.warn = original.warn; }
});
