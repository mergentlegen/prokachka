const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

function load(relative, overrides = {}) {
  const file = path.resolve(__dirname, '..', relative);
  const loaded = new Module(file, module);
  loaded.filename = file;
  loaded.paths = Module._nodeModulePaths(path.dirname(file));
  const original = loaded.require.bind(loaded);
  loaded.require = (name) => name in overrides ? overrides[name] : name.startsWith('@/') ? load(name.slice(2) + '.ts', overrides) : original(name);
  loaded._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, file);
  return loaded.exports;
}
const dbKey = '@/backend/infrastructure/supabase/admin-client';
const envKey = '@/backend/config/env';
function database(results = {}) {
  const calls = [];
  return { calls, from(table) {
    const call = { table, ops: [] }; calls.push(call);
    const query = new Proxy({}, { get(_target, key) {
      if (key === 'then') return (resolve, reject) => Promise.resolve(typeof results[table] === 'function' ? results[table](call) : results[table] || { data: [], error: null }).then(resolve, reject);
      return (...args) => { call.ops.push([key, ...args]); return query; };
    } });
    return query;
  } };
}
const dbOverrides = (db) => ({ [dbKey]: { getSupabaseAdmin: () => db } });
const networkKey = '@/backend/services/network.service';
const user = (id, parent = null) => ({ id, parent_user_id: parent, role: 'member', team_id: 'team' });

test('backend descendants support 10,000 levels and cycles cannot reintroduce self', () => {
  const network = load('backend/services/network.service.ts', dbOverrides(null));
  const rows = Array.from({ length: 10000 }, (_, i) => user(String(i), i ? String(i - 1) : null));
  assert.equal(network.descendants(rows, '0', false).size, 9999);
  assert.deepEqual([...network.descendants([user('a', 'b'), user('b', 'a')], 'a', false)], ['b']);
});

test('network reads every page instead of silently stopping at Supabase row limit', async () => {
  const db = database({ users: ({ ops }) => {
    const range = ops.find(([op]) => op === 'range');
    return { data: Array.from({ length: range[1] === 0 ? 500 : 25 }, (_, i) => user(String(range[1] + i))) };
  } });
  const result = await load('backend/services/network.service.ts', dbOverrides(db)).findTeamNetwork('team');
  assert.equal(result.data.length, 525);
  assert.equal(db.calls.length, 2);
});

test('task preparation stores only a hashed, expiring account-bound session, never a placeholder answer', async () => {
  const db = database({ users: { data: { id: 'alice', role: 'member', telegram_id: '111' } } });
  db.rpc = async (name) => { assert.equal(name, 'tg_target_error'); return { data: null }; };
  const service = load('backend/services/telegram-submission.service.ts', { ...dbOverrides(db), [envKey]: { serverEnv: { telegramBotUsername: 'fixture_bot', telegramBotToken: 'fixture' } } });
  const result = await service.prepareTelegramSubmission('alice', 'task');
  const token = new URL(result.url).searchParams.get('start');
  assert.ok(token.length <= 64);
  assert.match(token, /^submit_[A-Za-z0-9_-]{32}$/);
  const insert = db.calls.find((call) => call.table === 'telegram_submission_sessions').ops.find(([op]) => op === 'insert')[1];
  assert.equal(insert.token_hash, service.telegramTokenHash(token.slice(7)));
  assert.equal(insert.user_id, 'alice'); assert.equal(insert.telegram_id, '111'); assert.equal(insert.task_id, 'task');
  assert.ok(Date.parse(insert.expires_at) > Date.now());
  assert.ok(!db.calls.some((call) => call.table === 'submissions'));
});

