const $ = selector => document.querySelector(selector);
const esc = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const number = value => value === null ? '—' : new Intl.NumberFormat('en-US').format(value);
const compact = value => value === null ? '—' : new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(value);
const money = value => value === null ? '—' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(value);
const pct = value => value === null ? '—' : `${(value * 100).toFixed(2)}%`;
const dateLabel = (value, year = false) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`));
let data, metric = 'errorRate', controller, initialized = false, searchTimer, filterRevision = 0;

function formParams() {
  const result = new URLSearchParams();
  for (const [key, value] of new FormData($('#filters'))) if (String(value).trim()) result.set(key, String(value).trim());
  return result;
}

async function load(params = new URLSearchParams(location.search)) {
  clearTimeout(searchTimer);
  controller?.abort();
  const current = controller = new AbortController();
  const requestRevision = filterRevision;
  $('#error').hidden = true;
  $('#loading').hidden = false;
  $('#loading').textContent = initialized ? 'Updating your briefing…' : 'Preparing your briefing…';
  $('#dashboard').hidden = true;
  $('#main').setAttribute('aria-busy', 'true');
  try {
    const response = await fetch(`/api/usage?${params}`, { signal: current.signal });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `Request failed (${response.status}).`);
    if (current !== controller) return;
    data = result;
    if (!initialized) {
      $('#service').innerHTML = '<option value="">All services</option>' + data.meta.services.map(service => `<option value="${esc(service)}">${esc(service)}</option>`).join('');
      for (const id of ['from', 'to']) { $(`#${id}`).min = data.meta.from; $(`#${id}`).max = data.meta.to; }
      // A user may begin typing before the first response provides the default dates.
      for (const id of ['from', 'to']) if (!$(`#${id}`).value) $(`#${id}`).value = data.filters[id];
      initialized = true;
    }
    // Keep edits made while this request was in flight, including debounced search input.
    if (requestRevision === filterRevision) {
      for (const key of ['service', 'from', 'to']) $(`#${key}`).value = data.filters[key];
      $('#search').value = data.filters.q;
    }
    render();
    const clean = new URLSearchParams();
    if (data.filters.service) clean.set('service', data.filters.service);
    if (data.filters.from !== data.meta.from) clean.set('from', data.filters.from);
    if (data.filters.to !== data.meta.to) clean.set('to', data.filters.to);
    if (data.filters.q) clean.set('q', data.filters.q);
    const query = clean.toString();
    history.replaceState(null, '', location.pathname + (query ? `?${query}` : '') + location.hash);
    $('#dashboard').hidden = false;
  } catch (error) {
    if (current !== controller || error.name === 'AbortError') return;
    $('#error').innerHTML = `${esc(error.message)} <button class="button secondary" id="retry">Reset and retry</button>`;
    $('#retry').addEventListener('click', () => load(new URLSearchParams()));
    $('#error').hidden = false;
  } finally {
    if (current === controller) {
      $('#loading').hidden = true;
      $('#main').removeAttribute('aria-busy');
    }
  }
}

function render() {
  const { summary: s, filters: f } = data;
  $('#snapshot-date').textContent = dateLabel(data.meta.to, true);
  $('#nav-count').textContent = data.meta.services.length;
  $('#quality-count').textContent = data.quality.issues.length;
  $('#scope').textContent = `${s.serviceCount} ${s.serviceCount === 1 ? 'service' : 'services'} · ${dateLabel(f.from)} – ${dateLabel(f.to, true)} · Inclusive dates`;
  $('#coverage').textContent = `${s.coverage.observed} / ${s.coverage.expected} service-days available${s.coverage.observed < s.coverage.expected ? ' · Some data is missing' : ''}`;
  $('#requests').textContent = compact(s.requests);
  $('#requests').title = `${number(s.requests)} requests`;
  $('#requests-caption').textContent = s.requests === null ? 'No usable request data in this selection' : `${number(s.requests)} observed requests${s.missingRequests ? ` · ${s.missingRequests} missing values` : ''}`;
  $('#error-rate').textContent = pct(s.errorRate);
  $('#errors-caption').textContent = s.errors === null ? 'No comparable error and request data' : `${number(s.errors)} failed requests${s.missingErrors ? ` · ${s.missingErrors} incomplete rows excluded` : ''}`;
  $('#cost').textContent = money(s.cost);
  const costGaps = [s.missingCost ? `${s.missingCost} excluded cost ${s.missingCost === 1 ? 'value' : 'values'}` : '', data.quality.missingDays ? `${data.quality.missingDays} missing service-days` : ''].filter(Boolean).join(' · ');
  $('#cost-caption').textContent = s.cost === null ? 'No usable cost data in this selection' : costGaps ? `Partial total · ${costGaps}` : 'All selected service-days have recorded costs';
  renderInsight();
  renderChart();
  renderServices();
  $('#daily-body').innerHTML = data.series.map(row => `<tr><th scope="row">${esc(row.date)}</th><td>${number(row.requests)}</td><td>${pct(row.errorRate)}</td><td>${money(row.cost)}${row.missingCost ? ' *' : ''}</td><td>${row.coverage.observed} / ${row.coverage.expected}</td></tr>`).join('');
  $('#issues-heading').textContent = `Notes for this selection (${data.quality.issues.length})`;
  $('#issues-list').innerHTML = data.quality.issues.length ? data.quality.issues.map(issue => `<li>${esc(issue.message)}<small>${esc([issue.date, issue.service, issue.sourceRow ? `Source row ${issue.sourceRow}` : ''].filter(Boolean).join(' · '))}</small></li>`).join('') : '<li>No data issues found in this selection.</li>';
}

