// Every API route answers clearly when something breaks unexpectedly and leaves the reason in the journal
// (backend/http/route.ts). Before, a thrown error gave an empty 500 and the journal had no useful line.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./helpers/load-ts.cjs');

const root = path.join(__dirname, '..');
const METHODS = 'GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS';
const routeFiles = [];
(function walk(dir) {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const file = `${dir}/${entry.name}`;
    if (entry.isDirectory()) walk(file); else if (entry.name === 'route.ts') routeFiles.push(file);
  }
})('app/api');

function captureErrors(run) {
  const lines = []; const original = console.error;
  console.error = (...args) => lines.push(args);
  return Promise.resolve().then(run).finally(() => { console.error = original; }).then((value) => ({ value, lines }));
}

test('no API route is left without the safety wrapper', () => {
  assert.ok(routeFiles.length >= 84, `found ${routeFiles.length} routes`);
  for (const file of routeFiles) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    assert.doesNotMatch(source, new RegExp(`^export (async )?function (${METHODS})\\b`, 'm'), `${file}: a method outside route()`);
    const exported = [...source.matchAll(new RegExp(`^export const (${METHODS}) = (.*)$`, 'gm'))];
    assert.ok(exported.length, `${file}: no method found`);
    for (const [, method, value] of exported) assert.match(value, /^route\(/, `${file}: ${method} is not wrapped`);
  }
});

test('an unexpected error: a clear 500 for the person, the reason in the journal without personal data', async () => {
  const { route, UNEXPECTED_ERROR_MESSAGE } = loadTs('backend/http/route.ts');
  const handler = route(async () => {
    const error = new Error('duplicate key value violates unique constraint: Key (email)=(ivan.petrov@mail.ru) exists, phone +7 701 123 45 67');
    error.code = '23505';
    throw error;
  });
  const { value: response, lines } = await captureErrors(() => handler(new Request('https://prokachka.kz/api/users/abc?token=secret', { method: 'POST' })));
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { ok: false, message: UNEXPECTED_ERROR_MESSAGE });
  assert.equal(lines.length, 1);
  const [title, details] = lines[0];
  assert.equal(title, 'API unexpected error');
  assert.equal(details.method, 'POST');
  assert.equal(details.path, '/api/users/abc', 'the address is logged without its query');
  assert.equal(details.code, '23505');
  assert.match(details.message, /duplicate key value/);
  assert.doesNotMatch(JSON.stringify(details), /ivan\.petrov|701 123|secret/);
  assert.ok(details.where.length > 0 && details.where.every((line) => !line.includes('node_modules')), 'where in our code it broke');
});

test('known errors keep their own answer; a normal answer and the address parameters pass through', async () => {
  // One copy of each error class, as on the site.
  const unavailable = loadTs('backend/http/service-unavailable.ts');
  const body = loadTs('backend/http/request-body.ts', { '@/backend/http/service-unavailable': unavailable });
  const { route } = loadTs('backend/http/route.ts', { '@/backend/http/service-unavailable': unavailable, '@/backend/http/request-body': body });
  const { ServiceUnavailableError, SERVICE_UNAVAILABLE_MESSAGE } = unavailable;
  const { RequestBodyError } = body;
  const request = () => new Request('https://prokachka.kz/api/x', { method: 'POST' });
  const { value: down, lines } = await captureErrors(() => route(async () => { throw new ServiceUnavailableError(); })(request()));
  assert.equal(down.status, 503);
  assert.equal((await down.json()).message, SERVICE_UNAVAILABLE_MESSAGE);
  assert.ok(lines.every(([title]) => title !== 'API unexpected error'), 'a database outage is not logged as a code error');
  const big = await route(async () => { throw new RequestBodyError('Запрос слишком большой.', 413); })(request());
  assert.equal(big.status, 413);
  assert.equal((await big.json()).message, 'Запрос слишком большой.');
  const seen = [];
  const passed = await route(async (req, context) => { seen.push((await context.params).id); return Response.json({ ok: true }, { status: 201 }); })(request(), { params: Promise.resolve({ id: 'step-1' }) });
  assert.equal(passed.status, 201);
  assert.deepEqual(seen, ['step-1']);
  const { value: odd } = await captureErrors(() => route(() => { throw 'not an Error'; })(request()));
  assert.equal(odd.status, 500);
});

test('a real route: a controller that throws gives the clear answer', async () => {
  const { GET } = loadTs('app/api/programs/history/route.ts', {
    '@/backend/controllers/programs.controller': { listProgramHistory: async () => { throw new TypeError("Cannot read properties of undefined (reading 'id')"); } },
  });
  const { value: response, lines } = await captureErrors(() => GET(new Request('https://prokachka.kz/api/programs/history?packed=1')));
  assert.equal(response.status, 500);
  assert.equal((await response.json()).ok, false);
  assert.equal(lines[0][1].path, '/api/programs/history');
  assert.equal(lines[0][1].name, 'TypeError');
});