test('unlinked account and target lookup errors fail closed without writing a session', async () => {
  for (const scenario of ['unlinked', 'lookup-error']) {
    const db = database({ users: { data: { id: 'alice', role: 'member', telegram_id: scenario === 'unlinked' ? null : '111' } } });
    db.rpc = async () => ({ error: { code: 'XX000' } });
    const service = load('backend/services/telegram-submission.service.ts', { ...dbOverrides(db), [envKey]: { serverEnv: { telegramBotUsername: 'fixture_bot', telegramBotToken: 'fixture' } } });
    const result = await service.prepareTelegramSubmission('alice', 'task');
    assert.ok(result.error || result.validationError);
    assert.equal(db.calls.length, 1);
  }
});

test('answer saving uses atomic RPC and cannot accept a client-selected user/task', async () => {
  const db = { rpc: async (name, params) => {
    assert.equal(name, 'tg_submit_answer');
    assert.equal(params.p_telegram_id, '111');
    assert.equal(params.p_update_id, 42);
    assert.ok(!('p_task_id' in params)); assert.ok(!('p_user_id' in params));
    return { data: { data: { id: 'answer' }, duplicate: true } };
  } };
  const service = load('backend/services/telegram-submission.service.ts', { ...dbOverrides(db), [envKey]: { serverEnv: {} } });
  const result = await service.attachTelegramSubmission({ telegramId: '111', chatId: '111', messageId: 12, updateId: 42, mediaType: 'text', answerText: 'Answer' });
  assert.equal(result.duplicate, true);
});

test('reviewer personal history is scoped to self, not the descendant review queue', async () => {
  let options;
  const controller = load('backend/controllers/submissions.controller.ts', {
    '@/backend/http/auth-guard': { getRequestUser: () => ({ id: 'alice', role: 'member', canReview: true, teamId: 'team' }) },
    '@/backend/services/auth.service': { findAccountById: async () => ({ id: 'alice', role: 'member', canReview: true, teamId: 'team' }) },
    '@/backend/http/api-response': { ok: (data) => data, failure: (message, status) => ({ message, status }) },
    '@/backend/http/security': {}, [envKey]: {},
    '@/backend/services/telegram-submission.service': {},
    '@/backend/services/submissions.service': { findSubmissions: async (value) => { options = value; return { data: [] }; } },
  });
  await controller.listSubmissions(new Request('https://fixture.test/api/submissions?userId=alice'));
  assert.deepEqual(options, { userId: 'alice' });
  await controller.listSubmissions(new Request('https://fixture.test/api/submissions'));
  assert.equal(options.viewer.canReview, true);
  assert.equal((await controller.listSubmissions(new Request('https://fixture.test/api/submissions?userId=bob'))).status, 403);
});

test('the mentor team list is one database call; the team, branch and placeholder rules live in app_mentor_submissions', async () => {
  const db = database({ submissions: { data: [] } });
  const calls = [];
  db.rpc = async (name, args) => { calls.push([name, args]); return { data: [{ id: 's1', status: 'pending', answer_text: 'Ответ' }], error: null }; };
  const service = load('backend/services/submissions.service.ts', { ...dbOverrides(db), [networkKey]: {},
    '@/backend/services/mentor-list-cache.service': { cachedMentorList: (_viewer, _team, read) => read(), forgetTeamLists() {} } });
  const result = await service.findSubmissions({ teamId: 'team', viewer: { id: 'mentor', role: 'admin' } });
  assert.deepEqual(calls, [['app_mentor_submissions', { p_viewer: 'mentor' }]]);
  assert.equal(db.calls.length, 0, 'no table is read row by row');
  assert.deepEqual(result.data.map((row) => row.id), ['s1']);
});

test('history mapper keeps titles of completed program steps no longer present in active task feed', () => {
  const client = load('frontend/shared/api/client.ts');
  assert.equal(client.mapSubmission({ id: 's', task_id: 'completed', tasks: { title: 'Completed step' } }).taskTitle, 'Completed step');
});

