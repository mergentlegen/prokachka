const test = require('node:test');
const assert = require('node:assert/strict');
const load = require('./helpers/load-ts.cjs');

// Fixes from the December 2026 audit: personal data in team lists, database failures that looked like sign-outs or
// missing videos, endless refetches, dead invite links, a sign-out that silently failed, and the database check.

const query = (result) => { const q = new Proxy({}, { get: (_t, key) => key === 'then' ? (resolve) => resolve(result) : () => q }); return q; };
const people = [
  { id: 'me', name: 'Я', login: 'me@example.com', parent_user_id: null, role: 'member', team_id: 'team' },
  { id: 'child', name: 'Приглашённый', login: 'child@example.com', parent_user_id: 'me', role: 'member', team_id: 'team' },
  { id: 'grandchild', name: 'Ниже', login: 'grand@example.com', parent_user_id: 'child', role: 'member', team_id: 'team' },
];

test('a participant sees only their own email in their branch; mentors still see everyone’s', () => {
  const { hideLogins } = load('backend/services/network.service.ts');
  const member = hideLogins(people, { id: 'me', role: 'member' });
  assert.deepEqual(member.map((row) => row.login), ['me@example.com', undefined, undefined]);
  assert.equal(people[1].login, 'child@example.com', 'the rows themselves are not changed');
  for (const mentor of [{ id: 'x', role: 'admin' }, { id: 'x', role: 'ceo' }, { id: 'x', role: 'member', canReview: true }]) {
    assert.deepEqual(hideLogins(people, mentor).map((row) => row.login), people.map((row) => row.login), mentor.role);
  }
});

test('both lists of people sent to a participant leave out the others’ emails', async () => {
  const stubs = {
    '@/backend/http/current-user': { getCurrentUser: async () => ({ id: 'me', role: 'member', teamId: 'team' }) },
    '@/backend/services/avatar-urls.service': { withAvatarUrls: async (rows) => rows },
  };
  const network = load('backend/services/network.service.ts', {
    ...stubs,
    '@/backend/infrastructure/supabase/admin-client': { getSupabaseAdmin: () => ({ from: () => query({ data: people, error: null }), rpc: () => query({ data: [], error: null }) }) },
  });
  const users = load('backend/controllers/users.controller.ts', { ...stubs, '@/backend/services/network.service': network });
  const body = await (await users.listUsers(new Request('http://localhost/api/users'))).json();
  assert.deepEqual(body.users.map((row) => [row.id, row.login]), [['me', 'me@example.com'], ['child', undefined], ['grandchild', undefined]]);
  const tree = await network.getNetworkForViewer({ id: 'me', role: 'member', teamId: 'team' });
  assert.deepEqual(tree.data.map((row) => [row.id, row.login]), [['me', 'me@example.com'], ['child', undefined], ['grandchild', undefined]]);
});

test('a database that does not answer is a 503, not «signed out»', async () => {
  const supabase = { from: () => query({ data: null, error: { code: '', message: 'fetch failed' } }) };
  const auth = load('backend/services/auth.service.ts', {
    '@/backend/infrastructure/supabase/admin-client': { getSupabaseAdmin: () => supabase },
  });
  const { ServiceUnavailableError } = load('backend/http/service-unavailable.ts');
  const id = '00000000-0000-4000-8000-000000000001';
  await assert.rejects(auth.findAccountById(id), (error) => error.name === ServiceUnavailableError.name && error.status === 503);
  const missing = load('backend/services/auth.service.ts', {
    '@/backend/infrastructure/supabase/admin-client': { getSupabaseAdmin: () => ({ from: () => query({ data: null, error: null }) }) },
  });
  assert.equal(await missing.findAccountById(id), null, 'an account that is really gone is still «no user»');
  const { requestBodyFailure } = load('backend/http/request-body.ts', { '@/backend/http/service-unavailable': { ServiceUnavailableError } });
  assert.equal(requestBodyFailure(new ServiceUnavailableError()).status, 503);
});

