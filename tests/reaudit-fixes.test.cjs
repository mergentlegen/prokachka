// Fixes from the second outside audit of 2026-12-17 (Prokachka-Reaudit-222fdbc.pdf): a deletion the database refused
// was reported as done, a failed read turned a good invite link into a dead one, one table read could reach the
// database 8 times, the error journal kept parts of the address and multi-line messages, and the browser was given the
// person's own Telegram number where it needs only «linked or not».
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./helpers/load-ts.cjs');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const query = (result) => { const q = new Proxy({}, { get: (_t, key) => key === 'then' ? (resolve) => resolve(result) : () => q }); return q; };
const leader = { id: '11111111-1111-4111-8111-111111111111', name: 'Асель', role: 'admin', teamId: '22222222-2222-4222-8222-222222222222' };

function deletionDb(deleted, rows) {
  return { from: (table) => query(rows[table] || { data: null, error: null }), rpc: async () => ({ data: { deleted }, error: null }) };
}
function loadDeletion(file, db, cleaned) {
  return loadTs(file, {
    '@/backend/infrastructure/supabase/admin-client': { getSupabaseAdmin: () => db },
    '@/backend/infrastructure/supabase/read-pages': { readPages: () => undefined },
    '@/backend/services/task-attachments.service': { removeAttachmentPaths: async (paths) => { cleaned.push(...paths); return {}; } },
  });
}

test('a deletion the database did not make is not reported as done and removes no files', async () => {
  const task = { tasks: { data: { id: 't', team_id: leader.teamId, publisher_id: leader.id, interactive_kind: null, publication_type: 'single' }, error: null }, task_attachments: { data: [{ storage_path: 'team/t/file.pdf' }], error: null } };
  const program = { task_programs: { data: { id: 'p', team_id: leader.teamId, publisher_id: leader.id, template_key: null }, error: null }, tasks: { data: [{ id: 't' }], error: null }, task_attachments: task.task_attachments };
  const announcement = { announcements: { data: { id: 'a', team_id: leader.teamId, author_id: leader.id }, error: null } };
  for (const deleted of [false, true]) {
    const cleaned = [];
    const tasks = loadDeletion('backend/services/tasks.service.ts', deletionDb(deleted, task), cleaned);
    const programs = loadDeletion('backend/services/programs.service.ts', deletionDb(deleted, program), cleaned);
    const announcements = loadDeletion('backend/services/announcements.service.ts', deletionDb(deleted, announcement), cleaned);
    const results = [await tasks.deleteTask('t', leader), await programs.deleteProgram('p', leader), await announcements.removeAnnouncement('a', leader)];
    if (deleted) {
      assert.deepEqual(results.map((result) => result.data), [true, true, true]);
      assert.deepEqual(cleaned, ['team/t/file.pdf', 'team/t/file.pdf'], 'files go only after a real deletion');
    } else {
      assert.deepEqual(results, [{ notFound: true }, { notFound: true }, { notFound: true }]);
      assert.deepEqual(cleaned, [], 'no file is removed for a row that is still there or was removed by someone else');
    }
  }
  const { deletedByDatabase } = loadTs('backend/services/audit-log.service.ts');
  for (const answer of [null, undefined, {}, { deleted: false }, { deleted: 'true' }, true]) assert.equal(deletedByDatabase(answer), false, JSON.stringify(answer));
  assert.equal(deletedByDatabase({ deleted: true }), true);
  for (const [controller, text] of [['tasks', 'Задание уже удалено'], ['programs', 'Программа уже удалена'], ['announcements', 'Объявление уже удалено']]) {
    assert.match(read(`backend/controllers/${controller}.controller.ts`), new RegExp(`"notFound" in result\\) return failure\\("${text}[^"]*", 404\\)`), controller);
  }
});

test('a failed read during an invite check is an error to retry, not a dead link that loses the inviter', async () => {
  const link = { id: 'link', team_id: 'team', inviter_user_id: 'inviter', expires_at: null, revoked_at: null, max_uses: 0, used_count: 0 };
  const inviter = { id: 'inviter', team_id: 'team', role: 'member', name: 'Аня' };
  const lookup = (users, teams) => loadTs('backend/services/network.service.ts', {
    '@/backend/infrastructure/supabase/admin-client': { getSupabaseAdmin: () => ({ from: (table) => query(table === 'team_invitation_links' ? { data: link, error: null } : table === 'users' ? users : teams) }) },
  }).findInvitationByToken('x'.repeat(43));
  const timeout = { data: null, error: { message: 'canceling statement due to statement timeout' } };
  const team = { data: { id: 'team', is_active: true, name: 'Команда' }, error: null };
  assert.ok('error' in await lookup(timeout, team), 'the inviter could not be read');
  assert.ok('error' in await lookup({ data: inviter, error: null }, timeout), 'the team could not be read');
  assert.ok('validationError' in await lookup({ data: null, error: null }, team), 'an inviter who is gone makes the link dead');
  assert.ok('validationError' in await lookup({ data: inviter, error: null }, { data: { ...team.data, is_active: false }, error: null }), 'so does a switched-off team');
  assert.deepEqual((await lookup({ data: inviter, error: null }, team)).preview, { inviterName: 'Аня', teamName: 'Команда' });

  // The whole way through the join request: nothing is saved and the person is asked to try again.
  const inserted = [];
  const db = { from: (table) => {
    if (table === 'team_invitation_links') return query({ data: link, error: null });
    if (table === 'users') return { select: (columns) => query(columns === 'team_id' ? { data: { team_id: null }, error: null } : timeout) };
    if (table === 'team_join_requests') return { insert: (row) => { inserted.push(row); return query({ data: row, error: null }); } };
    return query(team);
  } };
  const admin = { '@/backend/infrastructure/supabase/admin-client': { getSupabaseAdmin: () => db } };
  const requests = loadTs('backend/services/team-requests.service.ts', { ...admin, '@/backend/services/network.service': loadTs('backend/services/network.service.ts', admin) });
  assert.ok('error' in await requests.createJoinRequest('user', 'team', 'x'.repeat(43)));
  assert.deepEqual(inserted, [], 'no request without the inviter');
});

