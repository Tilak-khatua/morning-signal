import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { dataset } from '../src/server.js';
import { dashboard } from '../src/usage.js';

// Run the real browser script with controllable HTTP responses. No DOM library or timers required.
async function client() {
  const elements = new Map(), requests = [], timers = new Map();
  let timerId = 0;
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector, {
      value: '', hidden: false, innerHTML: '', textContent: '', clientWidth: 850, clientHeight: 235,
      events: new Map(), addEventListener(type, fn) { this.events.set(type, fn); },
      setAttribute() {}, removeAttribute() {},
      classList: { toggle() {} }
    });
    return elements.get(selector);
  };
  const context = vm.createContext({
    document: { querySelector: element, querySelectorAll: () => [] },
    FormData: class {
      *[Symbol.iterator]() {
        for (const [key, selector] of [['service', '#service'], ['from', '#from'], ['to', '#to'], ['q', '#search']]) yield [key, element(selector).value];
      }
    },
    fetch: (url, options) => new Promise((resolve, reject) => requests.push({ url, options, resolve, reject })),
    AbortController, URLSearchParams, Intl,
    location: { pathname: '/', search: '', hash: '' },
    history: { replaceState() {} }, window: { addEventListener() {} },
    ResizeObserver: class { observe() {} },
    setTimeout: fn => { timers.set(++timerId, fn); return timerId; },
    clearTimeout: id => timers.delete(id)
  });
  vm.runInContext(await readFile(new URL('../public/app.js', import.meta.url), 'utf8'), context);
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const answer = async (request, query = '') => {
    request.resolve({ ok: true, json: async () => dashboard(dataset, new URLSearchParams(query)) });
    await flush();
  };
  await answer(requests[0]);
  const typeSearch = value => {
    element('#search').value = value;
    element('#search').events.get('input')({});
    // Native input events also bubble to the containing form.
    element('#filters').events.get('input')?.({});
  };
  const tickSearch = () => { const callbacks = [...timers.values()]; timers.clear(); callbacks.forEach(fn => fn()); };
  return { context, element, requests, answer, typeSearch, tickSearch, flush };
}

test('a search response cannot erase newer text typed during the debounce interval', async () => {
  const page = await client();
  page.typeSearch('s'); page.tickSearch();
  const firstSearch = page.requests.at(-1);
  page.typeSearch('search');
  await page.answer(firstSearch, 'q=s');
  assert.equal(page.element('#search').value, 'search');
  page.tickSearch();
  assert.equal(new URL(page.requests.at(-1).url, 'http://localhost').searchParams.get('q'), 'search');
  await page.answer(page.requests.at(-1), 'q=search');
  assert.equal(page.element('#service-count').textContent, 1);
});

test('a late failure from a superseded request cannot replace a successful dashboard', async () => {
  const page = await client();
  const oldLoad = page.context.load(new URLSearchParams('q=auth'));
  const oldRequest = page.requests.at(-1);
  const nextLoad = page.context.load(new URLSearchParams('q=search'));
  await page.answer(page.requests.at(-1), 'q=search');
  await nextLoad;
  oldRequest.reject(new Error('Late network failure'));
  await oldLoad;
  assert.equal(page.element('#error').hidden, true);
  assert.equal(page.element('#dashboard').hidden, false);
  assert.equal(page.element('#search').value, 'search');
});