test('the session check answers 503 when the database is down, so the page keeps the person signed in', async () => {
  const { ServiceUnavailableError } = load('backend/http/service-unavailable.ts');
  const controller = load('backend/controllers/auth.controller.ts', {
    '@/backend/http/service-unavailable': { ServiceUnavailableError },
    '@/backend/config/env': { serverEnv: { authDevMode: false }, isProductionConfigSafe: () => true },
    '@/backend/services/auth.service': new Proxy({
      getSessionToken: () => 'token',
      readSession: () => ({ id: '00000000-0000-4000-8000-000000000001', role: 'member', sessionVersion: 0 }),
      findAccountById: async () => { throw new ServiceUnavailableError(); },
    }, { get: (target, key) => target[key] || (() => null) }),
  });
  const response = await controller.session(new Request('http://localhost/api/auth/session'));
  assert.equal(response.status, 503);
});

test('tasks are not sent without their video or test when those could not be read', async () => {
  const controller = load('backend/controllers/tasks.controller.ts', {
    '@/backend/http/current-user': { getCurrentUser: async () => ({ id: 'm', role: 'member', teamId: 'team' }) },
    '@/backend/services/member-progress.service': { getMemberTaskFeed: async () => ({ data: [{ id: 't1', publication_type: 'evergreen' }] }) },
    '@/backend/services/task-attachments.service': { listTaskAttachments: async () => ({ data: new Map() }) },
    '@/backend/services/task-feed-order.service': { applyTaskFeedOrder: async (rows) => ({ data: rows }) },
    '@/backend/services/task-videos.service': { taskVideoSummaries: async () => null },
    '@/backend/services/task-quizzes.service': { taskQuizSummaries: async () => new Map() },
  });
  const response = await controller.listTasks(new Request('http://localhost/api/tasks?view=member'));
  assert.equal(response.status, 503);
  const failing = { from: () => query({ data: null, error: { message: 'timeout' } }) };
  const stubs = { '@/backend/infrastructure/supabase/admin-client': { getSupabaseAdmin: () => failing } };
  assert.equal(await load('backend/services/task-videos.service.ts', stubs).taskVideoSummaries(['t1'], false), null);
  assert.equal(await load('backend/services/task-quizzes.service.ts', stubs).taskQuizSummaries(['t1']), null);
});

test('database requests have a time limit; files get a longer one', () => {
  const { requestTimeout, DATABASE_TIMEOUT_MS, STORAGE_TIMEOUT_MS } = load('backend/infrastructure/supabase/timed-fetch.ts');
  assert.equal(requestTimeout('https://x.supabase.co/rest/v1/users?id=eq.1', DATABASE_TIMEOUT_MS, STORAGE_TIMEOUT_MS), DATABASE_TIMEOUT_MS);
  assert.equal(requestTimeout('https://x.supabase.co/rest/v1/rpc/app_ranking', DATABASE_TIMEOUT_MS, STORAGE_TIMEOUT_MS), DATABASE_TIMEOUT_MS);
  assert.equal(requestTimeout('https://x.supabase.co/storage/v1/object/avatars/a.jpg', DATABASE_TIMEOUT_MS, STORAGE_TIMEOUT_MS), STORAGE_TIMEOUT_MS);
  assert.ok(DATABASE_TIMEOUT_MS >= 10_000 && DATABASE_TIMEOUT_MS <= 30_000);
});

test('data that keeps changing during a request is fetched at most three times', async () => {
  const { QueryCache, MAX_FETCHES } = load('frontend/shared/lib/query-cache.ts');
  const cache = new QueryCache();
  let calls = 0;
  const data = await cache.read('/api/tasks', async () => { calls++; cache.invalidate(() => true); return calls; });
  assert.equal(MAX_FETCHES, 3);
  assert.equal(calls, 3);
  assert.equal(data, 3, 'the newest answer is shown');
  await cache.read('/api/tasks', async () => { calls++; return calls; });
  assert.equal(calls, 4, 'and the next read asks again instead of trusting it for 30 seconds');
});

