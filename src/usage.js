const DAY = 86400000;
const fields = ['requests', 'errors', 'p95_ms', 'cost_usd'];
export function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
export function daysBetween(from, to) {
  return Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1;
}
function shift(date, days) {
  return new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
}
const finite = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const identity = row => JSON.stringify([row.date, row.service, row.region]);
const ratio = (a, b) => b > 0 ? a / b : null;
const sum = (rows, field) => rows.reduce((total, row) => total + (row[field] ?? 0), 0);
// Rates are fractions in [0, 1]; tolerate only floating-point rounding at inclusive boundaries.
const atLeast = (value, threshold) => value >= threshold || Math.abs(value - threshold) <= Number.EPSILON;

export function normalize(raw) {
  if (!Array.isArray(raw)) throw new Error('Dataset must be an array');
  const issues = [], groups = new Map(), services = new Set();
  let duplicates = 0, conflicts = 0;
  raw.forEach((source, index) => {
    const report = (kind, message, row = source) => issues.push({ kind, message, date: row?.date ?? null, service: typeof row?.service === 'string' ? row.service.trim().toLowerCase() : null, sourceRow: index + 1 });
    if (!source || !validDate(source.date) || typeof source.service !== 'string' || !source.service.trim() || typeof source.region !== 'string' || !source.region.trim()) {
      report('invalid-row', 'Record excluded: invalid date, service, or region.'); return;
    }
    const row = { date: source.date, service: source.service.trim().toLowerCase(), region: source.region.trim().toLowerCase() };
    services.add(row.service);
    if (source.service !== row.service) report('normalized-name', `Service name normalized from “${source.service}” to “${row.service}”.`, row);
    for (const field of fields) {
      const integer = field === 'requests' || field === 'errors';
      row[field] = finite(source[field]) && (!integer || Number.isSafeInteger(source[field])) ? source[field] : null;
      if (row[field] === null) report('missing-value', `${field} is missing or invalid; excluded from that metric.`, row);
    }
    if (row.requests !== null && row.errors !== null && row.errors > row.requests) {
      row.errors = null; report('missing-value', 'Errors exceed requests; error count excluded.', row);
    }
    const key = identity(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  });
  const rows = [];
  for (const group of groups.values()) {
    const unique = [...new Map(group.map(row => [JSON.stringify(row), row])).values()];
    const row = group[0];
    duplicates += group.length - unique.length;
    if (group.length > unique.length) issues.push({ kind: 'duplicate', date: row.date, service: row.service, message: `${group.length - unique.length} identical duplicate removed.` });
    if (unique.length > 1) {
      conflicts += group.length;
      issues.push({ kind: 'conflict', date: row.date, service: row.service, message: `${group.length} conflicting records quarantined for ${row.service}, ${row.region}. No record chosen arbitrarily.` });
    } else rows.push(row);
  }
  rows.sort((a, b) => identity(a).localeCompare(identity(b)));
  const dates = [...groups.values()].flat().map(row => row.date).sort();
  if (!dates.length) throw new Error('Dataset has no valid dated records');
  return { rows, services: [...services].sort(), from: dates[0], to: dates.at(-1), issues, rawCount: raw.length, duplicates, conflicts };
}

export function aggregate(rows) {
  const traffic = rows.filter(row => row.requests !== null);
  const paired = rows.filter(row => row.requests !== null && row.errors !== null);
  const costs = rows.filter(row => row.cost_usd !== null);
  const latency = rows.map(row => row.p95_ms).filter(value => value !== null);
  return {
    requests: traffic.length ? sum(traffic, 'requests') : null,
    errors: paired.length ? sum(paired, 'errors') : null,
    errorRate: ratio(sum(paired, 'errors'), sum(paired, 'requests')),
    cost: costs.length ? Math.round(sum(costs, 'cost_usd') * 100) / 100 : null,
    worstP95: latency.length ? Math.max(...latency) : null,
    rows: rows.length,
    missingRequests: rows.length - traffic.length,
    missingErrors: rows.length - paired.length,
    missingCost: rows.length - costs.length,
    missingLatency: rows.length - latency.length
  };
}

export function dashboard(dataset, params = new URLSearchParams()) {
  for (const key of params.keys()) if (!['service', 'from', 'to', 'q'].includes(key)) throw new Error(`Unknown parameter: ${key}`);
  const from = params.get('from') || dataset.from, to = params.get('to') || dataset.to;
  if (!validDate(from) || !validDate(to) || from > to) throw new Error('Use a valid inclusive date range (YYYY-MM-DD), with start before end.');
  if (from < dataset.from || to > dataset.to) throw new Error(`Dates must be within ${dataset.from} and ${dataset.to}.`);
  const service = params.get('service') || '', q = (params.get('q') || '').trim().toLowerCase();
  if (service && !dataset.services.includes(service)) throw new Error('Unknown service.');
  const selected = dataset.services.filter(name => (!service || name === service) && name.includes(q));
  const rows = dataset.rows.filter(row => selected.includes(row.service) && row.date >= from && row.date <= to);
  const dayCount = daysBetween(from, to);
  const coverage = (subset, expected) => ({ observed: new Set(subset.map(row => `${row.date}|${row.service}`)).size, expected });
  const recentStart = shift(to, -6), priorStart = shift(to, -13), priorEnd = shift(to, -7);
  const services = selected.map(name => {
    const subset = rows.filter(row => row.service === name);
    const recent = subset.filter(row => row.date >= recentStart);
    const prior = subset.filter(row => row.date >= priorStart && row.date <= priorEnd);
    const recentMetric = aggregate(recent), priorMetric = aggregate(prior);
    const comparable = from <= priorStart && new Set(recent.map(row => row.date)).size === 7 && new Set(prior.map(row => row.date)).size === 7 && recentMetric.missingErrors === 0 && priorMetric.missingErrors === 0 && recentMetric.errorRate !== null && priorMetric.errorRate !== null;
    const delta = comparable ? recentMetric.errorRate - priorMetric.errorRate : null;
    const worsening = delta !== null && atLeast(delta, 0.005) && atLeast(recentMetric.errorRate, priorMetric.errorRate * 1.5);
    return { service: name, ...aggregate(subset), coverage: coverage(subset, dayCount), recentRate: comparable ? recentMetric.errorRate : null, priorRate: comparable ? priorMetric.errorRate : null, delta, status: worsening ? 'investigate' : delta === null ? 'limited' : 'steady' };
  }).sort((a, b) => (b.delta ?? -Infinity) - (a.delta ?? -Infinity) || a.service.localeCompare(b.service));
  const series = Array.from({ length: dayCount }, (_, i) => {
    const date = shift(from, i), subset = rows.filter(row => row.date === date);
    return { date, ...aggregate(subset), coverage: coverage(subset, selected.length) };
  });
  const issues = dataset.issues.filter(issue => (!issue.date || issue.date >= from && issue.date <= to) && (!issue.service || selected.includes(issue.service)));
  const missing = [];
  for (const name of selected) for (const point of series) {
    if (!rows.some(row => row.service === name && row.date === point.date)) missing.push({ kind: 'missing-day', service: name, date: point.date, message: 'No usable service-day record. Left missing, never filled with zero.' });
  }
  return {
    meta: { services: dataset.services, from: dataset.from, to: dataset.to, source: 'service-usage.json', rawRecords: dataset.rawCount, usableRecords: dataset.rows.length },
    filters: { from, to, service, q },
    summary: { ...aggregate(rows), coverage: coverage(rows, selected.length * dayCount), serviceCount: selected.length },
    services, series,
    comparison: { recentStart, recentEnd: to, priorStart, priorEnd, minimumDays: 14, rule: 'Investigate when the last 7 days’ request-weighted error rate rises by at least 0.5 percentage points and 50% relative to the preceding 7 days. Both weeks must have complete data.' },
    insights: services.filter(row => row.status === 'investigate'),
    quality: { issues: [...issues, ...missing], missingDays: missing.length }
  };
}
