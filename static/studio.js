/* Import YouTube Studio exports without transmitting them from the browser. */
(() => {
  'use strict';

  const FILE_LIMIT = 12 * 1024 * 1024;
  const normalize = text => text.trim().toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const columns = {
    id: ['Content', 'Video', 'Video ID', 'Контент', 'Видео', 'Идентификатор видео', 'Идентификатор ролика'],
    title: ['Video title', 'Title', 'Название видео', 'Название ролика', 'Название'],
    type: ['Content type', 'Video type', 'Тип контента', 'Тип видео'],
    source: ['Traffic source', 'Traffic source type', 'Источник трафика', 'Тип источника трафика'],
    period: ['Date', 'Дата', 'Day', 'День'],
    duration: ['Duration', 'Video duration', 'Duration (seconds)', 'Длительность', 'Продолжительность', 'Длительность (сек)', 'Продолжительность видео'],
    views: ['Views', 'Engaged views', 'Просмотры', 'Заинтересованные просмотры'],
    impressions: ['Impressions', 'Thumbnail impressions', 'Показы', 'Показы значков', 'Показы значков видео'],
    ctr: ['Impressions click-through rate', 'Impressions click-through rate (%)', 'Impressions CTR',
      'Thumbnail impressions click-through rate', 'CTR', 'CTR для значков видео', 'CTR значков видео',
      'CTR значков', 'CTR показов', 'Кликабельность значков видео', 'CTR для значков видео (%)'],
    average: ['Average percentage viewed', 'Average percentage viewed (%)', 'Average view percentage', 'Average view percentage (%)',
      'Средний процент просмотра', 'Средняя доля просмотра', 'Средний процент просмотра (%)', 'В среднем просмотрено (%)', 'Средний процент просмотров'],
    averageTime: ['Average view duration', 'Average view duration (hh:mm:ss)', 'Средняя продолжительность просмотра',
      'Средняя длительность просмотра', 'Средняя продолжительность просмотра (чч:мм:сс)'],
    elapsed: ['Video position (%)', 'Video position', 'Position in video (%)', 'Elapsed video time (%)', 'Video progress (%)', 'Playback position (%)',
      'Процент видео', 'Позиция в видео (%)', 'Позиция в ролике (%)', 'Позиция в видео', 'Момент видео (%)', 'elapsed_video_time_percentage'],
    elapsedRatio: ['elapsedVideoTimeRatio'],
    seconds: ['Time', 'Timestamp', 'Video time', 'Video timestamp', 'Video time (seconds)', 'Time into video', 'Time (seconds)', 'Seconds', 'Время', 'Время видео',
      'Время (сек)', 'Время воспроизведения', 'Секунды'],
    retention: ['Audience retention', 'Audience retention (%)', 'Absolute audience retention (%)', 'Absolute audience retention',
      'Удержание аудитории', 'Удержание аудитории (%)', 'Абсолютное удержание аудитории', 'Абсолютное удержание аудитории (%)',
      'audience_retention_percentage'],
    retentionRatio: ['audienceWatchRatio'],
  };
  const aliases = Object.fromEntries(Object.entries(columns).map(([name, terms]) => [name, terms.map(normalize)]));

  function csvRows(text, separator, limit = Infinity) {
    const rows = [];
    let row = [], field = '', quoted = false;
    for (let i = 0; i < text.length && rows.length < limit; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
        else if (c === '"') quoted = false;
        else field += c;
      } else if (c === '"' && !field) {
        quoted = true;
      } else if (c === separator) {
        row.push(field);
        field = '';
      } else if (c === '\n' || c === '\r') {
        row.push(field);
        if (row.some(cell => cell.trim())) rows.push(row);
        row = [];
        field = '';
        if (c === '\r' && text[i + 1] === '\n') i++;
      } else field += c;
    }
    if (quoted) throw new Error('invalidCsv');
    if (rows.length < limit && (row.length || field.trim())) rows.push([...row, field]);
    return rows;
  }

  function tableFor(text, kind) {
    const source = text.replace(/^\uFEFF?(?:sep=.\r?\n)?/i, '');
    for (const separator of [',', ';', '\t']) {
      let preview;
      try { preview = csvRows(source, separator, 8); }
      catch { continue; }
      for (const [header, row] of preview.entries()) {
        const keys = row.map(normalize);
        const map = {};
        for (const [name, terms] of Object.entries(aliases)) {
          for (const term of terms) {
            const index = keys.indexOf(term);
            if (index !== -1) { map[name] = index; break; }
          }
        }
        if (kind === 'videos') {
          if (map.period !== undefined || (map.id === undefined && map.title === undefined)) continue;
          if (map.ctr === undefined && map.average === undefined && map.averageTime === undefined) continue;
        } else if (![map.elapsed, map.elapsedRatio, map.seconds].some(x => x !== undefined) ||
                   (map.retention === undefined && map.retentionRatio === undefined)) continue;
        return { rows: csvRows(source, separator).slice(header + 1), map };
      }
    }
    throw new Error(kind === 'videos' ? 'noVideoTable' : 'noCurve');
  }

  function numeric(value = '', whole = false) {
    let str = value.trim().replace(/[\s\u00a0\u202f]/g, '').replace(/%$/, '');
    if (!str || !/^\d+(?:[,.]\d+)*$/.test(str)) return null;
    if (whole && /^\d{1,3}(?:[,.]\d{3})+$/.test(str)) str = str.replace(/[,.]/g, '');
    const last = Math.max(str.lastIndexOf('.'), str.lastIndexOf(','));
    if (last >= 0) str = str.slice(0, last).replace(/[,.]/g, '') + '.' + str.slice(last + 1);
    const n = Number(str);
    return Number.isFinite(n) && (!whole || Number.isInteger(n)) ? n : null;
  }

  function seconds(value = '') {
    if (!value.includes(':')) return numeric(value);
    const units = value.trim().split(':');
    if (units.length > 3 || units.some(unit => !/^\d+(?:[.,]\d+)?$/.test(unit))) return null;
    return units.reduce((total, unit) => total * 60 + Number(unit.replace(',', '.')), 0);
  }

  function readVideos(text) {
    const { rows, map } = tableFor(text, 'videos');
    const usedIds = new Set(), videos = [];
    for (const row of rows) {
      const get = key => (row[map[key]] || '').trim();
      const rawId = get('id'), title = get('title');
      if (!(rawId || title) || [rawId, title].some(val => /^(total|grand total|итого|всего|общий итог)$/i.test(val))) continue;
      const duration = seconds(get('duration'));
      const averageTime = seconds(get('averageTime'));
      const average = numeric(get('average')) ?? (duration > 0 && averageTime != null ? averageTime / duration * 100 : null);
      const ctr = numeric(get('ctr'));
      const impressions = numeric(get('impressions'), true), views = numeric(get('views'), true);
      if (ctr == null && average == null && views == null && impressions == null) continue;
      const id = /^[\w-]{11}$/.test(rawId) ? rawId : '';
      const key = id || (title || rawId).toLowerCase();
      if (usedIds.has(key)) throw new Error('duplicateVideos');
      usedIds.add(key);
      videos.push({ id, title: title || rawId, duration, views, impressions, ctr: ctr <= 100 ? ctr : null, average,
        type: normalize(get('type')), source: normalize(get('source')) });
      if (videos.length > 2000) throw new Error('tooManyRows');
    }
    if (!videos.some(video => video.ctr != null || video.average != null)) throw new Error('noMetrics');
    return videos;
  }

  function readCurve(text) {
    const { rows, map } = tableFor(text, 'curve');
    const relative = map.elapsed !== undefined || map.elapsedRatio !== undefined;
    const byPosition = new Map(), ids = new Set();
    for (const row of rows) {
      const id = (row[map.id] || '').trim();
      if (/^[\w-]{11}$/.test(id)) ids.add(id);
      const time = row[relative ? (map.elapsedRatio ?? map.elapsed) : map.seconds];
      const yText = row[map.retentionRatio ?? map.retention];
      const x = relative ? numeric(time) : seconds(time);
      const y = numeric(yText);
      if (x == null || y == null) continue;
      const position = x * (map.elapsedRatio !== undefined && !time.includes('%') ? 100 : 1);
      const percent = y * (map.retentionRatio !== undefined && !yText.includes('%') ? 100 : 1);
      if (byPosition.has(position) && byPosition.get(position) !== percent) throw new Error('multiCurve');
      if ((!relative || position <= 100) && percent <= 500) byPosition.set(position, percent);
    }
    const points = [...byPosition].sort((a, b) => a[0] - b[0]);
    if (points.length < 3) throw new Error('noCurve');
    if (ids.size > 1) throw new Error('multiCurve');
    return { relative, points, videoId: [...ids][0] || null };
  }

  function median(values) {
    values.sort((a, b) => a - b);
    const i = Math.floor(values.length / 2);
    return values.length % 2 ? values[i] : (values[i - 1] + values[i]) / 2;
  }

  function analyze(video, videos) {
    const peers = videos.filter(other => other !== video && other.type === video.type && other.source === video.source &&
      other.duration > 0 && video.duration > 0 && other.duration >= video.duration / 1.5 && other.duration <= video.duration * 1.5);
    const compare = (metric, base, minimum, gap, ratio) => {
      const sample = peers.filter(v => v[metric] != null && v[base] >= minimum).map(v => v[metric]);
      const typical = sample.length >= 5 ? median(sample) : null;
      const ready = typical != null && video[metric] != null && video[base] >= minimum;
      return { typical, count: sample.length, ready, low: ready && video[metric] <= typical - gap && video[metric] <= typical * ratio };
    };
    const ctr = compare('ctr', 'impressions', 1000, 0.5, 0.8);
    const retention = compare('average', 'views', 100, 5, 0.9);
    const diagnosis = ctr.low && retention.low ? 'both' : ctr.low ? 'packaging' : retention.low ? 'retention' :
      ctr.ready && retention.ready ? 'typical' : 'insufficient';
    return { ctr, retention, diagnosis };
  }

  function introValue(curve, duration) {
    if (curve.relative && !(duration > 30)) return null;
    const points = curve.points.map(([x, y]) => [curve.relative ? x * duration / 100 : x, y]);
    const i = points.findIndex(([x]) => x >= 30 - 0.00001);
    if (i < 0) return null;
    const [right, end] = points[i];
    if (Math.abs(right - 30) < 0.00001) return end;
    if (i === 0) return null;
    const [left, start] = points[i - 1];
    if (right - left > 10) return null;
    return start + (end - start) * (30 - left) / (right - left);
  }

  function largestDrop(points, duration, relative) {
    const end = duration > 0 ? duration : points.at(-1)[0];
    const window = relative ? 5 : Math.min(10, Math.max(2, end / 12));
    let best = null, j = 1;
    for (const [i, [start, initial]] of points.entries()) {
      j = Math.max(j, i + 1);
      while (j < points.length && points[j][0] - start < window) j++;
      if (j >= points.length || points[j][0] > end * 0.95) break;
      const [stop, final] = points[j];
      const drop = initial - final;
      if (stop - start <= 2 * window && drop >= 5 && (!best || drop > best.drop)) best = { start, stop, drop };
    }
    return best;
  }

  function decodeTable(bytes) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { return new TextDecoder('windows-1251').decode(bytes); }
  }

  function zipEntries(buffer) {
    const view = new DataView(buffer);
    const bytes = new Uint8Array(buffer);
    const u16 = at => view.getUint16(at, true), u32 = at => view.getUint32(at, true);
    const first = Math.max(0, bytes.length - 65557);
    let end = bytes.length - 22;
    while (end >= first && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--;
    if (end < first || u16(end + 4) || u16(end + 6) || u16(end + 8) !== u16(end + 10)) throw new Error('invalidZip');
    const count = u16(end + 10), sizeOfDirectory = u32(end + 12), start = u32(end + 16);
    if (count > 128 || start + sizeOfDirectory > end) throw new Error('invalidZip');
    const entries = [];
    let at = start;
    for (let i = 0; i < count; i++) {
      if (at + 46 > start + sizeOfDirectory || u32(at) !== 0x02014b50) throw new Error('invalidZip');
      const flags = u16(at + 8), method = u16(at + 10);
      const packed = u32(at + 20), size = u32(at + 24), nameSize = u16(at + 28);
      const next = at + 46 + nameSize + u16(at + 30) + u16(at + 32), local = u32(at + 42);
      if (next > start + sizeOfDirectory) throw new Error('invalidZip');
      const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameSize)).split(/[\\/]/).at(-1);
      if (/\.(csv|tsv)$/i.test(name)) {
        if (local + 30 > start || u32(local) !== 0x04034b50) throw new Error('invalidZip');
        const offset = local + 30 + u16(local + 26) + u16(local + 28);
        if (offset + packed > start || (flags & 1) || ![0, 8].includes(method)) throw new Error('invalidZip');
        entries.push({ name, method, size, data: bytes.subarray(offset, offset + packed) });
      }
      at = next;
    }
    return entries;
  }

  async function unpack(entry) {
    if (entry.size > FILE_LIMIT) throw new Error('fileLarge');
    if (entry.method === 0) {
      if (entry.data.length !== entry.size) throw new Error('invalidZip');
      return entry.data;
    }
    let decoder;
    try { decoder = new DecompressionStream('deflate-raw'); }
    catch { throw new Error('zipUnsupported'); }
    const reader = new Blob([entry.data]).stream().pipeThrough(decoder).getReader();
    const data = new Uint8Array(entry.size);
    let offset = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (offset + value.length > data.length) {
          await reader.cancel();
          throw new Error('invalidZip');
        }
        data.set(value, offset);
        offset += value.length;
      }
    } catch { throw new Error('invalidZip'); }
    finally { reader.releaseLock(); }
    if (offset !== data.length) throw new Error('invalidZip');
    return data;
  }

  async function readFile(file, kind) {
    if (file.size > FILE_LIMIT) throw new Error('fileLarge');
    const parse = kind === 'videos' ? readVideos : readCurve;
    const buffer = await file.arrayBuffer();
    if (!/\.zip$/i.test(file.name)) return parse(decodeTable(new Uint8Array(buffer)));
    const priority = entry => /(^table data|данные таблицы)/i.test(entry.name) ? 0 : /chart|график|retention|удержан/i.test(entry.name) ? 2 : 1;
    const entries = zipEntries(buffer).sort((a, b) => kind === 'videos' ? priority(a) - priority(b) : priority(b) - priority(a));
    if (!entries.length) throw new Error('emptyZip');
    let total = 0, reason;
    for (const entry of entries) {
      total += entry.size;
      if (total > FILE_LIMIT * 2) throw new Error('fileLarge');
      try { return parse(decodeTable(await unpack(entry))); }
      catch (error) {
        if (['invalidZip', 'zipUnsupported', 'fileLarge'].includes(error.message)) throw error;
        if (!reason || error.message === 'duplicateVideos') reason = error;
      }
    }
    throw reason;
  }

  const messages = {
    ru: {
      loading: 'Читаю файл…', loaded: 'Роликов в таблице', curveLoaded: 'График удержания загружен.',
      noVideoTable: 'Не нашёл таблицу по роликам. Выбери в Studio разбивку «Контент» и экспортируй показатели по видео.',
      noMetrics: 'В таблице нет значений CTR или среднего процента просмотра. Добавь эти показатели в Studio и выгрузи файл снова.',
      duplicateVideos: 'Один ролик встречается несколько раз. Выгрузи таблицу с одной строкой на видео, без разбивки по дням или источникам.',
      invalidCsv: 'В CSV повреждены кавычки. Скачай файл из Studio заново.',
      noCurve: 'Не нашёл график удержания. Нужна таблица с позицией в ролике и процентом удержания.',
      multiCurve: 'В файле несколько графиков. Выгрузи удержание одного ролика без разбивок.',
      wrongCurve: 'Этот график из другого ролика. Сначала выбери нужный ролик.',
      strongestDrop: 'Заметный спад', pp: 'п. п.',
      invalidZip: 'Архив повреждён или в другом формате. Попробуй загрузить CSV из него.',
      emptyZip: 'В архиве не нашёл таблиц CSV или TSV.', zipUnsupported: 'Этот браузер не читает ZIP. Загрузи CSV из архива.',
      fileLarge: 'Максимальный размер файла 12 МБ. Сократи период или выгрузи меньше роликов.',
      tooManyRows: 'В таблице больше 2 000 роликов. Сократи период выгрузки.', failed: 'Не удалось прочитать файл.',
      packaging: 'В первую очередь проверь обложку и название',
      retention: 'В первую очередь проверь ролик после клика',
      both: 'Стоит проверить упаковку и сам ролик', typical: 'CTR и удержание в пределах сравнения',
      insufficient: 'Пока мало данных для общего вывода',
      explainPackaging: 'CTR заметно ниже медианы сопоставимых роликов. Сверь источники трафика и проверь, ясно ли обложка и название обещают зрителю пользу.',
      explainRetention: 'Средний процент просмотра ниже медианы сопоставимых роликов. Посмотри первые 30 секунд и места падения на графике удержания.',
      explainBoth: 'CTR и средний процент просмотра ниже медиан. Проверь, совпадает ли обещание обложки и названия с началом ролика.',
      explainTypical: 'Заметного отставания по этим двум показателям в этой таблице нет.',
      explainInsufficient: 'Для оценки нужны пять похожих роликов и достаточное число показов или просмотров.',
      median: 'Медиана', peers: 'роликов в сравнении', insufficientPeers: 'Мало сопоставимых роликов', needImpressions: 'Для оценки нужно от 1 000 показов',
      needViews: 'Для оценки нужно от 100 просмотров', missingMetric: 'В файле нет значения',
      coverage: 'Сравнение по видео похожей длины, типа и источника, если эти поля есть. Для полезного сравнения выгружай один период, формат и источник трафика.',
      perVideo: 'Видео', impressions: 'Показы', views: 'Просмотры', ctr: 'CTR', average: 'Средний процент просмотра',
      at30: 'Удержание на отметке 0:30', position: 'Позиция в ролике, %', time: 'Время в ролике', curve: 'Удержание, %',
      fileFor: 'График для видео', noDuration: 'В таблице нет длительности. График показан в процентах от длины ролика.',
    },
    en: {
      loading: 'Reading the file…', loaded: 'Videos in the table', curveLoaded: 'Retention chart loaded.',
      noVideoTable: 'No per-video table found. Choose the Content breakdown in Studio and export the metrics by video.',
      noMetrics: 'This table has no CTR or average view percentage values. Add these metrics in Studio and export again.',
      duplicateVideos: 'A video appears on more than one row. Export one row per video without a date or traffic-source breakdown.',
      invalidCsv: 'The CSV contains an unclosed quote. Export it from Studio again.',
      noCurve: 'No retention chart found. Import a table containing video position and audience retention percentage.',
      multiCurve: 'This file contains multiple curves. Export retention for one video without breakdowns.',
      wrongCurve: 'This chart belongs to a different video. Select that video first.',
      strongestDrop: 'Largest drop', pp: 'pp',
      invalidZip: 'The archive is damaged or unsupported. Try importing the CSV inside it.',
      emptyZip: 'No CSV or TSV tables found in the archive.', zipUnsupported: 'This browser cannot read this ZIP. Import the CSV inside it.',
      fileLarge: 'The file limit is 12 MB. Export a shorter period or fewer videos.',
      tooManyRows: 'This table contains more than 2,000 videos. Export a shorter period.', failed: 'Could not read the file.',
      packaging: 'Check the thumbnail and title first', retention: 'Check what happens after the click first',
      both: 'Check the packaging and the video', typical: 'CTR and retention are in line with the sample',
      insufficient: 'Too little data for an overall finding',
      explainPackaging: 'CTR is below the median for comparable videos. Check traffic sources and see whether the thumbnail and title make a clear promise.',
      explainRetention: 'Average view percentage is below the median for comparable videos. Check the first 30 seconds and drops in the retention chart.',
      explainBoth: 'CTR and average view percentage are below their medians. Check whether the opening delivers the promise of the thumbnail and title.',
      explainTypical: 'Neither metric is meaningfully below the median in this table.',
      explainInsufficient: 'The comparison requires five similar videos and enough impressions or views.',
      median: 'Median', peers: 'comparison videos', insufficientPeers: 'Too few comparable videos', needImpressions: 'At least 1,000 impressions needed',
      needViews: 'At least 100 views needed', missingMetric: 'No value in the file',
      coverage: 'The comparison matches videos by length, type, and traffic source when those columns exist. Export one time period, format, and traffic source for a fair comparison.',
      perVideo: 'Video', impressions: 'Impressions', views: 'Views', ctr: 'CTR', average: 'Average percentage viewed',
      at30: 'Retention at 0:30', position: 'Video position, %', time: 'Video time', curve: 'Retention, %',
      fileFor: 'Chart for video', noDuration: 'No duration in the table. The chart shows position as a percentage of the video.',
    },
  };

  function setup() {
    const panel = document.getElementById('studioPanel');
    if (!panel) return;
    const $ = selector => panel.querySelector(selector);
    const english = document.documentElement.lang === 'en';
    const words = messages[english ? 'en' : 'ru'];
    const count = new Intl.NumberFormat(english ? 'en' : 'ru');
    const decimal = new Intl.NumberFormat(english ? 'en' : 'ru', { maximumFractionDigits: 1 });
    const number = value => value == null ? '—' : count.format(value);
    const percent = value => value == null ? '—' : decimal.format(value) + '%';
    const timeLabel = value => Math.floor(value / 60) + ':' + String(Math.floor(value % 60)).padStart(2, '0');
    const videoFile = $('#studioVideoFile'), curveFile = $('#studioCurveFile');
    const select = $('#studioVideo'), rows = $('#studioRows'), result = $('#studioResult');
    const clear = $('#studioClear'), output = $('#studioStatus'), curveStatus = $('#studioCurveStatus');
    let videos = [], curves = new Map(), fileLoad = 0, curveLoad = 0, chart = null;

    function el(tag, content, className) {
      const node = document.createElement(tag);
      if (content != null) node.textContent = content;
      if (className) node.className = className;
      return node;
    }

    function metric(label, value, comparison, base, need) {
      const card = el('div', null, 'studio-metric');
      const note = value == null ? words.missingMetric : base === null || base < need.minimum ? need.text :
        comparison.typical == null ? words.insufficientPeers :
        [words.median + ' ' + percent(comparison.typical), comparison.count + ' ' + words.peers].join(' · ');
      card.append(el('small', label), el('strong', percent(value), comparison.low ? 'studio-low' : ''), el('small', note, 'hint'));
      return card;
    }

    function drawCurve(curve, video) {
      const box = $('#studioChart'), summary = $('#studioIntro');
      if (chart) { chart.destroy(); chart = null; }
      box.hidden = !curve;
      if (!curve) return;
      const intro = introValue(curve, video.duration);
      const useTime = !curve.relative || video.duration > 0;
      const coordinates = curve.points.map(([x, y]) => [curve.relative && useTime ? x * video.duration / 100 : x, y]);
      const drop = largestDrop(coordinates, useTime ? video.duration : 100, !useTime);
      const position = value => useTime ? timeLabel(value) : percent(value);
      summary.textContent = [words.fileFor + ' · ' + video.title,
        intro == null ? '' : words.at30 + ' ' + percent(intro),
        drop ? words.strongestDrop + ' ' + position(drop.start) + '–' + position(drop.stop) + ' (−' + decimal.format(drop.drop) + ' ' + words.pp + ')' : '',
        useTime ? '' : words.noDuration].filter(Boolean).join(' · ');
      if (typeof Chart === 'undefined') return;
      const points = coordinates.map(([x, y]) => ({ x, y }));
      const style = getComputedStyle(panel);
      const color = style.getPropertyValue('--primary').trim() || '#2f5bff';
      const muted = style.getPropertyValue('--muted').trim() || '#64748b';
      chart = new Chart($('#studioCanvas'), {
        type: 'line',
        data: { datasets: [{ data: points, label: words.curve, borderColor: color, pointRadius: 0, pointHitRadius: 8, borderWidth: 2 }] },
        options: {
          normalized: true, animation: false, maintainAspectRatio: false, plugins: { legend: { display: false } },
          scales: {
            x: { type: 'linear', min: 0, title: { display: true, text: useTime ? words.time : words.position, color: muted },
              ticks: { color: muted, callback: value => useTime ? timeLabel(value) : value + '%' } },
            y: { min: 0, suggestedMax: 100, ticks: { color: muted, callback: value => value + '%' } },
          },
        },
      });
    }

    function showVideo() {
      const index = Number(select.value), video = videos[index];
      if (!video) return;
      const comparison = analyze(video, videos);
      $('#studioDiagnosis').textContent = words[comparison.diagnosis];
      const explanation = {
        packaging: 'explainPackaging', retention: 'explainRetention', both: 'explainBoth',
        typical: 'explainTypical', insufficient: 'explainInsufficient',
      };
      $('#studioExplanation').textContent = words[explanation[comparison.diagnosis]];
      $('#studioMetrics').replaceChildren(
        metric(words.ctr, video.ctr, comparison.ctr, video.impressions, { minimum: 1000, text: words.needImpressions }),
        metric(words.average, video.average, comparison.retention, video.views, { minimum: 100, text: words.needViews }),
      );
      $('#studioCoverage').textContent = words.coverage;
      curveStatus.textContent = '';
      drawCurve(curves.get(index), video);
    }

    function renderTable() {
      const picks = videos.map((video, index) => {
        const option = el('option', video.title);
        option.value = index;
        return option;
      });
      select.replaceChildren(...picks);
      rows.replaceChildren(...videos.map((video, index) => {
        const row = el('tr');
        const title = el('th');
        title.scope = 'row';
        const button = el('button', video.title, 'link-btn');
        button.type = 'button';
        button.addEventListener('click', () => {
          select.value = index;
          showVideo();
          select.focus();
        });
        title.append(button);
        row.append(title, el('td', number(video.impressions)), el('td', percent(video.ctr)),
          el('td', number(video.views)), el('td', percent(video.average)));
        return row;
      }));
      result.hidden = false;
      showVideo();
    }

    select.addEventListener('change', showVideo);
    clear.addEventListener('click', () => {
      fileLoad++; curveLoad++;
      videos = []; curves.clear();
      videoFile.value = ''; curveFile.value = '';
      output.textContent = ''; curveStatus.textContent = '';
      result.hidden = true; clear.hidden = true;
      rows.replaceChildren(); select.replaceChildren();
      if (chart) { chart.destroy(); chart = null; }
      videoFile.focus();
    });
    videoFile.addEventListener('change', async () => {
      const file = videoFile.files[0];
      if (!file) return;
      const attempt = ++fileLoad;
      output.textContent = words.loading;
      try {
        const imported = await readFile(file, 'videos');
        if (attempt !== fileLoad) return;
        videos = imported.sort((a, b) => (b.impressions ?? b.views ?? 0) - (a.impressions ?? a.views ?? 0));
        curves = new Map();
        curveLoad++;
        renderTable();
        clear.hidden = false;
        output.textContent = words.loaded + ' · ' + number(videos.length);
      } catch (error) {
        if (attempt === fileLoad) output.textContent = words[error.message] || words.failed;
      } finally {
        if (attempt === fileLoad) videoFile.value = '';
      }
    });
    curveFile.addEventListener('change', async () => {
      const file = curveFile.files[0];
      if (!file || !videos.length) return;
      const index = Number(select.value), attempt = ++curveLoad;
      curveStatus.textContent = words.loading;
      try {
        const curve = await readFile(file, 'curve');
        if (attempt !== curveLoad) return;
        if (curve.videoId && videos[index].id && curve.videoId !== videos[index].id) throw new Error('wrongCurve');
        curves.set(index, curve);
        showVideo();
        if (index === Number(select.value)) curveStatus.textContent = words.curveLoaded;
      } catch (error) {
        if (attempt === curveLoad && index === Number(select.value)) curveStatus.textContent = words[error.message] || words.failed;
      } finally {
        if (attempt === curveLoad) curveFile.value = '';
      }
    });
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = { readVideos, readCurve, readFile, analyze, introValue, largestDrop };
  }
  if (typeof document !== 'undefined') setup();
})();