test('one failed table read reaches the database twice at most: supabase-js does not add its own retries', async () => {
  const original = { fetch: global.fetch, warn: console.warn };
  let calls = 0;
  console.warn = () => undefined;
  global.fetch = async () => { calls++; throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }); };
  try {
    const env = { serverEnv: { supabaseUrl: 'https://example.supabase.co', supabaseServiceRoleKey: 'service-key', supabaseAnonKey: 'anon-key' } };
    const { getSupabaseAdmin } = loadTs('backend/infrastructure/supabase/admin-client.ts', { '@/backend/config/env': env });
    const started = Date.now();
    const result = await getSupabaseAdmin().from('users').select('id').limit(1);
    assert.ok(result.error, 'the failure comes back as an error');
    assert.equal(calls, 2, 'our one retry, and none of the library’s three');
    assert.ok(Date.now() - started < 900, 'no waiting 1 + 2 + 4 s between library retries');
    calls = 0;
    const { getSupabaseAuthClient } = loadTs('backend/infrastructure/supabase/auth-client.ts', { '@/backend/config/env': env });
    await getSupabaseAuthClient().from('users').select('id').limit(1);
    assert.equal(calls, 2, 'the same for the anonymous client');
  } finally { global.fetch = original.fetch; console.warn = original.warn; }
});

test('the error journal keeps the route, not what a visitor put in the address or in extra message lines', async () => {
  const { route, routeShape } = loadTs('backend/http/route.ts');
  assert.equal(routeShape('/api/invitations/Ab3dEf_gh-IJ0kLmn9pQrStUvWxYz123456789AbCdE'), '/api/invitations/…');
  assert.equal(routeShape('/api/tasks/9b2f6a52-1c3e-4f6e-9a7b-2c1d0e5f4a3b/attachments/1c3e4f6e-9a7b-4c1d-8e5f-4a3b2c1d0e5f/Отчёт Анны.pdf'), '/api/tasks/…/attachments/…/…');
  assert.equal(routeShape('/api/team-requests'), '/api/team-requests');
  assert.equal(routeShape('/api/auth/password-recovery'), '/api/auth/password-recovery');
  for (const dir of fs.readdirSync(path.join(__dirname, '..', 'app/api'), { recursive: true })) {
    for (const part of String(dir).split(/[\\/]/).filter((name) => !name.startsWith('[') && !name.includes('.'))) assert.equal(routeShape('/' + part), '/' + part, `the folder «${part}» stays readable`);
  }
  const lines = []; const original = console.error;
  console.error = (...args) => lines.push(args);
  try {
    const handler = route(async () => { throw new Error('insert failed\nKey (email)=(anna.k@mail.kz) already exists\nphone +7 701 123 45 67'); });
    await handler(new Request('https://prokachka.kz/api/invitations/Ab3dEf_gh-IJ0kLmn9pQrStUvWxYz123456789AbCdE', { method: 'POST' }));
  } finally { console.error = original; }
  const details = lines[0][1];
  assert.equal(details.path, '/api/invitations/…');
  assert.ok(details.where.length > 0 && details.where.every((line) => line.startsWith('at ')), 'only the places in our code');
  assert.doesNotMatch(JSON.stringify(details), /anna\.k|701 123|Ab3dEf/);
});

test('the browser learns only whether Telegram is linked, never the number, not even its owner', async () => {
  const { publicUser, createSession, readSession } = loadTs('backend/services/auth.service.ts');
  const user = publicUser({ id: 'u1', name: 'Аня', role: 'member', telegram_id: 123456789 });
  assert.equal(user.telegramLinked, true);
  assert.equal(publicUser({ id: 'u2', name: 'Боря', role: 'member', telegram_id: null }).telegramLinked, false);
  assert.doesNotMatch(JSON.stringify(user), /123456789/);
  // A session signed before this change still carries the number: it is dropped when the session is read.
  const token = createSession({ ...user, telegramId: '123456789' });
  const session = readSession(token);
  assert.equal(session.id, 'u1');
  assert.equal('telegramId' in session, false);

  const controller = read('backend/controllers/telegram.controller.ts');
  assert.match(controller, /ok\(\{ linked: true \}\)/);
  assert.match(controller, /ok\(\{ linked: Boolean\(result\.data\.telegram_id\) \}\)/);
  const frontend = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(path.join(__dirname, '..', dir), { withFileTypes: true })) {
      const file = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(file); else if (/\.tsx?$/.test(entry.name)) frontend.push(file);
    }
  })('frontend');
  for (const file of frontend) assert.doesNotMatch(read(file), /telegramId|telegram_id/, file);
});
