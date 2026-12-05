# Morning Signal

A morning briefing for an operations lead: see demand, reliability, and spend, then inspect the service that needs attention.

## Run

Requires **Node.js 22 or newer**. There are no package dependencies, installation step, API keys, or build step.

```sh
npm start
```

Open [http://127.0.0.1:4317](http://127.0.0.1:4317). Stop with Ctrl+C. If the port is occupied, use `PORT=4318 npm start` on macOS/Linux. `PORT` and `HOST` can be configured; the default host is loopback.

```sh
npm test       # data-handling and real HTTP integration tests
npm run check  # JavaScript syntax checks plus the tests
```

## What the page helps decide

- **Total requests:** understand the demand being served. Exact counts accompany compact numbers.
- **Request error rate:** understand reliability, weighted by request volume so a tiny service does not distort the overview.
- **Recorded spend:** see observed USD cost, with partial totals explicitly labeled.

A priority callout highlights worsening services. In the supplied data, **search** rises from **0.84%** errors on October 17–23 to **2.70%** on October 24–30: **+1.85 percentage points**. The callout suggests checking changes and error logs, and its button filters the entire dashboard to search. This is a review signal, not a diagnosis.

Service filtering, inclusive date filtering, and case-insensitive name search apply consistently to the metrics, chart, table, signals, and data notes. Filters are reflected in the URL for bookmarking. Chart controls switch between errors, requests, and spend. An expandable daily table provides exact values without requiring a mouse hover. The page handles loading, request failures, invalid filters, empty search results, and missing data.

## Data handling

The [original dataset](https://hiring.safeai.global/datasets/service-usage.json) is committed unchanged at `data/service-usage.json`; startup does not need internet access. It covers **October 1–30, 2026**. These are historical records, not live service status.

| Observed issue | Decision |
| --- | --- |
| An identical payments-api record on Oct 12 appears twice | Count it once. |
| `Payments-API` casing differs | Trim and lowercase service names before identifying records. This is a dataset-specific alias assumption. |
| Normalization reveals two **different** payments-api records for Oct 19 in the same region | Quarantine both conflicting records. Input order must not decide which values are true. |
| Search cost is **−$130.28** on Oct 9 | Treat the cost as unknown and exclude it from spend. Keep its valid traffic, errors, and latency. Do not assume this is a credit or flip its sign. |
| Missing p95 for media-resize on Oct 5 and auth-api on Oct 15 | Keep as unknown; exclude only the missing latency value. |
| No web-gateway record on Oct 19 | Keep a gap; never invent a zero. |

After removing one duplicate and quarantining two conflicting rows, **241 source records become 238 usable records** across **8 services**. There are **238/240 service-days** available: 29/30 each for payments-api and web-gateway. The cost exclusion and two latency exclusions do not remove otherwise useful rows. The data notes show these decisions with their dates and services; normalization notes and coverage gaps are separate notes, not a count of discarded rows.

The full-period reconciliation is:

| Metric | Value |
| --- | ---: |
| Observed requests | 44,133,921 |
| Observed errors | 167,073 |
| Request-weighted error rate | 0.378559% |
| Valid recorded spend | $16,616.27 |

### Calculation rules and assumptions

- **Error rate = sum(errors) / sum(requests)** over rows containing both valid values. Missing errors exclude that row's requests from this denominator only. Zero total requests produces an unknown rate, not 0% or Infinity.
- Numeric strings, negative values, non-finite values, and fractional request/error counts are invalid. Errors greater than requests are excluded from the error calculation. Invalid record identities and impossible dates are rejected. The source is never mutated.
- Spend sums valid non-negative costs, rounded to cents at the output boundary. Negative amounts might represent credits in another domain; without billing context, this app makes the exclusion visible instead of guessing.
- **Worst daily p95** is the maximum valid reported daily p95 in the selection. A true period p95 cannot be recovered from daily percentiles. It is never shown as an average or an overall percentile.
- The trend comparison uses the **final seven calendar days ending at the selected end date**, against the preceding seven. The selection must contain both complete weeks with valid request/error data. A service is flagged when the error rate rises by **at least 0.5 percentage points AND 50% relative**. These are transparent heuristics, not agreed service objectives. “No rise flagged” does not establish that a service is healthy.
- Missing values are `null` in the API. Entirely missing service-days have `null` metrics in the chart series. Partial daily totals have hollow chart points. Coverage is unique usable service-days divided by selected services × inclusive calendar days. The supplied fixture has one region per service; a future multi-region dataset would need region-level completeness checks.
- Dates are UTC calendar dates. Default bounds come from the dataset, not today's date. Search matches canonical service names and intersects with the selected service.
- Record identity is `(date, normalized service, normalized region)`. Conflicting values have no authoritative timestamp or source ID, so all versions are quarantined. Both normalization and exclusions remain visible in the notes.

## API and structure

`GET /api/usage` returns cleaned aggregate data, per-service rows, a daily series, trend signals, coverage, and data-quality notes. Optional query parameters are `service`, `from`, `to`, and `q`; invalid inputs receive JSON with HTTP 400. Unknown query parameters are rejected to catch typos.

```text
GET /api/usage?service=search&from=2026-10-17&to=2026-10-30
GET /api/usage?q=api
GET /api/health
```

```text
src/usage.js          Pure normalization, filtering, aggregation, and signals
src/server.js         Node HTTP API and allowlisted static files
public/index.html    Semantic dashboard and data-notes dialog
public/app.js        Fetch, filters, tables, and SVG chart
public/style.css     Responsive styles using system fonts
test/usage.test.js    Data rules, edge cases, and fixture reconciliation
test/server.test.js   HTTP integration using an ephemeral local port
test/client.test.js   Real browser script with controlled asynchronous responses
```

Node's standard library serves the API and frontend in one process. Vanilla browser JavaScript keeps the project small enough to review, with no package installation or toolchain. The API owns the data rules so chart, table, and totals share one calculation path. HTML is escaped before rendering dynamic content. Static files are allowlisted; source files and the raw dataset are not exposed by the server. All assets are local. A GitHub Actions workflow runs checks on Node 22 and 24.

## Verification

Sixteen automated tests cover duplicate removal, order-independent conflict handling, missing/negative values, numeric validation, weighted rates, zero traffic, calendar validation, inclusive filtering, missing days, empty results, trend-window completeness, actual fixture totals, and HTTP routes/status codes. Client regressions execute the real browser script in Node's VM with controlled HTTP responses; they check that earlier responses cannot erase newer search text or display stale failures. These are focused logic tests, not a replacement for a browser engine. Checks also pass in GitHub Actions on Node 22 and 24.

Manual browser checks cover service drill-down, the data-notes dialog, empty search results, date-range changes, metric switching, and desktop/narrow layouts. Semantic tables, labeled controls, a skip link, focus indicators, and daily chart values support keyboard and assistive-technology use. This is not a full accessibility audit.

A follow-up code review reproduced and fixed four edge cases: an alert exactly at the inclusive threshold could be lost to floating-point rounding; delimiter-containing names could collide in record identity; an older response could overwrite newer search input during its debounce interval; and a superseded request's late failure could appear over a successful result. Each fix has a regression test that failed before the change. The supplied fixture's totals and search signal remain unchanged.

## What I would change next

**Replace the generic error-rise threshold with service-specific objectives and owner context.** The lead should see who owns an issue, which objective was breached, and a link to the relevant runbook. That would turn the current useful review signal into a better-informed action. Resolving quarantined records at the source would also improve confidence in payments trends.

This take-home intentionally uses a committed fixture and a local, read-only server. Persistent ingestion, authentication, and production deployment are outside its scope. It was built with Codex; the calculations, exclusions, tests, and tradeoffs are documented here for review.
