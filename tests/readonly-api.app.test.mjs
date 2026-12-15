// Read-only API: onboarding links and goals (synthetic values only). Never writes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { buildHandler, config } from '../netlify/functions/readonly-api.mjs';

const require = createRequire(import.meta.url);
const { memoryStoreFactory } = require('../scripts/lib/memory-store');

const TOKEN = 'synthetic-readonly-token-aaaaaaaaaaaaaaaaaaaa';
const env = { READONLY_API_ENABLED: 'true', READONLY_API_TOKEN: TOKEN, READONLY_API_DATASETS: 'links,goals', SESSION_SECRET: 'synthetic-test-signing-secret-0123456789abcdef', PASSWORD_ADMIN: 'synthetic-global-admin-password-0123456789' };

async function seeded(failGets = false) {
  let armed = false;
  const factory = memoryStoreFactory({ failOn: (op) => armed && failGets && op.startsWith('get') });
  const st = factory('team-links');
  await st.setJSON('marketing_tasks', [{ id: 'l1', name: 'Synthetic weekly tasks', url: 'https://docs.example.test/a' }, { id: 'l2', name: 'Bad link', url: 'javascript:alert(1)' }]);
  await st.setJSON('seo_kpi', { 2026: [{ id: 'k1', name: 'Synthetic KPI', url: 'https://docs.example.test/k' }] });
  await st.setJSON('global_handbook', [{ id: 'h1', name: 'Synthetic Handbook', url: 'https://docs.example.test/h' }]);
  await st.setJSON('global_goals', { 2026: { yearGoal: '$1,000 synthetic', quarterGoal: '$250', monthlyGoals: [{ month: 'Jan', goal: '$80' }], brandGoals: [{ brand: 'SB', yearGoal: '1', quarterGoal: '2', monthlyGoal: '3' }], channelGoals: [], secretField: 'x' } });
  st.ops.length = 0;
  armed = true;
  return { open: (name) => factory(name), st };
}
const call = async (open, p, { token = TOKEN, e = env } = {}) => { const r = await buildHandler(open)(new Request('https://example.test/api/readonly/v1' + p, { headers: { authorization: 'Bearer ' + token } }), e); return { r, j: await r.json() }; };

test('mounted on the read-only path', () => assert.deepEqual(config.path, ['/api/readonly/v1', '/api/readonly/v1/*']));

test('links across teams with stable ids and https-only urls; filters', async () => {
  const { open, st } = await seeded();
  const { j } = await call(open, '/datasets/links');
  assert.deepEqual(j.data.map((x) => x.id), ['marketing:tasks:l1', 'marketing:tasks:l2', 'seo:kpi:2026:k1', 'global:handbook:h1']);
  assert.deepEqual(Object.keys(j.data[0]).sort(), ['id', 'name', 'team', 'type', 'url', 'year']);
  assert.equal(j.data[1].url, null, 'non-https links are not passed on');
  assert.deepEqual((await call(open, '/datasets/links?team=seo')).j.data.map((x) => x.id), ['seo:kpi:2026:k1']);
  assert.deepEqual((await call(open, '/datasets/links?type=handbook')).j.data.map((x) => x.id), ['global:handbook:h1']);
  assert.ok(st.ops.every((o) => o.startsWith('get')), 'reads only: ' + st.ops.join(','));
});

test('goals: allowlisted fields only', async () => {
  const { open } = await seeded();
  const { j } = await call(open, '/datasets/goals');
  assert.equal(j.data.length, 1);
  assert.deepEqual(Object.keys(j.data[0]).sort(), ['brand_goals', 'channel_goals', 'id', 'monthly_goals', 'quarter_goal', 'year', 'year_goal']);
  assert.deepEqual(j.data[0].brand_goals, [{ brand: 'SB', year_goal: '1', quarter_goal: '2', monthly_goal: '3' }]);
  assert.equal((await call(open, '/datasets/goals?year=2025')).j.status, 'empty');
});

test('storage failure is 503; maintenance closes the path; passwords are not credentials', async () => {
  const { open } = await seeded(true);
  const f = await call(open, '/datasets/links');
  assert.equal(f.r.status, 503); assert.equal(f.j.error.code, 'source_unavailable');
  const ok = await seeded();
  assert.equal((await call(ok.open, '/datasets/links', { e: { ...env, MAINTENANCE_MODE: '1' } })).r.status, 503);
  assert.equal((await call(ok.open, '/datasets/links', { token: env.PASSWORD_ADMIN })).r.status, 401);
  assert.equal((await call(ok.open, '/datasets/links', { e: { ...env, READONLY_API_TOKEN: env.PASSWORD_ADMIN }, token: env.PASSWORD_ADMIN })).j.error.code, 'reporting_misconfigured');
});

test('links and goals are off until READONLY_API_DATASETS names them; nothing is read while off', async () => {
  const { open, st } = await seeded();
  const off = { ...env, READONLY_API_DATASETS: '' };
  for (const p of ['/datasets/links', '/datasets/goals']) {
    const { r, j } = await call(open, p, { e: off });
    assert.equal(r.status, 403); assert.equal(j.error.code, 'dataset_disabled');
  }
  assert.equal(st.ops.length, 0, 'no storage read for a disabled dataset');
  const meta = (await call(open, '', { e: off })).j.data.datasets;
  assert.deepEqual(meta.map((d) => [d.name, d.enabled, d.opt_in]), [['links', false, true], ['goals', false, true]]);
  assert.equal((await call(open, '/datasets/links', { e: { ...env, READONLY_API_DATASETS: 'links' } })).r.status, 200);
  assert.equal((await call(open, '/datasets/goals', { e: { ...env, READONLY_API_DATASETS: 'links' } })).r.status, 403);
});
