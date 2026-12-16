// One games registry (shared/domain/game-registry.ts): the site, the server, the mentor's catalog and the database
// agree on the same games, and the participant's first page does not carry the games' code.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./helpers/load-ts.cjs');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const registry = loadTs('shared/domain/game-registry.ts');
const sorted = (list) => [...list].sort();
const migrations = fs.readdirSync(path.join(root, 'supabase')).filter((file) => /^\d+-.*\.sql$/.test(file)).sort();
// The newest migration that defines something: later ones replace earlier ones.
const latest = (pattern) => { const file = migrations.filter((name) => pattern.test(read(`supabase/${name}`))).at(-1); assert.ok(file, String(pattern)); return read(`supabase/${file}`); };

test('the registry lists every game once, and the database accepts exactly these keys', () => {
  assert.equal(new Set(registry.GAME_KINDS).size, registry.GAME_KINDS.length, 'no key twice');
  const sql = latest(/add constraint tasks_interactive_kind_check/);
  const list = /add constraint tasks_interactive_kind_check\s+check \(interactive_kind is null or interactive_kind in \(([^)]*)\)\)/.exec(sql);
  assert.ok(list, 'the constraint is found');
  assert.deepEqual(sorted(list[1].split(',').map((key) => key.trim().replace(/'/g, ''))), sorted(registry.GAME_KINDS));
  assert.deepEqual(registry.PROGRAM_GAME_KEYS.filter(registry.isObjectionTrainerKind), [...registry.OBJECTION_TRAINER_KINDS]);
  assert.deepEqual(registry.PROGRAM_GAME_KEYS.filter(registry.isCabinetTrainerKind), [...registry.CABINET_TRAINER_KINDS]);
  assert.equal(registry.isTaskInteractiveKind('kaverznye'), true);
  assert.equal(registry.isTaskInteractiveKind('toString'), false);
  assert.equal(registry.isTaskInteractiveKind(undefined), false);
});

test('every game has its rules in the database: steps and the reward the catalog shows', () => {
  const spec = Object.fromEntries([...latest(/create or replace function public\.app_ready_program_spec/)
    .matchAll(/when '([a-z0-9-]+)' then '(\{[^']*\})'::jsonb/g)].map(([, kind, json]) => [kind, JSON.parse(json)]));
  // The survey has no right answers or steps: it is saved by its own function.
  assert.deepEqual(sorted(Object.keys(spec)), sorted(registry.GAME_KINDS.filter((kind) => kind !== 'heart-survey')));
  for (const game of loadTs('shared/domain/program-games.ts').PROGRAM_GAMES) assert.equal(spec[game.kind].reward, game.reward, game.kind);
  // The trainer service calls app_<key> for each objection trainer.
  for (const kind of registry.OBJECTION_TRAINER_KINDS) {
    assert.ok(migrations.some((name) => read(`supabase/${name}`).includes(`function public.app_${kind}(`)), `app_${kind} exists`);
  }
});

test('the mentor catalog, the ready games and the trainers follow the registry', () => {
  assert.deepEqual(loadTs('shared/domain/program-games.ts').PROGRAM_GAMES.map((game) => game.kind), [...registry.PROGRAM_GAME_KEYS]);
  assert.deepEqual(loadTs('shared/domain/ready-programs.ts').READY_PROGRAMS.map((program) => program.key), [...registry.READY_PROGRAM_KEYS]);
  const trainers = loadTs('shared/domain/objection-trainers.ts').OBJECTION_TRAINERS;
  assert.deepEqual(Object.keys(trainers), [...registry.OBJECTION_TRAINER_KINDS]);
  for (const [kind, trainer] of Object.entries(trainers)) assert.equal(trainer.kind, kind);
  const cabinet = loadTs('backend/services/cabinet-trainer.service.ts').CABINET_TRAINERS;
  assert.deepEqual(cabinet, {
    'free-membership': { rpc: 'app_free_membership', missions: 7, questions: 5 },
    'marketing-director': { rpc: 'app_marketing_director', missions: 6, questions: 4 },
  });
});

test('every game has a screen that loads, and an unknown key shows nothing', async () => {
  const screens = loadTs('frontend/features/member/game-screens.tsx');
  assert.deepEqual(sorted(Object.keys(screens.GAME_SCREEN_LOADERS)), sorted(registry.GAME_KINDS));
  for (const [kind, load] of Object.entries(screens.GAME_SCREEN_LOADERS)) assert.equal(typeof await load(), 'function', kind);
  for (const [kind, load] of Object.entries(screens.ARCHIVE_MATERIAL_LOADERS)) assert.equal(typeof await load(), 'function', kind);
  assert.equal(typeof await screens.loadMaterialButton(), 'function');
  assert.equal(screens.GameScreen({ kind: 'old-game', taskId: 't' }), null);
  assert.equal(screens.hasArchiveMaterial('first-year'), true);
  assert.equal(screens.hasArchiveMaterial('dream-plan'), false);
});

test('only game-screens.tsx brings games into the participant page, and only on demand', () => {
  const dir = 'frontend/features/member';
  const screens = read(`${dir}/game-screens.tsx`);
  const lazy = new Set([...screens.matchAll(/import\("\.\/(\w+)"\)/g)].map((match) => match[1]));
  const trainerData = [...screens.matchAll(/import\("@\/shared\/domain\/([\w-]+)"\)/g)].map((match) => match[1]);
  assert.equal(trainerData.length, registry.OBJECTION_TRAINER_KINDS.length);
  assert.doesNotMatch(screens, /^import (?!type )[^\n]*from "(\.\/(?!TaskCard\.module\.css)|@\/shared\/domain\/(?!types"))/m, 'no game is imported up front');
  const games = new Set([...lazy, 'ObjectionTrainer', 'GameMaterial']);
  const statically = new RegExp(`^import (?!type )[^\\n]*from "(\\./(${[...games].join('|')})|@/shared/domain/(${trainerData.join('|')}|objection-trainers))"`, 'm');
  for (const file of fs.readdirSync(path.join(root, dir)).filter((name) => /\.tsx?$/.test(name))) {
    if (games.has(file.replace(/\.tsx?$/, '')) || file === 'game-screens.tsx' || /Game|Trainer|Survey|Material|Quiz/.test(file)) continue;
    assert.doesNotMatch(read(`${dir}/${file}`), statically, `${file} imports a game up front`);
  }
});