test('a dead or damaged invite link sends a plain join request instead of refusing it', async () => {
  const inserted = [];
  const supabase = {
    from: (table) => {
      if (table === 'team_join_requests') return { insert: (row) => { inserted.push(row); return query({ data: { id: 'r1', ...row }, error: null }); } };
      return query(table === 'users' ? { data: { team_id: null }, error: null } : { data: { id: 'team' }, error: null });
    },
  };
  const service = load('backend/services/team-requests.service.ts', {
    '@/backend/infrastructure/supabase/admin-client': { getSupabaseAdmin: () => supabase },
    '@/backend/services/network.service': { findInvitationByToken: async () => ({ validationError: 'Ссылка приглашения недействительна или уже исчерпала лимит.' }) },
  });
  const result = await service.createJoinRequest('user', 'team', 'x'.repeat(42));
  assert.equal(result.inviteIgnored, true);
  assert.equal(inserted[0].invited_by_user_id, null);

  const failing = load('backend/services/team-requests.service.ts', {
    '@/backend/infrastructure/supabase/admin-client': { getSupabaseAdmin: () => supabase },
    '@/backend/services/network.service': { findInvitationByToken: async () => ({ error: { message: 'timeout' } }) },
  });
  assert.ok('error' in await failing.createJoinRequest('user', 'team', 'x'.repeat(42)), 'a database error is reported, so the inviter is not lost');

  const controller = load('backend/controllers/team-requests.controller.ts', {
    '@/backend/http/current-user': { getCurrentUser: async () => ({ id: 'user', role: 'member' }) },
    '@/backend/services/team-requests.service': { createJoinRequest: async (_user, _team, token) => ({ data: { id: 'r1', token: token ?? null }, inviteIgnored: false }) },
  });
  const body = JSON.stringify({ teamId: '00000000-0000-4000-8000-000000000002', inviteToken: 'short-and-broken' });
  const response = await controller.createTeamRequest(new Request('http://localhost/api/team-requests', { method: 'POST', body }));
  assert.equal(response.status, 201);
  const answer = await response.json();
  assert.equal(answer.inviteIgnored, true);
  assert.equal(answer.request.token, null, 'the damaged token is not passed on');
});

test('a failed list read is forgotten, so the next request asks the database again', async () => {
  const { cachedMentorList } = load('backend/services/mentor-list-cache.service.ts', {
    '@/backend/services/live-events.service': { liveEvents: { subscribe: () => undefined } },
  });
  await assert.rejects(cachedMentorList('viewer', 'team', async () => { throw new Error('socket closed'); }));
  assert.deepEqual(await cachedMentorList('viewer', 'team', async () => ({ data: [{ id: 'w1' }] })), { data: [{ id: 'w1' }] });
});

test('sign-out reports a failure instead of pretending it worked', async () => {
  const realFetch = globalThis.fetch;
  try {
    const client = load('frontend/shared/api/client.ts');
    globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
    assert.equal(await client.signOut(), false);
    globalThis.fetch = async () => new Response('{}', { status: 502 });
    assert.equal(await client.signOut(), false);
    globalThis.fetch = async () => Response.json({ ok: true });
    assert.equal(await client.signOut(), true);
  } finally { globalThis.fetch = realFetch; }
});

test('the database check says only ok or not ok, and asks the database at most once per 10 seconds', async () => {
  let asked = 0;
  let healthy = true;
  const service = load('backend/services/database-health.service.ts', {
    '@/backend/infrastructure/supabase/admin-client': { getSupabaseAdmin: () => ({ from: () => { asked++; return query(healthy ? { data: [], error: null } : { data: null, error: { message: 'down' } }); } }) },
  });
  assert.equal(await service.databaseReachable(1_000), true);
  assert.equal(await service.databaseReachable(5_000), true);
  assert.equal(asked, 1);
  healthy = false;
  assert.equal(await service.databaseReachable(12_000), false);
  assert.equal(asked, 2);
  const route = load('app/api/health/database/route.ts', { '@/backend/services/database-health.service': { databaseReachable: async () => false } });
  const response = await route.GET(new Request('http://localhost/api/health/database'));
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { status: 'unavailable' });
});
