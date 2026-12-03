const assert = require('node:assert/strict');
const test = require('node:test');
const { deflateRawSync } = require('node:zlib');
const { readVideos, readCurve, readFile, analyze, introValue, largestDrop } = require('../static/studio.js');

const header = 'Content,Video title,Duration,Views,Impressions,Impressions click-through rate (%),Average percentage viewed (%)';
const fixture = [
  header, 'Total,,,800,6200,3,30',
  'demo0000001,"A ""quoted"", comma title",600,200,1600,1,25',
  ...Array.from({ length: 5 }, (_, i) => ['peer000000' + i, 'Peer ' + i, 650, 300, 2000, 5, 45].join(',')),
].join('\n');

test('English and Russian Studio exports retain zeroes and parse local number formats', () => {
  const [video] = readVideos(fixture);
  assert.equal(video.title, 'A "quoted", comma title');
  assert.equal(video.ctr, 1);
  const [ru] = readVideos('\uFEFFsep=;\r\nКонтент;Название видео;Длительность;Просмотры;Показы;CTR для значков видео (%);Средняя продолжительность просмотра\r\n'
    + 'demo0000002;Ролик;00:10:00;0;1\u00a0500;0,0;00:03:30');
  assert.equal(ru.impressions, 1500);
  assert.equal(ru.views, 0);
  assert.equal(ru.ctr, 0);
  assert.equal(ru.average, 35);
  assert.throws(() => readVideos(fixture + '\ndemo0000001,Duplicate,600,200,1600,1,25'), /duplicateVideos/);
  assert.throws(() => readVideos('Date,' + header + '\n2026-01-01,demo0000001,Sample,600,200,1600,1,25'), /noVideoTable/);
});

test('diagnosis distinguishes low CTR, low average retention, both and unknown', () => {
  const videos = readVideos(fixture);
  const video = videos[0];
  assert.equal(analyze(video, videos).diagnosis, 'both');
  video.average = 42;
  assert.equal(analyze(video, videos).diagnosis, 'packaging');
  video.ctr = 5;
  video.average = 26;
  assert.equal(analyze(video, videos).diagnosis, 'retention');
  video.views = 50;
  assert.equal(analyze(video, videos).diagnosis, 'insufficient');
  video.views = 500;
  videos[1].duration = 40;
  assert.equal(analyze(video, videos).retention.count, 4);
  assert.equal(analyze(video, videos).diagnosis, 'insufficient');
});

test('retention uses the actual percentage scale and identifies a measured drop', () => {
  const curve = readCurve('elapsedVideoTimeRatio,audienceWatchRatio\n0.02,1.1\n0.04,0.9\n0.06,0.7\n0.40,0.55');
  assert.equal(curve.relative, true);
  assert.equal(curve.points[0][0], 2);
  assert.ok(Math.abs(curve.points[0][1] - 110) < 1e-8);
  assert.equal(introValue(curve, 500), 70);
  assert.equal(introValue(curve, null), null);
  const timed = readCurve('Time,Audience retention (%)\n0:20,90\n0:30,72\n0:40,70\n0:50,68\n');
  assert.equal(timed.relative, false);
  assert.equal(introValue(timed), 72);
  assert.deepEqual(largestDrop(timed.points, 90, false), { start: 20, stop: 30, drop: 18 });
  assert.throws(() => readCurve('Content,Time,Audience retention (%)\nabcdefghijk,0:10,85\nlmnopqrstuv,0:10,70\nabcdefghijk,0:20,75\n'), /multiCurve/);
});

function studioZip(entries) {
  const chunks = [], directory = [];
  let offset = 0;
  for (const [filename, contents, method] of entries) {
    const name = Buffer.from(filename), data = Buffer.from(contents);
    const packed = method === 8 ? deflateRawSync(data) : data;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    chunks.push(local, name, packed);
    directory.push(central, name);
    offset += local.length + name.length + packed.length;
  }
  const files = Buffer.concat(directory), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(files.length, 12);
  end.writeUInt32LE(offset, 16);
  const data = Buffer.concat([...chunks, files, end]);
  return { name: 'studio.zip', size: data.length, arrayBuffer: async () => Uint8Array.from(data).buffer };
}

test('ZIP import selects the video table and reads stored and compressed CSV files', async () => {
  const zip = studioZip([['Chart data.csv', 'Date,Content,Views\n2026-01-01,demo0000001,8', 0],
    ['Table data.csv', fixture, 8]]);
  assert.equal((await readFile(zip, 'videos')).length, 6);
  await assert.rejects(() => readFile(studioZip([]), 'videos'), /emptyZip/);
});
