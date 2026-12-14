"""Evidence-based discovery of low-entry YouTube niches from public listings."""
import datetime as dt
import re
import statistics
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

import analyzer as A
import niche
import topics
import verify

MAX_AGE = 730
MAX_SUBS = 10_000
ACTIVE_DAYS = 90
FRESH_DAYS = 30
MAX_DIRECT = 5
MIN_RESULTS = 6
VERIFY_TOPICS = 5
MAX_CHANNELS_PER_TOPIC = 9
LANGUAGE = niche.ylang_for("en", "US")


@dataclass(frozen=True)
class Topic:
    ru: str
    en: str
    queries: tuple
    terms: tuple
    angle_ru: str
    angle_en: str


TOPICS = (
    Topic("Заброшенные олимпийские объекты", "Abandoned Olympic venues",
          ("abandoned Olympic venues", "Olympic stadiums left behind"),
          (("olympic", "olympics"), ("abandoned", "forgotten", "left to rot", "rotted", "derelict", "unused")),
          "Выберите одну площадку и выясните, кто должен был пользоваться ею после Игр и что получилось.",
          "Pick one venue and follow who was supposed to use it after the Games and what actually happened."),
    Topic("Отменённые скоростные железные дороги", "Cancelled high-speed rail projects",
          ("failed high speed rail projects documentary", "cancelled high speed railway projects"),
          (("high speed rail", "high speed railway", "bullet train", "hs2"),
           ("failed", "failure", "cancelled", "canceled", "scrapped", "over budget", "cut in half", "collapse", "to nowhere")),
          "Возьмите один маршрут и покажите решение, после которого план начал разваливаться.",
          "Take one route and identify the decision that set the plan on a different course."),
    Topic("Аэропорты, построенные впустую", "Airports built but barely used",
          ("ghost airports that failed documentary", "empty airports built but never used"),
          (("airport", "airports"), ("ghost", "empty", "unused", "abandoned", "failed", "never opened", "nobody uses")),
          "Сравните прогноз пассажиропотока одного аэропорта с тем, сколько рейсов он действительно получил.",
          "Compare the passenger forecast for one airport with the flights it actually attracted."),
    Topic("Заброшенные атомные станции", "Abandoned nuclear power plants",
          ("abandoned nuclear power plants documentary", "unfinished nuclear power stations cancelled"),
          (("nuclear", "reactor"), ("plant", "station", "reactor"), ("abandoned", "unfinished", "cancelled", "canceled", "never finished", "never opened")),
          "Проследите один недостроенный реактор от первого обещания до решения об остановке.",
          "Follow one unfinished reactor from its original promise to the decision to stop construction."),
    Topic("Неудачные города одного работодателя", "Company towns that failed",
          ("failed company towns documentary", "abandoned company towns history"),
          (("company town", "company towns", "company city", "mining town", "mill town"),
           ("failed", "collapsed", "collapse", "abandoned", "ghost", "disappeared", "shut down")),
          "Покажите через судьбу одного города, что меняется, когда уезжает единственный крупный работодатель.",
          "Follow one town to see what changes when its biggest employer leaves."),
    Topic("История суверенных фондов", "How sovereign wealth funds started",
          ("sovereign wealth fund history documentary", "how sovereign wealth funds made countries rich"),
          (("sovereign wealth fund", "sovereign wealth funds", "oil fund", "oil funds"),),
          "Разберите одно первое вложение фонда и объясните, какие правила за ним стояли.",
          "Trace one of a fund’s first investments and explain the rules behind the decision."),
    Topic("История затоплений городов", "Engineering lessons from city floods",
          ("city flood protection failure documentary", "levee failure city flood engineering documentary"),
          (("flood", "floods", "flooding", "levee", "levees"), ("city", "cities", "levee", "levees", "flood protection", "flood barrier")),
          "Восстановите по карте путь воды и покажите, где защита города дала сбой.",
          "Map the water’s route through one city and show where its defenses failed."),
    Topic("Археология со спутника", "Archaeological discoveries from satellites",
          ("satellite archaeology discoveries documentary", "lost sites discovered from satellites history"),
          (("satellite", "satellites", "lidar"), ("archaeology", "archaeologists", "ruins", "ancient", "lost city", "ancient sites")),
          "Начните с того, что было видно на снимке, и покажите, как находку проверили на земле.",
          "Start with what the image revealed, then show how researchers checked it on the ground."),
    Topic("Инвазивные виды на островах", "Invasive species on islands",
          ("invasive species islands documentary history", "how invasive animals changed islands"),
          (("invasive", "introduced"), ("island", "islands")),
          "Возьмите один остров и объясните, какое решение человека запустило цепочку изменений.",
          "Pick one island and trace the changes back to the human decision that started them."),
    Topic("Провалившиеся компьютерные платформы", "Forgotten computer platforms",
          ("failed personal computer platforms history documentary", "forgotten operating systems computer history"),
          (("operating system", "computer", "computers", "pc"), ("forgotten", "failed", "failure", "discontinued", "killed", "lost", "abandoned")),
          "Выберите одну систему и покажите, в какой момент её преимущества перестали быть важны покупателям.",
          "Pick one system and identify the moment its advantages stopped mattering to buyers."),
    Topic("Заброшенные судоходные каналы", "Abandoned navigation canals",
          ("abandoned shipping canals engineering documentary", "failed canal projects history documentary"),
          (("canal", "canals"), ("abandoned", "failed", "unfinished", "unused", "cancelled", "canceled", "forgotten")),
          "Сопоставьте исходный маршрут одного канала с транспортной альтернативой, которая изменила его судьбу.",
          "Compare one canal’s original route with the competing transport option that changed its prospects."),
    Topic("Недостроенные метрополитены", "Unfinished subways",
          ("abandoned unfinished subway tunnels", "metro systems that were never built documentary"),
          (("subway", "subways", "metro", "underground railway"), ("abandoned", "unfinished", "cancelled", "canceled", "never built", "never opened")),
          "Возьмите один недостроенный участок и проверьте, почему его остановили именно тогда.",
          "Take one unfinished section and find out why work stopped at that point."),
)


