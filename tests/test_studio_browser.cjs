const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const test = require('node:test');
const { promisify } = require('node:util');

const run = promisify(execFile);

test('Studio deep link imports a report and a retention chart inside the Video view', { skip: !process.env.GITHUB_ACTIONS }, async () => {
  const script = '(' + function () {
    const state = document.createElement('meta');
    state.id = 'studio-smoke';
    state.setAttribute('content', 'waiting');
    document.head.append(state);
    const status = document.getElementById('studioStatus');
    const panel = document.getElementById('studioPanel');
    function upload(id, lines) {
      const input = document.getElementById(id), files = new DataTransfer();
      files.items.add(new File([lines.join('\n')], 'fixture.csv', { type: 'text/csv' }));
      input.files = files.files;
      input.dispatchEvent(new Event('change'));
    }
    window.addEventListener('load', () => {
      if (panel.classList.contains('hidden') || document.querySelector('#v-video').classList.contains('hidden')) {
        state.content = 'wrong-view';
        return;
      }
      if (document.querySelector('nav [data-go="studio"]')) {
        state.content = 'top-menu-expanded';
        return;
      }
      const observer = new MutationObserver(() => {
        if (document.getElementById('studioResult').hidden) {
          if (status.textContent && !status.textContent.includes('Читаю')) state.content = status.textContent;
          return;
        }
        observer.disconnect();
        const picker = document.getElementById('studioVideo');
        const sample = [...picker.options].find(option => option.textContent === 'Sample');
        if (!sample) { state.content = 'missing-sample'; return; }
        picker.value = sample.value;
        picker.dispatchEvent(new Event('change'));
        if (!document.getElementById('studioDiagnosis').textContent.includes('упаковку и сам ролик')) {
          state.content = 'wrong-diagnosis';
          return;
        }
        const intro = document.getElementById('studioIntro');
        new MutationObserver(() => {
          if (intro.textContent.includes('0:30') && intro.textContent.includes('72%')) {
            state.content = 'ok';
          }
        }).observe(intro, { childList: true });
        upload('studioCurveFile', ['Time,Audience retention (%)', '0:20,90', '0:30,72', '0:40,70']);
      });
      observer.observe(status, { childList: true });
      upload('studioVideoFile', ['Content,Video title,Duration,Views,Impressions,CTR,Average percentage viewed',
        'demo0000001,Sample,600,250,2000,1,20',
        ...Array.from({ length: 5 }, (_, i) => ['peer000000' + i, 'Peer ' + i, 630, 300, 2400, 5, 45].join(','))]);
    });
  }.toString() + ')();';
  const html = readFileSync('static/index.html', 'utf8').replace('</body>', '<script>' + script + '</script></body>');
  const assets = new Set(['/static/app.js', '/static/studio.js', '/static/vendor/chart.umd.js', '/static/app.css']);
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
      res.end('{"active":false}');
    } else {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const { stdout } = await run('google-chrome', ['--headless', '--no-sandbox', '--disable-dev-shm-usage',
      '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      '--virtual-time-budget=5000', '--dump-dom', 'http://127.0.0.1:' + server.address().port + '/#studio'],
    { timeout: 25000, maxBuffer: 1500000 });
    const status = stdout.match(/id="studio-smoke" content="([^"]*)"/)?.[1];
    assert.equal(status, 'ok');
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