test('notification does not count summary-only delivery as success; failed copy remains retryable', async () => {
  const db = database({
    users: { data: { id: 'mentor', role: 'admin', team_id: 'team', telegram_id: '999' } },
    submissions: { data: { id: 's', status: 'pending', media_type: 'photo', telegram_chat_id: '111', telegram_message_id: '1', users: { name: 'Alice' }, tasks: { title: 'Task' } } },
  });
  let claimed = false;
  db.rpc = async (name) => name === 'tg_can_review' ? { data: true } : { data: claimed ? [] : (claimed = true, [{ id: 'job', kind: 'submission', recipient_id: 'mentor', submission_id: 's', attempts: 1, lock_token: 'lock' }]) };
  const original = global.fetch;
  global.fetch = async (url) => ({ ok: url.endsWith('/sendMessage'), status: url.endsWith('/sendMessage') ? 200 : 400, json: async () => ({ ok: url.endsWith('/sendMessage') }) });
  try {
    const service = load('backend/services/telegram-notifications.service.ts', { ...dbOverrides(db), 'next/server': { after: () => {} }, [envKey]: { serverEnv: { telegramBotToken: 'fixture', appUrl: 'https://fixture.test' } } });
    const result = await service.deliverTelegramNotifications();
    assert.equal(result.delivered, 0); assert.equal(result.failed, 1);
    const patches = db.calls.filter(({ table }) => table === 'telegram_notification_jobs').map(({ ops }) => ops.find(([op]) => op === 'update')[1]);
    assert.ok(patches.some((patch) => patch.summary_sent));
    assert.ok(patches.some((patch) => patch.available_at));
    assert.ok(!patches.some((patch) => patch.delivered_at));
  } finally { global.fetch = original; }
});

test('queued answer is cancelled if rights are revoked between summary and copy', async () => {
  const db = database({
    users: { data: { id: 'mentor', role: 'member', can_review: true, team_id: 'team', telegram_id: '999' } },
    submissions: { data: { id: 's', status: 'pending', media_type: 'text', answer_text: 'Secret', telegram_chat_id: '111', telegram_message_id: '1' } },
  });
  let claimed = false, checks = 0;
  db.rpc = async (name) => name === 'tg_can_review' ? { data: ++checks === 1 } : { data: claimed ? [] : (claimed = true, [{ id: 'job', kind: 'submission', recipient_id: 'mentor', submission_id: 's', attempts: 1, lock_token: 'lock' }]) };
  const requests = [], original = global.fetch;
  global.fetch = async (url) => { requests.push(url); return { ok: true, json: async () => ({ ok: true }) }; };
  try {
    const service = load('backend/services/telegram-notifications.service.ts', { ...dbOverrides(db), 'next/server': { after: () => {} }, [envKey]: { serverEnv: { telegramBotToken: 'fixture' } } });
    await service.deliverTelegramNotifications();
    assert.equal(requests.length, 1); assert.ok(requests[0].endsWith('/sendMessage'));
    assert.ok(db.calls.some(({ table, ops }) => table === 'telegram_notification_jobs' && ops.some(([op, patch]) => op === 'update' && patch.cancelled_at)));
  } finally { global.fetch = original; }
});

test('webhook refuses unauthenticated and mismatched chat updates before saving', async () => {
  let calls = 0;
  const controller = load('backend/controllers/telegram.controller.ts', {
    'next/server': { NextResponse: { json: (data) => ({ data, status: 200 }) } },
    '@/backend/http/api-response': { ok: (data) => data, failure: (message, status) => ({ message, status }) },
    '@/backend/http/auth-guard': {}, ...dbOverrides(null),
    [envKey]: { serverEnv: {}, isValidTelegramSecret: (value) => value === 'fixture' },
    '@/backend/services/telegram-submission.service': { attachTelegramSubmission: async () => { calls++; } },
    '@/backend/services/telegram-link.service': {}, '@/backend/services/telegram-notifications.service': {},
  });
  assert.equal((await controller.receiveTelegramUpdate(new Request('https://fixture.test', { method: 'POST', body: '{}' }))).status, 401);
  const invalid = { update_id: 1, message: { from: { id: 111 }, chat: { id: 222, type: 'private' }, message_id: 1, text: 'Answer' } };
  assert.equal((await controller.receiveTelegramUpdate(new Request('https://fixture.test', { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'fixture' }, body: JSON.stringify(invalid) }))).status, 400);
  assert.equal(calls, 0);
});