function renderInsight() {
  const top = data.insights[0], panel = $('#insight');
  panel.classList.toggle('warning', Boolean(top));
  if (top) {
    const count = data.insights.length;
    panel.innerHTML = `<span class="insight-icon" aria-hidden="true">!</span><div class="insight-copy"><h2 id="insight-title">${esc(top.service)} needs a closer look${count > 1 ? ` · ${count - 1} more flagged` : ''}</h2><p>Errors reached <strong>${pct(top.recentRate)}</strong> in the last 7 days, up from ${pct(top.priorRate)} (+${(top.delta * 100).toFixed(2)} pp). Check recent changes and error logs.</p></div><button class="button" id="investigate">Inspect ${esc(top.service)}</button>`;
    $('#investigate').addEventListener('click', () => selectService(top.service));
  } else {
    const limited = data.services.some(row => row.status === 'limited');
    panel.innerHTML = `<span class="insight-icon" aria-hidden="true">${limited ? 'i' : '✓'}</span><div class="insight-copy"><h2 id="insight-title">${!data.services.length ? 'No services match this selection' : limited ? 'Some trends need more data' : 'No sharp rise in errors flagged'}</h2><p>${!data.services.length ? 'Clear your search or reset the filters to return to the full overview.' : limited ? 'Trend checks need two complete 7-day windows. Review the data notes before drawing conclusions.' : 'No service crossed the review threshold in the final two weeks. Continue reviewing traffic, latency, and spend.'}</p></div>`;
  }
}

function selectService(service) {
  clearTimeout(searchTimer);
  $('#service').value = service;
  $('#search').value = '';
  load(formParams());
}

function renderServices() {
  $('#service-count').textContent = data.services.length;
  const status = { investigate: 'Investigate', steady: 'No rise flagged', limited: 'Limited data' };
  $('#services-body').innerHTML = data.services.length ? data.services.map(row => `<tr>
    <td><button class="service-button" data-service="${esc(row.service)}" aria-label="Filter dashboard to ${esc(row.service)}"><span class="service-icon" aria-hidden="true">${esc(row.service.slice(0, 2))}</span>${esc(row.service)}</button><span class="service-region">${row.coverage.observed}/${row.coverage.expected} days${row.missingCost || row.missingLatency || row.missingRequests || row.missingErrors ? ' · incomplete metrics' : ''}</span></td>
    <td title="${number(row.requests)}">${compact(row.requests)}</td><td>${pct(row.errorRate)}</td>
    <td class="${row.delta === null ? 'limited-value' : row.status === 'investigate' ? 'up' : row.delta < 0 ? 'down' : ''}" title="${row.delta === null ? 'Two complete seven-day windows are required' : `${pct(row.priorRate)} to ${pct(row.recentRate)}`}">${row.delta === null ? '—' : `${row.delta > 0 ? '+' : ''}${(row.delta * 100).toFixed(2)} pp`}</td>
    <td>${row.worstP95 === null ? '—' : `${number(row.worstP95)} ms`}${row.missingLatency ? ' *' : ''}</td><td>${money(row.cost)}${row.missingCost ? ' *' : ''}</td><td><span class="badge ${row.status}">${status[row.status]}</span></td></tr>`).join('') : '<tr><td colspan="7" class="empty-cell">No matching services. Try a different search or reset your filters.</td></tr>';
  document.querySelectorAll('[data-service]').forEach(button => button.addEventListener('click', () => selectService(button.dataset.service)));
  $('#table-footer').textContent = `${data.services.length} ${data.services.length === 1 ? 'service' : 'services'} in view · * Missing values excluded`;
}

