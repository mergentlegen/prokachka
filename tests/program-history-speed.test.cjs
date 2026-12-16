const test = require('node:test');
const assert = require('node:assert/strict');
const load = require('./helpers/load-ts.cjs');

// «История программ» for the biggest team (166 people, 9 programs, 70 steps) was 1.5 MB and took three trips to the
// database one after another. These tests keep it one trip and a compact answer that the page unpacks unchanged.

const dbKey = '@/backend/infrastructure/supabase/admin-client';
const DAY = 86_400_000;

// A team like the real one: 166 participants, 9 programs of 6–10 steps, people spread over the steps.
function team() {
  const iso = (time) => new Date(time).toISOString();
  const start = Date.parse('2026-09-01T00:00:00Z');
  const users = Array.from({ length: 166 }, (_, at) => ({ id: `u${String(at).padStart(3, '0')}-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee`, name: `Участник Номер ${at}`, role: 'member', team_id: 'team',
    team_joined_at: iso(start + at * 3_600_000), avatar_path: at % 5 === 0 ? `avatars/u${at}.jpg` : null, parent_user_id: at ? `u${String(Math.floor((at - 1) / 3)).padStart(3, '0')}-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee` : null }));
  const programs = [], tasks = [], progress = [], submissions = [];
  for (let p = 0; p < 9; p++) {
    const id = `program-${p}`;
    programs.push({ id, team_id: 'team', title: `Программа ${p + 1}`, created_at: iso(start), deadline_hours: 72, is_active: true, level: 1, audience_root_id: null, publisher_id: null });
    const count = p === 0 ? 12 : 6 + (p % 5);
    for (let s = 0; s < count; s++) tasks.push({ id: `${id}-step-${s}`, title: `Шаг ${s + 1} программы ${p + 1}`, max_points: 5, program_id: id, position: s + 1, deadline_hours: null, interactive_kind: s % 4 === 3 ? 'game' : null });
    users.forEach((user, u) => {
      const reached = (u * 7 + p * 3) % (count + 2) - 1; // -1: not started, count: finished
      const status = reached < 0 ? 'locked' : reached >= count ? 'completed' : 'active';
      progress.push({ id: `${id}-${user.id}`, user_id: user.id, program_id: id, status, current_task_id: status === 'active' ? `${id}-step-${reached}` : null,
        unlocked_at: iso(start + (u + reached) * DAY / 4), due_at: iso(start + (u + reached + 12) * DAY / 4) });
      for (let s = 0; s < Math.min(reached, count); s++) {
        submissions.push({ id: `sub-${id}-${u}-${s}`, user_id: user.id, task_id: `${id}-step-${s}`, status: 'accepted', points: 5, submitted_at: iso(start + (u + s) * DAY / 4 + 3_600_000), reviewed_at: iso(start + (u + s) * DAY / 4 + 7_200_000) });
      }
    });
  }
  return { users, task_programs: programs, tasks, member_program_progress: progress, submissions, member_levels: [] };
}

function historyService(tables, started = []) {
  const db = { from(table) {
    let nullColumn;
    const query = new Proxy({}, { get: (_, key) => key === 'range'
      ? async (from, to) => { started.push(table); const rows = nullColumn ? tables[table].filter((row) => row[nullColumn] == null) : tables[table]; return { data: rows.slice(from, to + 1), error: null }; }
      : key === 'is' ? (column, value) => { if (value === null) nullColumn = column; return query; } : () => query });
    return query;
  } };
  const network = load('backend/services/network.service.ts', { [dbKey]: { getSupabaseAdmin: () => db } });
  return load('backend/services/program-history.service.ts', {
    [dbKey]: { getSupabaseAdmin: () => db },
    '@/backend/services/avatar-urls.service': { withAvatarUrls: async (rows) => rows.map((row) => row.avatar_path ? { ...row, avatar_url: `https://example.supabase.co/storage/v1/object/sign/avatars/${row.avatar_path}?token=${require('node:crypto').createHash('sha512').update(row.id).digest('base64url').repeat(3)}` } : row) },
    '@/backend/services/network.service': { ...network, findTeamNetwork: async () => { started.push('network'); return { data: tables.users }; } },
  });
}

test('program history asks the database once, all queries together', async () => {
  const started = [];
  const service = historyService(team(), started);
  let resolved = false;
  const pending = service.findProgramHistory('team', { id: 'root', role: 'admin' }).then((result) => { resolved = true; return result; });
  await Promise.resolve();
  assert.equal(resolved, false);
  // All seven queries are issued before the first answer is used.
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([...new Set(started)].sort(), ['member_levels', 'member_program_progress', 'network', 'submissions', 'task_programs', 'tasks', 'users']);
  assert.ok((await pending).data.length > 0);
});