test('successful Telegram linking sends confirmation followed by the club welcome message', async () => {
  const messages = [];
  const controller = load('backend/controllers/telegram.controller.ts', {
    'next/server': { NextResponse: { json: (data) => ({ data, status: 200 }) } },
    '@/backend/http/api-response': { failure: (message, status) => ({ message, status }) },
    '@/backend/http/auth-guard': {}, ...dbOverrides(null),
    [envKey]: { serverEnv: {}, isValidTelegramSecret: (value) => value === 'fixture' },
    '@/backend/services/telegram-submission.service': { beginTelegramSubmission: async () => ({}) },
    '@/backend/services/telegram-link.service': { linkTelegramAccount: async () => ({ userId: 'alice' }) },
    '@/backend/services/telegram-notifications.service': {
      sendTelegramMessage: async (_chatId, message) => { messages.push(message); return { ok: true }; },
      scheduleTelegramDelivery: () => {},
    },
  });
  const update = {
    update_id: 7,
    message: { from: { id: 111 }, chat: { id: 111, type: 'private' }, message_id: 8, text: '/start link_fixture' },
  };
  const result = await controller.receiveTelegramUpdate(new Request('https://fixture.test', {
    method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'fixture' }, body: JSON.stringify(update),
  }));
  assert.equal(result.status, 200);
  assert.equal(messages.length, 2);
  assert.match(messages[0], /Telegram привязан/);
  assert.equal(messages[1], [
    'Твой помощник в клубе inCruises.',
    '',
    'Пошаговая программа запуска на 14 дней: узнай, как путешествовать больше и дешевле, собирай мили за задания и капитанские звёзды за приглашённых друзей.',
    '',
    'Получи гарантированный бонус 100 $',
  ].join('\n'));
});

test('company voice preparation binds a short opaque bot link to the member and stores only the token hash', async () => {
  const db = database({ users: { data: { id: 'alice', role: 'member', telegram_id: '111' } } });
  db.rpc = async (name, args) => { assert.equal(name, 'tg_company_voice_error'); assert.deepEqual(args, { p_user_id: 'alice', p_task_id: 'task' }); return { data: null }; };
  const service = load('backend/services/telegram-submission.service.ts', { ...dbOverrides(db), [envKey]: { serverEnv: { telegramBotUsername: '@fixture_bot', telegramBotToken: 'fixture' } } });
  const result = await service.prepareCompanyVoice('alice', 'task');
  const token = new URL(result.url).searchParams.get('start');
  assert.match(token, /^company_voice_[A-Za-z0-9_-]{32}$/); assert.ok(token.length <= 64);
  const input = db.calls.find(call => call.table === 'telegram_submission_sessions').ops.find(([op]) => op === 'insert')[1];
  assert.equal(input.token_hash, service.telegramTokenHash(token.slice(14)));
  assert.equal(input.purpose, 'company-voice'); assert.equal(input.user_id, 'alice'); assert.equal(input.telegram_id, '111');
  assert.ok(!db.calls.some(call => call.table === 'submissions'));
});

