const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { mkdirSync, readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const test = require('node:test');
const { promisify } = require('node:util');

const chrome = promisify(execFile);
const result = {
  type: 'molecules', title: 'Зачем построили станцию без поездов', channel: { title: 'Пример канала' },
  score: null, sentences: 12, words: 292, wpm: 146, est_duration: 120,
  counts: { hits: 0, flops: 0, comp: 0 }, me: {}, timeline: [], dead: [],
  molecules: [], rows: [], good: [], risk: [], comp_diff: [], hits_ex: [], comp_ex: [], flops_ex: [],
  script_head: ['На эту станцию так и не пришёл ни один поезд.'],
};
const editorial = {
  claims: [{ line: 2, at: '0:05', kinds: ['date', 'quantity'], quote: 'В 1986 году проект оценивали в пять миллионов рублей.' },
    { line: 7, at: '0:34', kinds: ['quote'], quote: 'Инженер сказал: «Открытие перенесли». <черновик>' }],
  repetitions: [{ first: { line: 1, at: '0:00' }, line: 5, at: '0:21', quote: result.script_head[0] }],
};

test('saved scripts display editorial evidence and link to Studio, and older reports still open',
  { skip: !process.env.GITHUB_ACTIONS }, async () => {
    const probe = '(' + function () {
      const marker = document.createElement('meta');
      marker.id = 'script-review-smoke';
      marker.content = 'waiting';
      document.head.append(marker);
      const params = new URLSearchParams(location.search);
      window.addEventListener('error', event => { marker.content = 'browser error: ' + event.message; });
      const report = document.querySelector('#molResult');
      function verify() {
        if (!report.querySelector('#molAgain')) return;
        observer.disconnect();
        const section = report.querySelector('[data-nav="Перед озвучкой"]');
        if (params.get('job') === 'aaaaaaaaaaaa') {
          marker.content = section ? 'legacy incorrectly shows new review' : 'ok';
          return;
        }
        if (!section?.textContent.includes('Фраза 1 · 0:00 → Фраза 5 · 0:21') ||
            !section.textContent.includes('Дата, Число') ||
            !section.textContent.includes('<черновик>') ||
            section.querySelector('черновик')) {
          marker.content = 'editorial evidence missing or not escaped';
          return;
        }
        if (params.has('check')) {
          document.querySelector('#molStudio').click();
          if (document.querySelector('#v-video').classList.contains('hidden') ||
              document.querySelector('#studioPanel').classList.contains('hidden') || location.hash !== '#studio') {
            marker.content = 'wrong studio destination';
            return;
          }
        } else {
          section.style.scrollMarginTop = '82px';
          section.scrollIntoView({ block: 'start' });
        }
        marker.content = 'ok';
      }
      const observer = new MutationObserver(verify);
      observer.observe(report, { childList: true });
      verify();
    }.toString() + ')();';
    const html = readFileSync('static/index.html', 'utf8')
      .replace('</head>', '<script>localStorage.setItem("nf_key","NF-FIXTURE");</script></head>')
      .replace('</body>', '<script>' + probe + '</script></body>');
    const assets = new Set(['/static/app.js', '/static/app.css', '/static/studio.js', '/static/vendor/chart.umd.js']);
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
        if (path === '/api/job/0123456789ab') res.end(JSON.stringify({ status: 'done', result: { ...result, editorial } }));
        else if (path === '/api/job/aaaaaaaaaaaa') res.end(JSON.stringify({ status: 'done', result }));
        else if (path === '/api/history') res.end('[]');
        else if (path === '/api/login' || path === '/api/me') res.end('{"role":"user","daily_limit":5}');
        else if (path === '/api/plans') res.end('{"plans":[]}');
        else res.end('{"active":false}');
      } else {
        res.statusCode = 404;
        res.end();
      }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const base = 'http://127.0.0.1:' + server.address().port + '/?job=';
      const flags = ['--headless', '--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking',
        '--force-prefers-reduced-motion', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--virtual-time-budget=5000'];
      const options = { timeout: 25000, maxBuffer: 1500000 };
      for (const id of ['0123456789ab&check=1', 'aaaaaaaaaaaa']) {
        const { stdout } = await chrome('google-chrome', [...flags, '--dump-dom', base + id], options);
        assert.equal(stdout.match(/id="script-review-smoke" content="([^"]*)"/)?.[1], 'ok', id);
      }
      mkdirSync('test-screenshots', { recursive: true });
      for (const [name, size] of [['desktop', '1440,900'], ['portrait', '390,844'], ['landscape', '844,390']]) {
        await chrome('google-chrome', [...flags, '--window-size=' + size, '--screenshot=test-screenshots/review-' + name + '.png',
          base + '0123456789ab'], options);
      }
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  });