function renderChart() {
  const settings = {
    errorRate: { legend: 'Daily error rate', subtitle: 'Request-weighted error rate over the selected period', format: pct, axis: value => `${(value * 100).toFixed(1)}%` },
    requests: { legend: 'Daily requests', subtitle: 'Observed requests per day over the selected period', format: number, axis: compact },
    cost: { legend: 'Daily recorded spend', subtitle: 'Valid recorded costs per day · missing costs excluded', format: money, axis: value => `$${compact(value)}` }
  }[metric];
  $('#chart-subtitle').textContent = settings.subtitle;
  $('#chart-legend').textContent = settings.legend;
  const series = data.series, values = series.map(row => row[metric]).filter(value => value !== null);
  if (!values.length) { $('#chart').innerHTML = '<div class="chart-empty">No usable data for this selection.</div>'; return; }
  const width = Math.max(320, $('#chart').clientWidth || 850), height = $('#chart').clientHeight || 235;
  const left = 53, right = width - 15, top = 20, bottom = height - 35;
  const max = Math.max(...values) * 1.22 || 1;
  const x = index => series.length === 1 ? (left + right) / 2 : left + index * (right - left) / (series.length - 1);
  const y = value => bottom - value / max * (bottom - top);
  let segments = [], current = [];
  series.forEach((row, index) => { if (row[metric] === null) { if (current.length) segments.push(current); current = []; } else current.push([x(index), y(row[metric])]); });
  if (current.length) segments.push(current);
  const path = points => points.map(([px, py], index) => `${index ? 'L' : 'M'} ${px.toFixed(2)} ${py.toFixed(2)}`).join(' ');
  const grid = [0, 1, 2, 3].map(i => { const value = max * i / 3, py = y(value); return `<line class="grid-line" x1="${left}" x2="${right}" y1="${py}" y2="${py}"/><text x="${left - 12}" y="${py + 4}" text-anchor="end">${esc(settings.axis(value))}</text>`; }).join('');
  const labels = [...new Set(Array.from({ length: Math.min(series.length, width < 500 ? 3 : 7) }, (_, i) => Math.round(i * (series.length - 1) / Math.max(1, Math.min(series.length, width < 500 ? 3 : 7) - 1))))].map(index => `<text x="${x(index)}" y="${height - 8}" text-anchor="middle">${esc(dateLabel(series[index].date))}</text>`).join('');
  const points = series.map((row, index) => {
    if (row[metric] === null) return '';
    const partial = row.coverage.observed < row.coverage.expected || (metric === 'cost' && row.missingCost > 0) || (metric === 'errorRate' && row.missingErrors > 0) || (metric === 'requests' && row.missingRequests > 0);
    return `<circle class="point${partial ? ' partial' : ''}" cx="${x(index)}" cy="${y(row[metric])}" r="${partial ? 3.5 : 2.5}"><title>${esc(row.date)}: ${esc(settings.format(row[metric]))}${partial ? ' (partial data)' : ''}</title></circle>`;
  }).join('');
  $('#chart').innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="chart-title chart-description"><title id="chart-title">${esc(settings.legend)} from ${esc(data.filters.from)} to ${esc(data.filters.to)}</title><desc id="chart-description">${esc(settings.subtitle)}. Exact values are available in the daily values table below. Hollow points indicate partial data.</desc><defs><linearGradient id="area" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stop-color="#8fad79" stop-opacity=".25"/><stop offset="100%" stop-color="#8fad79" stop-opacity=".01"/></linearGradient></defs>${grid}${segments.map(segment => `<path d="${path(segment)} L ${segment.at(-1)[0]} ${bottom} L ${segment[0][0]} ${bottom} Z" fill="url(#area)"/><path class="trend-line" d="${path(segment)}"/>`).join('')}${points}${labels}</svg>`;
}

$('#filters').addEventListener('input', () => { filterRevision += 1; });
$('#filters').addEventListener('submit', event => { event.preventDefault(); clearTimeout(searchTimer); load(formParams()); });
$('#service').addEventListener('change', () => { clearTimeout(searchTimer); load(formParams()); });
$('#search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => load(formParams()), 300); });
$('#reset').addEventListener('click', () => { clearTimeout(searchTimer); load(new URLSearchParams()); });
document.querySelectorAll('[data-metric]').forEach(button => button.addEventListener('click', () => {
  metric = button.dataset.metric;
  document.querySelectorAll('[data-metric]').forEach(item => { item.classList.toggle('selected', item === button); item.setAttribute('aria-pressed', String(item === button)); });
  if (data) renderChart();
}));
for (const selector of ['#quality-button', '#quality-nav', '#method-button']) $(selector).addEventListener('click', () => $('#notes-dialog').showModal());
$('#close-dialog').addEventListener('click', () => $('#notes-dialog').close());
$('#notes-dialog').addEventListener('click', event => { if (event.target === $('#notes-dialog') && (event.offsetX < 0 || event.offsetX > event.target.clientWidth || event.offsetY < 0 || event.offsetY > event.target.clientHeight)) $('#notes-dialog').close(); });
window.addEventListener('popstate', () => load());
new ResizeObserver(() => { if (data && !$('#dashboard').hidden) renderChart(); }).observe($('#chart'));
load();