test('webhook selects company voice mode and processes an actual voice without treating it as text', async () => {
  const messages = [], received = []; let deliveries = 0;
  const controller = load('backend/controllers/telegram.controller.ts', {
    'next/server': { NextResponse: { json: data => ({ data, status: 200 }) } },
    '@/backend/http/api-response': { failure: (message, status) => ({ message, status }) },
    ...dbOverrides(null), [envKey]: { serverEnv: {}, isValidTelegramSecret: value => value === 'fixture' },
    '@/backend/services/telegram-submission.service': {
      beginTelegramSubmission: async token => { assert.equal(token, 'fixture'); return { ready: true, purpose: 'company-voice' }; },
      attachTelegramSubmission: async input => { received.push(input); return { data: { id: 'existing-reward' }, purpose: 'company-voice' }; },
    },
    '@/backend/services/telegram-link.service': {},
    '@/backend/services/telegram-notifications.service': { sendTelegramMessage: async (_id, message) => { messages.push(message); return { ok: true }; }, scheduleTelegramDelivery: () => deliveries++ },
  });
  const send = message => controller.receiveTelegramUpdate(new Request('https://fixture.test', { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'fixture' }, body: JSON.stringify({ update_id: 90, message: { from: { id: 111 }, chat: { id: 111, type: 'private' }, message_id: 91, ...message } }) }));
  assert.equal((await send({ text: '/start company_voice_fixture' })).status, 200);
  assert.match(messages[0], /микрофон/); assert.equal(deliveries, 0);
  assert.equal((await send({ voice: { file_id: 'voice-file', duration: 45 } })).status, 200);
  assert.equal(received[0].mediaType, 'voice'); assert.equal(received[0].telegramFileId, 'voice-file'); assert.equal(received[0].answerText, '');
  assert.equal(deliveries, 1); assert.match(messages[1], /очередь доставки/);
});

test('company voice delivery rechecks ancestor access, retries failed copying with file_id, and never downloads audio', async () => {
  for (const revoked of [false, true]) {
    const db = database({ users: { data: { id: 'mentor', role: 'admin', team_id: 'team', telegram_id: '999' } },
      submissions: { data: { company_voice_file_id: 'voice-file', company_voice_chat_id: '111', company_voice_message_id: 8, users: { name: 'Alice' } } },
    });
    let claimed = false, checks = 0;
    db.rpc = async name => name === 'tg_can_receive_company_voice' ? { data: !revoked || ++checks === 1 } : { data: claimed ? [] : (claimed = true, [{ id: 'job', kind: 'company-voice', recipient_id: 'mentor', submission_id: 's', attempts: 1, lock_token: 'lock' }]) };
    const requests = [], original = global.fetch;
    global.fetch = async (url, init) => { requests.push({ url, body: JSON.parse(init.body) }); return { ok: !url.endsWith('/copyMessage'), status: 200, json: async () => ({ ok: !url.endsWith('/copyMessage') }) }; };
    try {
      const service = load('backend/services/telegram-notifications.service.ts', { ...dbOverrides(db), 'next/server': { after: () => {} }, [envKey]: { serverEnv: { telegramBotToken: 'fixture' } } });
      const result = await service.deliverTelegramNotifications();
      if (revoked) { assert.equal(result.delivered, 0); assert.equal(requests.length, 1); }
      else { assert.equal(result.delivered, 1); assert.deepEqual(requests.map(item => item.url.split('/').at(-1)), ['sendMessage','copyMessage','sendVoice']); assert.equal(requests[2].body.voice, 'voice-file'); }
    } finally { global.fetch = original; }
  }
});

