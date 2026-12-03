"""
Проверка данных перед выдачей отчёта по нише.

1. Сверка цифр: просмотры и подписчики из списков YouTube сравниваются со страницами самих видео.
2. Подозрительные каналы: подписчиков больше, чем могли дать просмотры (накрутка или удалённые видео) —
   такие каналы не считаются «молодыми растущими».
3. Спрос — по двум выборкам: весь поиск и только каналы ниши.
4. Устойчивость оценки: пересчёт на 300 случайных подвыборках → диапазон.
5. Полнота: сколько каналов и запросов реально загрузилось.
"""
import random
import statistics
from concurrent.futures import ThreadPoolExecutor


def clamp(x):
    return max(0.0, min(100.0, x))


def logscore(v, lo, hi):
    import math
    if not v or v <= lo:
        return 0.0
    if v >= hi:
        return 100.0
    return 100 * (math.log10(v) - math.log10(lo)) / (math.log10(hi) - math.log10(lo))


RISING = 55
SCORE_VERSION = 2


def unique_videos(entries):
    """Один ролик в выборке. При повторе сохраняем известные данные."""
    videos = {}
    for e in entries:
        if not e or not e.get("id"):
            continue
        key = e["id"]
        if key not in videos:
            videos[key] = dict(e)
        elif videos[key].get("view_count") is None and e.get("view_count") is not None:
            videos[key].update({k: v for k, v in e.items() if v is not None})
    return list(videos.values())


def data_sufficient(channels, views):
    return len(channels) >= 3 and len(views) >= 5


def niche_verdict(overall):
    if overall is None:
        return "Мало проверенных данных для оценки ниши. Попробуйте другой запрос или добавьте каналы-примеры."
    if overall >= 70:
        return "Отличная ниша: спрос есть, новички реально растут. Заходить стоит."
    if overall >= 55:
        return "Хорошая ниша с рабочей точкой входа. Нужен свой угол подачи."
    if overall >= 40:
        return "Средне: либо высокая конкуренция, либо мало растущих новичков. Ищите подниши."
    return "Слабая точка входа: ниша занята крупными каналами или спрос низкий."


def niche_scores(rel, views):
    """Оценка по просмотрам и каналам ниши. Доход показывается отдельно."""
    young = [r for r in rel if r.get("young")]
    young_rising = [r for r in young if (r.get("rising_score") or 0) >= RISING]
    med_views = statistics.median(views) if views else 0
    subs = [r["subs"] for r in rel if r.get("subs") is not None]
    big = sum(s >= 500_000 for s in subs) / len(subs) if subs else None
    med_subs = statistics.median(subs) if subs else None
    demand = logscore(med_views, 1e3, 1e6)
    known = len(subs)
    competition = None
    if known >= 3 and known * 5 >= len(rel) * 3:
        competition = clamp(0.6 * big * 100 + 0.4 * logscore(med_subs, 1e4, 5e6))
    window = clamp(len(young_rising) / max(len(rel), 1) * 250)
    freshness = clamp(len(young) / max(len(rel), 1) * 200)
    overall = (6 * demand + 5 * (100 - competition) + 6 * window) / 17 if competition is not None else None
    return {"demand": demand, "competition": competition, "window": window,
            "freshness": freshness, "overall": overall, "med_views": med_views, "med_subs": med_subs,
            "big_share": big, "subs_known": known, "young": young, "young_rising": young_rising}


def competition_check(stats, total):
    state = "bad" if stats["competition"] is None else "ok" if stats["subs_known"] == total else "warn"
    detail = f"Число подписчиков известно у {stats['subs_known']} из {total} каналов"
    if state == "bad":
        detail += ". Для оценки нужны данные минимум по 3 каналам и 60% выборки."
    return {"key": "competition", "title": "Данные для оценки конкуренции", "state": state, "detail": detail}


