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

test('a missing person in the access change is a clear 404', async () => {
  const { updateUserAccessController } = loadTs('backend/controllers/users.controller.ts', {
    '@/backend/http/current-user': { getCurrentUser: async () => ceo },
    '@/backend/services/users.service': { updateUserAccess: async () => ({ notFound: true }), findUsers: async () => ({}), deleteUser: async () => ({}), previewUserDeletion: async () => ({}), saveUser: async () => ({}) },
  });
  const response = await updateUserAccessController(new Request('https://prokachka.kz/api/users/x', { method: 'PATCH', body: JSON.stringify({ role: 'member' }) }), '33333333-3333-4333-8333-333333333333');
  assert.equal(response.status, 404);
  assert.match((await response.json()).message, /не найден/);
});