def matches(topic, title):
    words = " " + " ".join(re.findall(r"[a-z0-9]+", (title or "").lower())) + " "
    return all(any(" " + term + " " in words for term in alternatives) for alternatives in topic.terms)


def relevant(topic, rows):
    return [v for v in rows if v.get("format") == "long" and v.get("channel_id") and matches(topic, v.get("title"))]


def channel_profile(cid):
    return A.analyze_channel(f"https://www.youtube.com/channel/{cid}", 32, lang=LANGUAGE, only="long")


def age_days(entry, today):
    day = A._entry_date(entry)
    return (today - day).days if day else None


def comparable_views(entries, video_id, age, today):
    """Nearby publication dates reduce the effect of older videos accumulating more views."""
    views = []
    for peer in entries:
        days = age_days(peer, today)
        if (peer["id"] != video_id and peer.get("view_count") is not None and days is not None
                and max(1, age - 10) <= days <= age + 10):
            views.append(peer["view_count"])
    median = statistics.median(views) if len(views) >= 4 else None
    return median, len(views)


def find_breakout(topic, channel, today):
    # When YouTube gives a creation date, use it to catch older channels that restarted.
    age_of_channel = channel.get("age_days") if channel.get("age_exact") else None
    if channel.get("joined"):
        age_of_channel = (today - dt.date.fromisoformat(channel["joined"])).days
    if (age_of_channel is None or not 0 <= age_of_channel <= MAX_AGE or channel.get("lang") != "en"
            or channel.get("subs") is None or channel["subs"] > MAX_SUBS):
        return None, False
    entries = verify.unique_videos(v for v in channel["_ents"] if A.video_format(v, "videos") == "long")
    candidates = []
    for video in entries:
        age = age_days(video, today)
        if (age is not None and 0 <= age <= FRESH_DAYS + 10 and (video.get("view_count") or 0) >= 1000
                and matches(topic, video.get("title"))):
            median, _ = comparable_views(entries, video["id"], max(age, 1), today)
            if median and video["view_count"] >= 1.6 * median:
                candidates.append((video["view_count"] / median, video))
    failed = False
    for _, video in sorted(candidates, key=lambda pair: -pair[0])[:2]:
        exact = A.video_info(video["id"], LANGUAGE)
        date = A._d((exact or {}).get("upload_date"))
        views = (exact or {}).get("view_count")
        if date is None or views is None or (exact or {}).get("channel_id") != channel["id"]:
            failed = True
            continue
        age = (today - date).days
        title = exact.get("title") or video.get("title")
        if not 2 <= age <= FRESH_DAYS or views < 1000 or not matches(topic, title):
            continue
        median, peers = comparable_views(entries, video["id"], age, today)
        if median and views >= 2 * median:
            return {"id": video["id"], "title": title, "channel": channel["title"], "channel_id": channel["id"],
                    "subs": channel["subs"], "channel_age_days": age_of_channel, "views": views,
                    "age_days": age, "published": date.isoformat(), "typical": round(median),
                    "peers": peers, "multiple": round(views / median, 1)}, False
    return None, failed