test('captain bot automatically displays the exact cruise message before requesting one screenshot', async () => {
  const messages = []; let preparedToken, deliveries = 0;
  const summary = 'Привет! Я прошёл(ла) тренировку «Капитан ищет свой круиз» 🚢\nВыбрал(а) направление: Европа\nСкриншот прикрепляю 📸';
  const controller = load('backend/controllers/telegram.controller.ts', {
    'next/server': { NextResponse: { json: data => ({ data, status: 200 }) } },
    '@/backend/http/api-response': { failure: (message, status) => ({ message, status }) },
    ...dbOverrides(null), [envKey]: { serverEnv: {}, isValidTelegramSecret: value => value === 'fixture' },
    '@/backend/services/telegram-submission.service': {
      beginTelegramSubmission: async token => { preparedToken = token; return { ready: true, purpose: 'captain-screenshot', summary }; },
      attachTelegramSubmission: async input => { assert.equal(input.mediaType, 'photo'); assert.equal(input.telegramFileId, 'screenshot-id'); return { data: { id: 'existing-reward' }, purpose: 'captain-screenshot' }; },
    },
    '@/backend/services/telegram-link.service': {},
    '@/backend/services/telegram-notifications.service': { sendTelegramMessage: async (_id, text) => { messages.push(text); return { ok: true }; }, scheduleTelegramDelivery: () => deliveries++ },
  });
  const send = message => controller.receiveTelegramUpdate(new Request('https://fixture.test', { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'fixture' }, body: JSON.stringify({ update_id: 98, message: { from: { id: 111 }, chat: { id: 111, type: 'private' }, message_id: 99, ...message } }) }));
  assert.equal((await send({ text: '/start captain_fixture' })).status, 200);
  assert.equal(preparedToken, 'fixture'); assert.equal(messages[0], summary); assert.match(messages[1], /копировать.*не нужно/); assert.equal(deliveries, 0);
  assert.equal((await send({ photo: [{ file_id: 'small' }, { file_id: 'screenshot-id' }] })).status, 200);
  assert.equal(deliveries, 1); assert.match(messages[2], /всего 20/);
});

test('captain delivery sends stored text first, then screenshot and rechecks the current branch', async () => {
  for (const revoked of [false, true]) {
    const summary = 'Привет! Я прошёл(ла) тренировку «Капитан ищет свой круиз» 🚢\nВыбрал(а) направление: Европа';
    const db = database({ users: { data: { id: 'mentor', role: 'admin', team_id: 'team', telegram_id: '999' } }, ready_program_attachments: { data: { summary, telegram_file_id: 'photo-id', telegram_chat_id: '111', telegram_message_id: 8 } } });
    let claimed = false, checks = 0;
    db.rpc = async name => name === 'tg_can_receive_captain_screenshot' ? { data: !revoked || ++checks === 1 } : { data: claimed ? [] : (claimed = true, [{ id: 'job', kind: 'captain-screenshot', recipient_id: 'mentor', submission_id: 's', attempts: 1, lock_token: 'lock' }]) };
    const requests = [], original = global.fetch;
    global.fetch = async (url, init) => { requests.push({ url, body: JSON.parse(init.body) }); return { ok: !url.endsWith('/copyMessage'), status: 200, json: async () => ({ ok: !url.endsWith('/copyMessage') }) }; };
    try {
      const service = load('backend/services/telegram-notifications.service.ts', { ...dbOverrides(db), 'next/server': { after: () => {} }, [envKey]: { serverEnv: { telegramBotToken: 'fixture' } } });
      const result = await service.deliverTelegramNotifications();
      assert.equal(requests[0].body.text, summary);
      if (revoked) { assert.equal(result.delivered, 0); assert.equal(requests.length, 1); }
      else { assert.equal(result.delivered, 1); assert.deepEqual(requests.map(item => item.url.split('/').at(-1)), ['sendMessage','copyMessage','sendPhoto']); assert.equal(requests[2].body.photo, 'photo-id'); }
    } finally { global.fetch = original; }
  }
});

