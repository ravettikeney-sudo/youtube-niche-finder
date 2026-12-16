const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { mkdirSync, readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const test = require('node:test');
const { promisify } = require('node:util');

const chrome = promisify(execFile);
const sample = {
  type: 'top_niches', topics_checked: 12, topics_verified: 4, topics_unavailable: 0,
  recommendations: [{
    name: 'Заброшенные аэропорты', name_en: 'Abandoned airports', idea: 'Сравните прогнозы и реальный трафик.',
    competitors: 3, channels_checked: 5, breakout_channels: 2,
    hits: [
      { id: 'test0000001', title: 'The airport with no flights', channel: 'Atlas', subs: 2600, views: 9800, published: '2026-12-01', multiple: 3.9, typical: 2500, peers: 6 },
      { id: 'test0000002', title: 'Where did the passengers go?', channel: 'Contour', subs: 4700, views: 14400, published: '2026-12-06', multiple: 3.2, typical: 4500, peers: 5 },
    ],
  }],
};

test('paid and lifetime members can run Top niches and see evidence and the correct allowance', { skip: !process.env.GITHUB_ACTIONS }, async () => {
  const probe = '(' + function () {
    const lifetime = new URLSearchParams(location.search).has('lifetime');
    const before = lifetime ? 'Подбор без лимита' : '1 из 1';
    const after = lifetime ? 'Подбор без лимита' : '0 из 1';
    const marker = document.createElement('meta');
    marker.id = 'top-smoke';
    marker.content = 'waiting';
    document.head.append(marker);
    window.addEventListener('load', () => {
      const link = document.querySelector('#v-analyze [data-go=top]');
      const quota = document.querySelector('#topQuota'), cards = document.querySelector('#topCards');
      if (!link) { marker.content = 'missing-button'; return; }
      const region = document.querySelector('#region');
      const hint = document.querySelector('#regionHint');
      region.value = 'MX';
      document.querySelector('#modeSeg [data-mode=topic]').click();
      if (region.value !== 'MX' || !hint.textContent.includes('введите запрос')) {
        marker.content = 'wrong-topic-country';
        return;
      }
      document.querySelector('#modeSeg [data-mode=channel]').click();
      if (region.value !== 'MX' || !hint.textContent.includes('Тему задаёт канал')) {
        marker.content = 'wrong-channel-country';
        return;
      }
      const waitForLogin = new MutationObserver(launch);
      waitForLogin.observe(quota, { childList: true });
      function launch() {
        if (!quota.textContent.includes(before)) return;
        waitForLogin.disconnect();
        link.click();
        if (document.querySelector('#v-top').classList.contains('hidden')) { marker.content = 'wrong-view'; return; }
        const button = document.querySelector('#topGo');
        const observer = new MutationObserver(() => {
          if (!cards.textContent.includes('Что снять первым') || !quota.textContent.includes(after) || button.disabled === lifetime) return;
          marker.content = cards.querySelectorAll('a[href^="https://www.youtube.com/watch?v="]').length === 2 ? 'ok' : 'missing-evidence';
          observer.disconnect();
        });
        observer.observe(cards, { childList: true, subtree: true });
        observer.observe(quota, { childList: true });
        button.click();
      }
      launch();
    });
  }.toString() + ')();';
  const html = readFileSync('static/index.html', 'utf8')
    .replace('</head>', '<script>localStorage.setItem("nf_key","NF-FIXTURE");</script></head>')
    .replace('</body>', '<script>' + probe + '</script></body>');
  const assets = new Set(['/static/app.js', '/static/app.css', '/static/studio.js', '/static/vendor/chart.umd.js']);
  let starts = 0;
  let lifetime = false;
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(html);
    } else if (assets.has(path)) {
      res.setHeader('Content-Type', path.endsWith('.css') ? 'text/css' : 'text/javascript');
      res.end(readFileSync(process.cwd() + path));
    } else if (path.startsWith('/api/')) {
      res.setHeader('Content-Type', 'application/json');
      const member = { role: 'user', expires_at: lifetime ? null : 1913000000, hint: 'NF-FIXTURE',
        daily_limit: lifetime ? null : 5, used_24h: 0,
        top_niches: lifetime ? { limit: null, remaining: null } : { limit: 1, remaining: starts ? 0 : 1 } };
      if (path === '/api/top-niches') { starts++; res.end('{"job_id":"0123456789ab"}'); }
      else if (path === '/api/login' || path === '/api/me') res.end(JSON.stringify(member));
      else if (path === '/api/job/0123456789ab') res.end(JSON.stringify({ status: 'done', result: sample }));
      else res.end('{"active":false}');
    } else {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    mkdirSync('test-screenshots', { recursive: true });
    const url = 'http://127.0.0.1:' + server.address().port + '/';
    const flags = ['--headless', '--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--virtual-time-budget=4000'];
    const options = { timeout: 25000, maxBuffer: 1500000 };
    for (const variant of [url, url + '?lifetime=1']) {
      starts = 0;
      lifetime = variant !== url;
      const { stdout } = await chrome('google-chrome', [...flags, '--dump-dom', variant], options);
      assert.equal(stdout.match(/id="top-smoke" content="([^"]*)"/)?.[1], 'ok', variant);
      assert.equal(starts, 1);
    }
    for (const [name, size] of [['desktop', '1440,900'], ['portrait', '390,844'], ['landscape', '844,390']]) {
      starts = 0;
      await chrome('google-chrome', [...flags, '--window-size=' + size, '--screenshot=test-screenshots/top-' + name + '.png', url + '?lifetime=1'], options);
      assert.equal(starts, 1);
    }
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
