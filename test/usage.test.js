import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { normalize, aggregate, dashboard, validDate } from '../src/usage.js';

const row = (overrides = {}) => ({ date: '2026-10-01', service: 'auth-api', region: 'ap-south-1', requests: 100, errors: 1, p95_ms: 80, cost_usd: 10, ...overrides });
const params = values => new URLSearchParams(values);

test('deduplicates canonical identities and does not mutate the source', () => {
  const source = [row(), row({ service: ' Auth-API ' })];
  const before = structuredClone(source), result = normalize(source);
  assert.equal(result.rows.length, 1);
  assert.equal(result.duplicates, 1);
  assert.deepEqual(result.services, ['auth-api']);
  assert.equal(aggregate(result.rows).requests, 100);
  assert.deepEqual(source, before);
});

test('quarantines conflicting records regardless of input order', () => {
  const conflict = [row(), row({ service: 'Auth-API', requests: 500 }), row({ date: '2026-10-02' })];
  const forward = normalize(conflict), reverse = normalize([...conflict].reverse());
  assert.deepEqual(forward.rows, reverse.rows);
  assert.equal(forward.rows.length, 1);
  assert.equal(forward.conflicts, 2);
  assert.equal(dashboard(forward).summary.coverage.observed, 1);
  assert.equal(dashboard(forward).quality.missingDays, 1);
});

test('missing latency and negative cost stay unknown while traffic survives', () => {
  const result = normalize([row({ cost_usd: -20, p95_ms: null })]);
  assert.equal(result.rows[0].cost_usd, null);
  const totals = aggregate(result.rows);
  assert.equal(totals.cost, null);
  assert.equal(totals.worstP95, null);
  assert.equal(totals.requests, 100);
  assert.equal(totals.missingCost, 1);
  assert.equal(totals.missingLatency, 1);
});

test('error rate is request-weighted, not an average of percentages', () => {
  const result = aggregate(normalize([row({ requests: 10, errors: 5 }), row({ date: '2026-10-02', requests: 990, errors: 5 })]).rows);
  assert.equal(result.errorRate, 0.01);
  assert.equal(result.errors, 10);
});

test('invalid metric types and impossible counts do not contaminate denominators', () => {
  const result = aggregate(normalize([row({ requests: '100' }), row({ date: '2026-10-02', errors: 101 }), row({ date: '2026-10-03', requests: 1000, errors: 10 })]).rows);
  assert.equal(result.requests, 1100);
  assert.equal(result.errors, 10);
  assert.equal(result.errorRate, 0.01);
  assert.equal(result.missingErrors, 2);
});

test('zero traffic does not produce NaN, Infinity, or a fabricated success rate', () => {
  const result = aggregate(normalize([row({ requests: 0, errors: 0, cost_usd: 0, p95_ms: 0 })]).rows);
  assert.equal(result.requests, 0);
  assert.equal(result.cost, 0);
  assert.equal(result.errorRate, null);
});

test('invalid dates are rejected, including rolled-over calendar dates', () => {
  for (const value of ['2026-02-30', '2026-13-01', '10/01/2026', '', null]) assert.equal(validDate(value), false);
  assert.equal(validDate('2024-02-29'), true);
  const result = normalize([row(), row({ date: '2026-02-30' })]);
  assert.equal(result.rows.length, 1);
  assert.throws(() => normalize([]), /no valid/);
});

test('date range is inclusive, filters intersect, and absent days stay null', () => {
  const result = normalize([row(), row({ date: '2026-10-03' }), row({ service: 'search' })]);
  const view = dashboard(result, params({ service: 'auth-api', q: 'AUTH', from: '2026-10-02', to: '2026-10-03' }));
  assert.equal(view.series.length, 2);
  assert.equal(view.series[0].requests, null);
  assert.equal(view.series[1].requests, 100);
  assert.equal(view.summary.requests, 100);
  assert.deepEqual(view.summary.coverage, { observed: 1, expected: 2 });
  assert.equal(dashboard(result, params({ q: 'not-present' })).summary.requests, null);
  assert.equal(dashboard(result, params({ q: 'not-present' })).services.length, 0);
});

test('bad filters fail with a useful error', () => {
  const result = normalize([row(), row({ date: '2026-10-03' })]);
  for (const values of [{ service: 'unknown' }, { from: '2026-09-30' }, { from: '2026-10-03', to: '2026-10-01' }, { from: 'yesterday' }, { typo: 'search' }]) assert.throws(() => dashboard(result, params(values)));
});

test('worsening signal requires both magnitude and complete comparison windows', () => {
  const records = Array.from({ length: 14 }, (_, index) => row({ date: `2026-10-${String(index + 1).padStart(2, '0')}`, requests: 1000, errors: index < 7 ? 5 : 20 }));
  const result = normalize(records);
  const view = dashboard(result);
  assert.equal(view.insights.length, 1);
  assert.equal(view.insights[0].recentRate, 0.02);
  assert.equal(view.insights[0].priorRate, 0.005);
  assert.equal(dashboard(result, params({ from: '2026-10-02' })).insights.length, 0);
  assert.equal(dashboard(normalize(records.filter((_, index) => index !== 3))).services[0].status, 'limited');
  assert.equal(dashboard(normalize(records.map(record => ({ ...record, errors: 5 })))).services[0].status, 'steady');
});

test('actual supplied fixture reconciles and highlights search', async () => {
  const raw = JSON.parse(await readFile(new URL('../data/service-usage.json', import.meta.url), 'utf8'));
  const result = normalize(raw), view = dashboard(result);
  assert.equal(raw.length, 241);
  assert.equal(result.rows.length, 238);
  assert.equal(result.services.length, 8);
  assert.equal(view.summary.requests, 44133921);
  assert.equal(view.summary.errors, 167073);
  assert.equal(view.summary.cost, 16616.27);
  assert.deepEqual(view.summary.coverage, { observed: 238, expected: 240 });
  assert.equal(view.summary.missingCost, 1);
  assert.equal(view.summary.missingLatency, 2);
  assert.deepEqual(view.insights.map(item => item.service), ['search']);
  assert.equal(view.services.find(item => item.service === 'payments-api').status, 'limited');
  const gap = dashboard(result, params({ service: 'web-gateway', from: '2026-10-19', to: '2026-10-19' }));
  assert.equal(gap.summary.requests, null);
  assert.equal(gap.series[0].cost, null);
});

test('an exact 0.5 percentage-point and 50% rise meets the documented alert threshold', () => {
  const records = Array.from({ length: 14 }, (_, i) => row({ date: `2026-10-${String(i + 1).padStart(2, '0')}`, requests: 1000, errors: i < 7 ? 10 : 15 }));
  assert.equal(dashboard(normalize(records)).services[0].status, 'investigate');
  const justBelow = records.map((record, i) => ({ ...record, requests: 100000, errors: i < 7 ? 1000 : 1499 }));
  assert.equal(dashboard(normalize(justBelow)).services[0].status, 'steady');
});

test('record identities cannot collide when service or region names contain separators', () => {
  const result = normalize([row({ service: 'a|b', region: 'c' }), row({ service: 'a', region: 'b|c', requests: 200 })]);
  assert.equal(result.rows.length, 2);
  assert.equal(result.conflicts, 0);
  assert.equal(aggregate(result.rows).requests, 300);
});