test('a person who blocked the bot: the notification is cancelled, not retried every hour', async () => {
  const cases = [
    { name: 'blocked', status: 403, description: 'Forbidden: bot was blocked by the user', cancelled: true },
    { name: 'deleted account', status: 403, description: 'Forbidden: user is deactivated', cancelled: true },
    { name: 'chat gone', status: 400, description: 'Bad Request: chat not found', cancelled: true },
    { name: 'Telegram busy', status: 429, description: 'Too Many Requests: retry after 1', cancelled: false },
    { name: 'other bad request', status: 400, description: 'Bad Request: message is too long', cancelled: false },
  ];
  for (const scenario of cases) {
    const db = database({ users: { data: { id: 'alice', role: 'member', team_id: 'team', telegram_id: '111' } } });
    let claimed = false; const rpcs = [];
    db.rpc = async (name, args) => {
      rpcs.push([name, args]);
      if (name === 'tg_claim_notification') return { data: claimed ? [] : (claimed = true, [{ id: 'job', kind: 'miles-recount', recipient_id: 'alice', payload: { title: 'Task', from: 5, to: 3 }, attempts: 3, lock_token: 'lock' }]) };
      return { data: null, error: null };
    };
    const original = global.fetch, originalTimeout = global.setTimeout;
    global.fetch = async () => ({ ok: false, status: scenario.status, json: async () => ({ ok: false, description: scenario.description, parameters: { retry_after: 1 } }) });
    global.setTimeout = (callback) => originalTimeout(callback, 0);
    try {
      const service = load('backend/services/telegram-notifications.service.ts', { ...dbOverrides(db), 'next/server': { after: () => {} }, [envKey]: { serverEnv: { telegramBotToken: 'fixture' } } });
      const result = await service.deliverTelegramNotifications();
      assert.equal(result.delivered, 0, scenario.name);
      const patch = db.calls.filter(({ table }) => table === 'telegram_notification_jobs').map(({ ops }) => ops.find(([op]) => op === 'update')[1]).at(-1);
      assert.equal(Boolean(patch.cancelled_at), scenario.cancelled, scenario.name + ': cancelled');
      assert.equal(Boolean(patch.available_at), !scenario.cancelled, scenario.name + ': retried later');
      assert.equal(patch.last_error, scenario.description, scenario.name + ': the reason is kept');
      assert.deepEqual(rpcs.find(([name]) => name === 'app_cancel_stale_telegram_jobs'), ['app_cancel_stale_telegram_jobs', { p_days: 7 }], 'every run cancels week-old notifications');
    } finally { global.fetch = original; global.setTimeout = originalTimeout; }
  }
});

test('a failing stale-notification cleanup never turns a delivery run into a failure', async () => {
  const db = database();
  db.rpc = async (name) => name === 'tg_claim_notification' ? { data: [] } : name === 'app_cancel_stale_telegram_jobs' ? { error: { code: 'XX000' } } : { data: null, error: null };
  const service = load('backend/services/telegram-notifications.service.ts', { ...dbOverrides(db), 'next/server': { after: () => {} }, [envKey]: { serverEnv: { telegramBotToken: 'fixture' } } });
  assert.deepEqual(await service.deliverTelegramNotifications(), { delivered: 0, failed: 0 });
});

test('Telegram refusals that name the chat itself are final; copying is never judged by them', () => {
  const service = load('backend/services/telegram-notifications.service.ts', { ...dbOverrides(null), 'next/server': { after: () => {} }, [envKey]: { serverEnv: {} } });
  assert.equal(service.unreachableChat(403, 'Forbidden: bot was blocked by the user'), true);
  assert.equal(service.unreachableChat(400, 'Bad Request: chat not found'), true);
  assert.equal(service.unreachableChat(400, 'Bad Request: message text is empty'), false);
  assert.equal(service.unreachableChat(429, 'Too Many Requests'), false);
  assert.equal(service.unreachableChat(502, 'Bad Gateway'), false);
  const source = fs.readFileSync(path.resolve(__dirname, '..', 'backend/services/telegram-notifications.service.ts'), 'utf8');
  const copy = source.slice(source.indexOf('export async function copyTelegramMessage'), source.indexOf('type NotificationJob'));
  assert.doesNotMatch(copy, /unreachable/, 'a copyMessage refusal may be about the source chat, so it is retried');
});
