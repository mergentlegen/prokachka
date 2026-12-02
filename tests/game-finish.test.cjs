// Every ready game of the programs: what the site sends on its last step and at the finish passes the server's checks.
// The bodies are made by the real site clients, so a step number the server refuses («Некорректные данные игры»)
// shows up here: «Финальный рейс уровня 1» sent step 12 at the finish while the server took only 0–11 (fixed 2026-12-02).
const test = require('node:test');
const assert = require('node:assert/strict');
const load = require('./helpers/load-ts.cjs');

const taskId = '88888888-8888-4888-8888-888888888888';
const sent = [];
const fakeClient = {
  request: async (_url, init) => { sent.push(JSON.parse(init.body)); return { attempt: {} }; },
  mapSubmission: (value) => value,
};
const client = (file) => load(`frontend/shared/api/${file}.ts`, { './client': fakeClient });
const answered = async () => ({ data: {} });
const controller = load('backend/controllers/ready-program-attempts.controller.ts', {
  '@/backend/http/current-user': { getCurrentUser: async () => ({ id: 'member', role: 'member' }) },
  '@/backend/services/telegram-submission.service': { prepareCompanyVoice: answered },
  '@/backend/services/captain-cruise.service': { captainCruiseAction: answered },
  '@/backend/services/count-your-dream.service': { countYourDreamAction: answered },
  '@/backend/services/dream-route.service': { dreamRouteAction: answered },
  '@/backend/services/first-year.service': { firstYearAction: answered },
  '@/backend/services/safety-watch.service': { safetyWatchAction: answered },
  '@/backend/services/participation-rules.service': { participationRulesAction: answered },
  '@/backend/services/final-voyage.service': { finalVoyageAction: answered },
  '@/backend/services/objection-trainer.service': { objectionTrainerAction: answered },
  // The cabinet trainers keep their real list of missions and questions; only the database call is replaced.
  '@/backend/services/cabinet-trainer.service': { ...load('backend/services/cabinet-trainer.service.ts', {
    '@/backend/infrastructure/supabase/admin-client': { getSupabaseAdmin: () => null } }), cabinetTrainerAction: answered },
  '@/backend/services/ready-programs.service': Object.fromEntries(['advanceReadyProgramAttempt', 'answerReadyProgramAttempt', 'completeReadyProgramAttempt',
    'restartReadyProgramQuizAttempt', 'saveCompanyStory', 'startReadyProgramAttempt'].map((name) => [name, answered])),
});
const post = (body) => controller.postReadyProgramAttempt(new Request(`http://localhost/api/ready-programs/${taskId}/attempt`, { method: 'POST', body: JSON.stringify(body) }), taskId);

async function passes(name, call) {
  sent.length = 0;
  await call();
  assert.equal(sent.length, 1, name);
  const response = await post(sent[0]);
  assert.equal(response.status, 200, `${name}: ${JSON.stringify(sent[0])} → ${JSON.stringify(await response.json())}`);
}

test('«Финальный рейс уровня 1»: the finish (step 12) is taken; a step past it and an answer at it are not', async () => {
  const { finalVoyageAction } = client('final-voyage-client');
  const { FINAL_VOYAGE_STEPS } = load('shared/domain/final-voyage.ts');
  const finish = FINAL_VOYAGE_STEPS.length;
  // FinalVoyageGame sends the step it stands on (attempt.step): 12 at the finish.
  await passes('the finish', () => finalVoyageAction(taskId, 'complete', finish));
  await passes('the last question', () => finalVoyageAction(taskId, 'answer', finish - 1, { answer: 0 }));
  await passes('the dream', () => finalVoyageAction(taskId, 'dream', 9, { what: 'Круиз', price: '$6 000', when: '2028' }));
  assert.equal((await post({ action: 'final-voyage', operation: 'complete', step: finish + 1 })).status, 400);
  assert.equal((await post({ action: 'final-voyage', operation: 'answer', step: finish, payload: { answer: 0 } })).status, 400);
});

test('the other games: their last saves and their finish pass the server checks', async () => {
  const { countDreamAction } = client('count-your-dream-client');
  const { dreamRouteAction } = client('dream-route-client');
  const { firstYearAction } = client('first-year-client');
  const { safetyWatchAction } = client('safety-watch-client');
  const { advanceReadyProgram, completeReadyProgram } = client('ready-program-client');
  await passes('«Посчитай мечту»: the last save', () => countDreamAction(taskId, 'save', 12));
  await passes('«Посчитай мечту»: the finish', () => countDreamAction(taskId, 'complete'));
  await passes('«Маршрут мечты»: the last save', () => dreamRouteAction(taskId, 'save', 11));
  await passes('«Маршрут мечты»: the finish', () => dreamRouteAction(taskId, 'complete'));
  await passes('«Мой первый год»: the last month', () => firstYearAction(taskId, 'save', 12, [0]));
  await passes('«Мой первый год»: the finish', () => firstYearAction(taskId, 'complete'));
  await passes('«Вахта безопасности»: the last deck', () => safetyWatchAction(taskId, 'save', 4, { answers: [0, 1, 2] }));
  await passes('«Вахта безопасности»: the finish', () => safetyWatchAction(taskId, 'complete'));
  await passes('«Мой план мечты»: the last month', () => advanceReadyProgram(taskId, 12));
  await passes('«Корабль»: after the last card', () => advanceReadyProgram(taskId, load('shared/domain/company-voyage.ts').COMPANY_CARDS.length));
  await passes('a ready program: the finish', () => completeReadyProgram(taskId));
});

test('the objection trainers and the cabinet trainers: the last round, the sorting round and the finish', async () => {
  const { trainerAction } = client('objection-trainer-client');
  for (const file of ['podumayu', 'dorogo', 'piramida', 'garantii', 'bally', 'deshevle', 'strah', 'vremya', 'semya', 'setevoy', 'nepoluchitsya', 'zarabotok', 'biznes', 'kompaniya', 'kaverznye']) {
    const trainer = Object.values(load(`shared/domain/${file}.ts`)).find((value) => value && value.kind === file && Array.isArray(value.rounds));
    assert.ok(trainer, file);
    const last = trainer.rounds.length - 1;
    if (trainer.rounds[last].kind !== 'sort') await passes(`${file}: the last round`, () => trainerAction(file, taskId, 'answer', last, { answer: 0 }));
    const sort = trainer.rounds[trainer.sortStep];
    if (sort && sort.kind === 'sort') await passes(`${file}: the sorting round`, () => trainerAction(file, taskId, 'mark', trainer.sortStep, { item: sort.phrases.length - 1, good: true }));
    await passes(`${file}: the finish`, () => trainerAction(file, taskId, 'complete', 0));
  }
  const { cabinetTrainerAction } = client('cabinet-trainer-client');
  for (const [kind, file] of [['free-membership', 'free-membership'], ['marketing-director', 'marketing-director']]) {
    const trainer = Object.values(load(`shared/domain/${file}.ts`)).find((value) => value && Array.isArray(value.missions) && Array.isArray(value.quiz));
    assert.ok(trainer, kind);
    await passes(`${kind}: the last mission`, () => cabinetTrainerAction(kind, taskId, 'save', trainer.missions.length, { answer: 0 }));
    await passes(`${kind}: the finish`, () => cabinetTrainerAction(kind, taskId, 'complete', 0, { answers: trainer.quiz.map((item) => item.right) }));
  }
});