def evaluate(topic, pool, today):
    active = []
    for channel in pool:
        dates = [age_days(v, today) for v in channel["_ents"] if matches(topic, v.get("title"))]
        recent = sum(age is not None and 0 <= age <= ACTIVE_DAYS for age in dates)
        # Count channels with missing dates conservatively if they could still be active.
        if recent + dates.count(None) >= 2:
            active.append(channel)
    groups = topics.families(pool)
    competition = len({groups[c["id"]] for c in active})
    established = len({groups[c["id"]] for c in active if c.get("subs") is None or c["subs"] >= 100_000})
    if competition > MAX_DIRECT or established > 1:
        return None, False
    by_group = {}
    failed = False
    for channel in pool:
        hit, unavailable = find_breakout(topic, channel, today)
        failed |= unavailable
        if hit:
            group = groups[channel["id"]]
            if group not in by_group or hit["multiple"] > by_group[group]["multiple"]:
                by_group[group] = hit
    if len(by_group) < 2:
        return None, failed
    hits = sorted(by_group.values(), key=lambda v: (-v["multiple"], -v["views"]))
    return {"name": topic.ru, "name_en": topic.en, "idea": topic.angle_ru, "idea_en": topic.angle_en,
            "competitors": competition, "channels_checked": len(pool), "established": established,
            "breakout_channels": len(hits), "hits": hits[:3], "queries": topic.queries}, False


def run(progress=lambda p, m: None):
    today = dt.datetime.now(dt.timezone.utc).date()
    month = A.SEARCH_FILTERS["month"]
    probe_jobs = [(topic, query) for topic in TOPICS for query in topic.queries]
    progress(6, "Ищу свежие ролики по разным направлениям…")
    with ThreadPoolExecutor(4) as workers:
        probes = list(workers.map(lambda item: A.search(item[1], 15, month, LANGUAGE), probe_jobs))
    if sum(len(rows) >= MIN_RESULTS for rows in probes) < len(probes) * 0.75:
        raise ValueError("YouTube не отдал достаточно результатов для подбора. Запрос не списан. Попробуйте позже.")
    shortlist = []
    for index, topic in enumerate(TOPICS):
        pair = probes[index * 2:index * 2 + 2]
        if any(len(rows) < MIN_RESULTS for rows in pair):
            continue
        matching = [relevant(topic, rows) for rows in pair]
        if any(len(rows) < 2 for rows in matching):
            continue
        videos = verify.unique_videos(v for rows in matching for v in rows)
        candidate_channels = {v["channel_id"] for v in videos if (v.get("view_count") or 0) >= 1000}
        month_ids = {v["channel_id"] for v in videos}
        if len(candidate_channels) >= 2 and len(month_ids) <= MAX_CHANNELS_PER_TOPIC:
            shortlist.append((topic, candidate_channels, month_ids))
    shortlist.sort(key=lambda item: (-len(item[1]), len(item[2])))
    progress(38, "Проверяю конкурентов и каналы новичков…")
    recommendations, profiles = [], {}
    verified = unavailable = 0
    chosen = shortlist[:VERIFY_TOPICS]
    for index, (topic, _, month_ids) in enumerate(chosen):
        # Relevance search adds established players the recent search may miss.
        baseline_rows = A.search(topic.queries[0], 18, "", LANGUAGE)
        if len(baseline_rows) < MIN_RESULTS:
            unavailable += 1
            continue
        ids = month_ids | {v["channel_id"] for v in relevant(topic, baseline_rows)}
        if len(ids) > MAX_CHANNELS_PER_TOPIC:
            verified += 1
            continue
        new = sorted(ids - profiles.keys())
        if new:
            with ThreadPoolExecutor(4) as workers:
                profiles.update(zip(new, workers.map(channel_profile, new)))
        available = [profiles[cid] for cid in sorted(ids) if profiles.get(cid)]
        if len(available) != len(ids):
            unavailable += 1
            continue
        row, failed = evaluate(topic, available, today)
        if failed and not row:
            unavailable += 1
        else:
            verified += 1
        if row:
            recommendations.append(row)
        progress(43 + 51 * (index + 1) / len(chosen), f"Проверено направлений: {index + 1} из {len(chosen)}")
    if chosen and not recommendations and unavailable and verified == 0:
        raise ValueError("YouTube не отдал данные каналов или роликов для сверки. Запрос не списан.")
    recommendations.sort(key=lambda row: (row["competitors"], -row["breakout_channels"], -row["hits"][1]["multiple"]))
    progress(100, "Готово")
    return {"type": "top_niches", "recommendations": recommendations[:3], "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(),
            "topics_checked": sum(all(len(rows) >= MIN_RESULTS for rows in probes[i:i+2]) for i in range(0, len(probes), 2)),
            "topics_verified": verified, "topics_unavailable": unavailable, "region": "US", "language": "en", "format": "long"}