test('the compact history unpacks to exactly what the page showed before, and is much smaller', async (t) => {
  const { packProgramHistory, unpackProgramHistory } = load('shared/domain/history.ts');
  const result = await historyService(team()).findProgramHistory('team', { id: 'root', role: 'admin' });
  const full = JSON.parse(JSON.stringify(result.data));
  const packed = JSON.parse(JSON.stringify(packProgramHistory(result.data)));
  assert.deepStrictEqual(unpackProgramHistory(packed), full);
  const before = JSON.stringify({ programs: full }).length, after = JSON.stringify({ packed }).length;
  const zipped = (value) => require('node:zlib').gzipSync(JSON.stringify(value)).length;
  t.diagnostic(`bytes: ${before} → ${after}; compressed for the network: ${zipped({ programs: full })} → ${zipped({ packed })}`);
  assert.ok(before > 1_000_000, `the model is as heavy as the real answer (${before} bytes)`);
  assert.ok(after * 4 < before, `at least 4 times smaller: ${before} → ${after} bytes`);
});

test('unusual histories survive packing too', () => {
  const { packProgramHistory, unpackProgramHistory } = load('shared/domain/history.ts');
  const programs = [{
    id: 'p', teamId: 't', title: 'P', deadlineHours: 24, isActive: false, createdAt: '2026-01-01T00:00:00.000Z',
    steps: [
      { id: 's1', title: 'Один', position: 1, maxPoints: 5, deadlineHours: 24, members: [
        { userId: 'a', name: 'A', avatarUrl: 'https://x/a', status: 'late', dueAt: '2026-01-02T00:00:00.000Z', submittedAt: '2026-01-03T00:00:00.000Z', points: 0 },
        { userId: 'b', name: 'B', status: 'active' },
      ] },
      // A step whose people are in another order is sent as it is.
      { id: 's2', title: 'Два', position: 2, maxPoints: 5, deadlineHours: 24, members: [
        { userId: 'b', name: 'B', status: 'locked' },
        { userId: 'a', name: 'A', avatarUrl: 'https://x/a', status: 'missed', dueAt: '2026-01-04T00:00:00.000Z', points: 0 },
      ] },
    ],
    members: [
      { userId: 'a', name: 'A', avatarUrl: 'https://x/a', status: 'missed', currentStep: 2, currentTaskTitle: 'Два', dueAt: '2026-01-04T00:00:00.000Z', points: 0 },
      { userId: 'b', name: 'B', status: 'active', currentStep: 7, currentTaskTitle: 'Шаг, которого нет в списке' },
    ],
  }, { id: 'empty', teamId: 't', title: 'Пустая', deadlineHours: 72, isActive: true, createdAt: '2026-01-01T00:00:00.000Z', steps: [], members: [] }];
  assert.deepStrictEqual(unpackProgramHistory(JSON.parse(JSON.stringify(packProgramHistory(programs)))), JSON.parse(JSON.stringify(programs)));
});

test('the page asks for the compact form, a page opened before the release still gets the full one', async () => {
  const data = [{ id: 'p', teamId: 't', title: 'P', deadlineHours: 24, isActive: true, createdAt: 'x', steps: [], members: [] }];
  const controller = load('backend/controllers/programs.controller.ts', {
    '@/backend/http/current-user': { getCurrentUser: async () => ({ id: 'admin', role: 'admin', teamId: 't' }) },
    '@/backend/services/program-history.service': { findProgramHistory: async () => ({ data }) },
  });
  const packed = await (await controller.listProgramHistory(new Request('http://localhost/api/programs/history?packed=1'))).json();
  assert.equal(packed.packed.v, 1);
  assert.equal(packed.programs, undefined);
  const old = await (await controller.listProgramHistory(new Request('http://localhost/api/programs/history'))).json();
  assert.deepEqual(old.programs, data);
});

test('the task feed reads only the number of questions, and still works on a database without that column', async () => {
  const asked = [];
  const reply = (columns) => columns === 'task_id,question_count'
    ? (missing ? { data: null, error: { code: '42703', message: 'column task_quizzes.question_count does not exist' } } : { data: [{ task_id: 't1', question_count: 4 }], error: null })
    : { data: [{ task_id: 't1', questions: [{}, {}, {}] }], error: null };
  let missing = false;
  const db = { from: () => ({ select: (columns) => { asked.push(columns); return { in: async () => reply(columns) }; } }) };
  const service = load('backend/services/task-quizzes.service.ts', { [dbKey]: { getSupabaseAdmin: () => db } });
  assert.deepEqual([...(await service.taskQuizSummaries(['t1']))], [['t1', { questions: 4 }]]);
  assert.deepEqual(asked, ['task_id,question_count'], 'the questions themselves are not read');
  missing = true;
  asked.length = 0;
  assert.deepEqual([...(await service.taskQuizSummaries(['t1']))], [['t1', { questions: 3 }]]);
  assert.deepEqual(asked, ['task_id,question_count', 'task_id,questions']);
});
