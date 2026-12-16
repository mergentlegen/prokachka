// The five key actions write their journal line inside the database action (supabase/20261144-audit-with-action.sql,
// rules checked in tests/audit-with-action.sql). Here: the server calls those functions and no longer writes the
// same lines in a second request.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./helpers/load-ts.cjs');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const leader = { id: '11111111-1111-4111-8111-111111111111', name: 'Асель', role: 'admin', teamId: '22222222-2222-4222-8222-222222222222' };
const ceo = { id: 'ceo', name: 'Админ', role: 'ceo' };

function fakeDb(answer) {
  const calls = [];
  return { calls, db: { rpc: async (name, params) => { calls.push([name, params]); return { data: answer, error: null }; } } };
}
const service = (file, db) => loadTs(file, {
  '@/backend/infrastructure/supabase/admin-client': { getSupabaseAdmin: () => db },
  '@/backend/infrastructure/supabase/read-pages': { readPages: () => undefined },
});

test('level, access and team deletion go to the database functions that also write the journal', async () => {
  let fake = fakeDb({ level: 2 });
  assert.deepEqual(await service('backend/services/network.service.ts', fake.db).setMemberLevel(leader, 'member-id', 2), { data: 2 });
  assert.deepEqual(fake.calls, [['app_set_member_level_audited', { p_actor: { id: leader.id, name: 'Асель', role: 'admin' }, p_user: 'member-id', p_level: 2 }]]);

  fake = fakeDb({ data: { id: 'u', role: 'admin' } });
  const users = service('backend/services/users.service.ts', fake.db);
  assert.deepEqual(await users.updateUserAccess(ceo, 'u', { role: 'admin' }), { data: { id: 'u', role: 'admin' } });
  await users.updateUserAccess(ceo, 'u', { role: 'member', teamId: null });
  assert.deepEqual(fake.calls.map(([name, params]) => [name, params.p_actor, params.p_team_given, params.p_team]), [
    ['app_update_user_access_audited', { id: null, name: 'CEO', role: 'ceo' }, false, null],
    ['app_update_user_access_audited', { id: null, name: 'CEO', role: 'ceo' }, true, null],
  ]);
  assert.deepEqual(await service('backend/services/users.service.ts', fakeDb({ notFound: true }).db).updateUserAccess(ceo, 'u', { role: 'member' }), { notFound: true });

  fake = fakeDb({ deleted: true });
  assert.deepEqual(await service('backend/services/teams.service.ts', fake.db).deleteTeam(ceo, 'team-id'), { data: true });
  assert.deepEqual(fake.calls, [['app_delete_team_audited', { p_actor: { id: null, name: 'CEO', role: 'ceo' }, p_team: 'team-id' }]]);
  assert.match(read('backend/services/network.service.ts'), /rpc\("app_update_network_user_audited", \{ p_actor: auditActor\(actor\)/);
});

test('the controllers no longer write these five lines in a second request', () => {
  const controllers = ['network', 'users', 'teams'].map((name) => read(`backend/controllers/${name}.controller.ts`)).join('\n');
  for (const action of ['user.level', 'user.network', 'user.access', 'user.delete', 'team.delete']) {
    assert.doesNotMatch(controllers, new RegExp(`recordAudit\\([^)]*action: "${action.replace('.', '\\.')}"`), action);
  }
});

test('the other actions also write their line in the same database call (supabase/20261145-audit-with-action-rest.sql)', async () => {
  const controllers = ['tasks', 'program-steps', 'programs', 'stars', 'task-nudges', 'team-requests', 'reviews', 'announcements', 'teams']
    .map((name) => read(`backend/controllers/${name}.controller.ts`)).join('\n');
  for (const action of ['task.create', 'task.delete', 'task.nudge', 'program.create', 'program.rename', 'program.delete', 'star.award', 'star.revoke',
    'request.approve', 'request.reject', 'review.delete', 'announcement.delete', 'team.create', 'team.update', 'team.enable', 'team.disable']) {
    assert.doesNotMatch(controllers, new RegExp(`action: [^,]*"${action.replace('.', '\\.')}"`), action);
  }
  // Only the two lines that follow a file upload stay in the server.
  assert.deepEqual((controllers.match(/recordAudit\(/g) || []).length, 1, 'announcement.create only (task.video is in its own controller)');
  assert.match(read('backend/controllers/announcements.controller.ts'), /action: "announcement\.create"/);
  assert.match(read('backend/controllers/task-videos.controller.ts'), /action: "task\.video"/);

  const loose = (answer) => {
    const calls = [];
    const query = new Proxy({}, { get: (_, key) => key === 'then' ? (resolve) => resolve({ data: [], error: null }) : key === 'maybeSingle' ? async () => ({ data: { id: 'x', team_id: leader.teamId, author_id: leader.id, publisher_id: leader.id, template_key: null }, error: null }) : () => query });
    return { calls, db: { from: () => query, rpc: async (name, params) => { calls.push([name, params]); return { data: answer, error: null }; } } };
  };
  const who = { id: leader.id, name: 'Асель', role: 'admin' };
  const withMocks = (file, db) => loadTs(file, {
    '@/backend/infrastructure/supabase/admin-client': { getSupabaseAdmin: () => db },
    '@/backend/infrastructure/supabase/read-pages': { readPages: () => undefined },
    '@/backend/services/network.service': {},
    '@/backend/services/avatar-urls.service': { withAvatarUrls: async (rows) => rows },
    '@/backend/services/announcement-photos.service': {},
    '@/backend/services/task-attachments.service': { removeAttachmentPaths: async () => ({ warning: false }) },
  });

  let fake = loose({ id: 'team-id', name: 'Команда' });
  const teams = withMocks('backend/services/teams.service.ts', fake.db);
  await teams.createTeam(ceo, { name: ' Команда ', description: ' Описание ' });
  assert.deepEqual(fake.calls[0], ['app_team_create_audited', { p_actor: { id: null, name: 'CEO', role: 'ceo' }, p_name: 'Команда', p_description: 'Описание', p_is_active: true }]);
  fake = loose({ data: { id: 'team-id' } });
  assert.deepEqual(await withMocks('backend/services/teams.service.ts', fake.db).updateTeam(ceo, 'team-id', { name: ' Новая ', isActive: false }), { data: { id: 'team-id' } });
  assert.deepEqual(fake.calls[0], ['app_team_update_audited', { p_actor: { id: null, name: 'CEO', role: 'ceo' }, p_team: 'team-id', p_patch: { name: 'Новая', is_active: false } }]);
  assert.ok((await withMocks('backend/services/teams.service.ts', loose({ notFound: true }).db).updateTeam(ceo, 'team-id', { name: 'Нет' })).error, 'a missing team is an error');
  fake = loose({ disabled: true });
  await withMocks('backend/services/teams.service.ts', fake.db).removeTeam(ceo, 'team-id');
  assert.deepEqual(fake.calls[0][0], 'app_team_disable_audited');

  fake = loose({ deleted: true });
  assert.deepEqual(await withMocks('backend/services/announcements.service.ts', fake.db).removeAnnouncement('a-id', { ...who, teamId: leader.teamId }), { data: true });
  assert.deepEqual(fake.calls[0], ['app_announcement_delete_audited', { p_actor: who, p_announcement: 'a-id', p_team: leader.teamId }]);

  fake = loose({ program: { id: 'p' }, tasks: [] });
  const programs = withMocks('backend/services/programs.service.ts', fake.db);
  await programs.createProgram({ teamId: leader.teamId, title: 'Старт', deadlineHours: 48, tasks: [], level: 2 }, who);
  await programs.createProgram({ teamId: leader.teamId, title: 'Готовая игра', deadlineHours: 720, tasks: [] });
  assert.deepEqual(fake.calls.map(([name, params]) => [name, params.p_level]), [['app_create_program_audited', 2], ['app_create_program', undefined]],
    'a mentor\'s program is journaled, a ready game from the catalog is not (as before)');
  fake = loose({ data: { id: 'p', title: 'Новое' } });
  await withMocks('backend/services/programs.service.ts', fake.db).updateProgram('p', { title: 'Новое' }, { ...who, teamId: leader.teamId });
  assert.deepEqual(fake.calls[0], ['app_update_program_audited', { p_actor: who, p_id: 'p', p_patch: { title: 'Новое' }, p_ceo: false }]);
  fake = loose({ deleted: true });
  await withMocks('backend/services/programs.service.ts', fake.db).deleteProgram('p', { ...who, teamId: leader.teamId });
  assert.deepEqual(fake.calls.at(-1), ['app_program_delete_audited', { p_actor: who, p_program: 'p', p_team: leader.teamId }]);

  fake = loose({ deleted: true });
  await withMocks('backend/services/stars.service.ts', fake.db).removeStarAward('s', ceo);
  assert.deepEqual(fake.calls[0], ['app_star_revoke_audited', { p_actor: { id: null, name: 'CEO', role: 'ceo' }, p_award: 's', p_team: null }]);
});

test('a missing person in the access change is a clear 404', async () => {
  const { updateUserAccessController } = loadTs('backend/controllers/users.controller.ts', {
    '@/backend/http/current-user': { getCurrentUser: async () => ceo },
    '@/backend/services/users.service': { updateUserAccess: async () => ({ notFound: true }), findUsers: async () => ({}), deleteUser: async () => ({}), previewUserDeletion: async () => ({}), saveUser: async () => ({}) },
  });
  const response = await updateUserAccessController(new Request('https://prokachka.kz/api/users/x', { method: 'PATCH', body: JSON.stringify({ role: 'member' }) }), '33333333-3333-4333-8333-333333333333');
  assert.equal(response.status, 404);
  assert.match((await response.json()).message, /не найден/);
});