def bootstrap(rel, views, n=300, seed=11):
    """Диапазон при другой выборке с той же долей известных подписчиков."""
    if niche_scores(rel, views)["overall"] is None:
        return None
    known = [r for r in rel if r.get("subs") is not None]
    missing = [r for r in rel if r.get("subs") is None]
    rnd = random.Random(seed)
    vals = []
    for _ in range(n):
        rs = rnd.choices(known, k=len(known)) + rnd.choices(missing, k=len(missing))
        vs = rnd.choices(views, k=len(views))
        vals.append(niche_scores(rs, vs)["overall"])
    vals.sort()
    return [round(vals[int(0.1 * n)]), round(vals[int(0.9 * n) - 1])]


def suspicious(r):
    """Подписчиков больше, чем могли дать видео канала: накрутка или удалённые ролики."""
    subs = r.get("subs") or 0
    allv = r.get("total_views_all")  # все просмотры канала со страницы «О канале»
    if subs >= 3000 and allv is not None and allv < subs:
        return f"подписчиков ({num(subs)}) больше, чем просмотров за всю историю канала ({num(allv)}) — похоже на накрутку"
    total = r.get("total_views_sample") or 0
    if subs < 3000 or r.get("videos_capped") or not r.get("videos"):
        return None
    if total < subs:
        return f"подписчиков ({num(subs)}) больше, чем просмотров у всех видео ({num(total)}) — накрутка или удалённые ролики"
    if total < 3 * subs and (r.get("median_views") or 0) < 0.02 * subs:
        return "просмотров очень мало для такого числа подписчиков — похоже на накрутку или перезапуск канала"
    return None


def crosscheck(channels, video_info, workers=4, per_channel=2):
    """Сверить цифры из списков со страницами видео. Возвращает результаты по каналам."""
    jobs = []
    for r in channels:
        ents = {e.get("id"): e for e in (r.get("_ents") or []) if e and e.get("id")}
        pick = [h["id"] for h in (r.get("hit_videos") or [])[:1] if h.get("id") in ents]
        rest = [i for i, e in ents.items() if i not in pick and (e.get("view_count") or 0) > 0]
        if rest:
            pick.append(rest[min(len(rest) - 1, 4)])  # свежий, но уже набравший просмотры ролик
        for vid in pick[:per_channel]:
            jobs.append((r, vid, ents[vid].get("view_count")))
    if not jobs:
        return []

    def one(j):
        r, vid, listed = j
        try:
            info = video_info(vid) or {}
        except Exception:
            info = {}
        return r, vid, listed, info
    # не дольше полутора минут: если YouTube тормозит, сверяем то, что успело загрузиться
    from concurrent.futures import wait as _wait
    ex = ThreadPoolExecutor(workers)
    fs = [ex.submit(one, j) for j in jobs]
    _wait(fs, timeout=90)
    ex.shutdown(wait=False, cancel_futures=True)
    got = [f.result() if f.done() and not f.cancelled() and f.exception() is None else (j[0], j[1], j[2], {}) for f, j in zip(fs, jobs)]
    out = {}
    for r, vid, listed, info in got:
        o = out.setdefault(r["id"], {"id": r["id"], "title": r["title"], "videos": 0, "failed": 0,
                                     "max_diff": 0.0, "subs_diff": None, "wrong_channel": False})
        exact = info.get("view_count")
        if info.get("channel_id") and r.get("id") and info["channel_id"] != r["id"]:
            o["wrong_channel"] = True
        if exact is None:
            o["failed"] += 1
            continue
        o["videos"] += 1
        if listed is not None and max(listed, exact):
            o["max_diff"] = max(o["max_diff"], abs(exact - listed) / max(exact, listed))
        fs = info.get("channel_follower_count")
        if fs and r.get("subs"):
            o["subs_diff"] = abs(fs - r["subs"]) / max(fs, r["subs"])
            o["subs_exact"] = fs
    return list(out.values())


def level_of(checks):
    # «низкая» — только если не хватает самих данных; большой разброс оценки — это «средняя»
    bad = sum(1 for c in checks if c["state"] == "bad" and c.get("key") in ("relevant", "crosscheck", "loaded", "competition"))
    warn = sum(1 for c in checks if c["state"] in ("warn", "bad"))
    if bad:
        return "низкая"
    return "средняя" if warn >= 2 else "высокая"


def pct(x):
    return f"{round(100 * x)}%"


def num(x):
    return f"{int(x):,}".replace(",", "\u00a0")
