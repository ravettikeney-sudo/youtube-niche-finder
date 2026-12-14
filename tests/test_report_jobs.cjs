const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const app = readFileSync('static/app.js', 'utf8');
const tracker = app.slice(app.indexOf('/* ---------- отчёты по разделам */'), app.indexOf("$$('[data-go]').forEach"));

function harness(api) {
  const progress = [], timers = [], rendered = [], elements = new Map();
  const context = {
    $: name => {
      if (!elements.has(name)) elements.set(name, { classList: { add() {}, toggle() {} } });
      return elements.get(name);
    },
    $$: () => [],
    S: { screen: 'analyze' },
    location: { href: 'https://example.com/en/' },
    history: { replaceState: (_state, _title, url) => { context.location.href = url.href; } },
    window: { scrollTo() {} },
    URL,
    api,
    ui: ru => ru,
    setTimeout: callback => { timers.push(callback); },
    setProgress: (percent, message) => progress.push(['analyze', percent, message]),
    thProgress: (percent, message) => progress.push(['thumbs', percent, message]),
    vdProgress() {}, frProgress() {}, molProgress() {}, topProgress() {}, updateTopQuota() {},
    doneNotice() {}, refreshMe() {}, loadScriptSources() {},
    render: result => rendered.push(result),
    renderThumbTest: result => rendered.push(result),
    renderTopNiches: result => rendered.push(result),
  };
  vm.runInNewContext(tracker + '\nthis.controls = {trackReport, show};', context);
  return { ...context.controls, context, progress, timers, rendered, elements };
}

test('parallel reports poll their own IDs and keep the visible report and link together', async () => {
  const requests = [];
  const niche = { type: 'channel', score: 60 };
  const thumbnail = { type: 'thumbtest', score: 80 };
  const responses = new Map([
    ['niche', [{ status: 'running', progress: 25, message: 'niche' }, { status: 'done', result: niche }]],
    ['thumb', [{ status: 'running', progress: 55, message: 'thumb' }, { status: 'done', result: thumbnail }]],
  ]);
  const h = harness(async url => {
    const id = url.split('/').at(-1);
    requests.push(id);
    return responses.get(id).shift();
  });
  await h.trackReport('analyze', 'niche');
  h.show('thumbs');
  await h.trackReport('thumbs', 'thumb');
  await h.timers.shift()();
  assert.equal(h.context.location.href, 'https://example.com/en/?job=thumb');
  assert.deepEqual(h.rendered, []);
  await h.timers.shift()();
  assert.deepEqual(requests, ['niche', 'thumb', 'niche', 'thumb']);
  assert.deepEqual(h.progress, [['analyze', 25, 'niche'], ['thumbs', 55, 'thumb']]);
  assert.deepEqual(h.rendered, [thumbnail]);
  h.show('analyze');
  assert.deepEqual(h.rendered, [thumbnail, niche]);
  assert.equal(h.context.location.href, 'https://example.com/en/?job=niche');
});

test('a late response from a replaced report cannot change the current report', async () => {
  let completeOld;
  const h = harness(url => url.endsWith('/old') ? new Promise(resolve => { completeOld = resolve; }) :
    Promise.resolve({ status: 'done', result: { type: 'channel', title: 'New' } }));
  const old = h.trackReport('analyze', 'old');
  await Promise.resolve();
  await h.trackReport('analyze', 'new');
  completeOld({ status: 'done', result: { type: 'channel', title: 'Old' } });
  await old;
  assert.deepEqual(h.rendered, [{ type: 'channel', title: 'New' }]);
  assert.equal(h.context.location.href, 'https://example.com/en/?job=new');
});

test('a saved thumbnail report opens in the correct section', async () => {
  const thumbnail = { type: 'thumbtest', score: 80 };
  const h = harness(async () => ({ status: 'done', result: thumbnail }));
  await h.trackReport('analyze', 'saved');
  assert.equal(h.context.S.screen, 'thumbs');
  assert.deepEqual(h.rendered, [thumbnail]);
  assert.equal(h.context.location.href, 'https://example.com/en/?job=saved');
});
