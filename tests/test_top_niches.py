import datetime as dt
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

import access
import top_niches


class TopNicheQuotaTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        database = patch.object(access, "DB_PATH", Path(work.name) / "test.db")
        seed = patch.object(access, "SEED", Path(work.name) / "no-seed.json")
        database.start()
        seed.start()
        self.addCleanup(database.stop)
        self.addCleanup(seed.stop)
        access.init()

    def code(self, owner, days, source="admin"):
        with access._db() as db:
            db.execute("INSERT INTO codes(hash,days,activated_at,source) VALUES(?,?,?,?)",
                       (owner, days, time.time() - 60, source))

    def reserve(self, owner, jid):
        return access.reserve_top_niche_job(jid, owner, "top", {"scan": True})

    def test_limits_apply_for_the_entire_term_without_using_daily_analyses(self):
        for days, limit in [(1, 1), (3, 1), (10, 3), (30, 9)]:
            with self.subTest(days=days):
                owner = f"code-{days}"
                self.code(owner, days)
                for i in range(limit):
                    jid = f"{owner}-{i}"
                    self.assertEqual(self.reserve(owner, jid), jid)
                    access.finish_job(jid, "done")
                self.assertIsNone(self.reserve(owner, owner + "-extra"))
                self.assertEqual(access.usage(owner), 0)
                self.assertEqual(access.top_niche_quota(owner), {"limit": limit, "remaining": 0})
                with access._db() as db:
                    db.execute("UPDATE codes SET activated_at=activated_at-86400 WHERE hash=?", (owner,))
                    db.execute("UPDATE jobs SET created_at=created_at-86400 WHERE code_hash=?", (owner,))
                if days > 1:
                    self.assertEqual(access.top_niche_quota(owner)["remaining"], 0)

    def test_duplicate_starts_share_one_reservation_and_error_releases_it(self):
        self.code("short", 1)
        attempts = [f"request-{i}" for i in range(8)]
        with ThreadPoolExecutor(8) as workers:
            ids = set(workers.map(lambda jid: self.reserve("short", jid), attempts))
        self.assertEqual(len(ids), 1)
        jid, = ids
        self.assertIn(jid, attempts)
        self.assertEqual(access.top_niche_quota("short")["remaining"], 0)
        access.finish_job(jid, "error")
        self.assertEqual(access.top_niche_quota("short")["remaining"], 1)
        self.assertEqual(self.reserve("short", "replacement"), "replacement")
        self.code("new-paid-key", 30)
        self.assertEqual(access.top_niche_quota("new-paid-key")["remaining"], 9)

    def test_lifetime_member_can_start_again_without_admin_privileges(self):
        self.code("lifetime", access.UNLIMITED)
        self.assertEqual(access.top_niche_quota("lifetime"), {"limit": None, "remaining": None})
        self.assertEqual(self.reserve("lifetime", "first"), "first")
        self.assertEqual(self.reserve("lifetime", "duplicate"), "first")
        access.finish_job("first", "done")
        self.assertEqual(self.reserve("lifetime", "second"), "second")
        self.assertEqual(access.usage("lifetime"), 0)

        access.revoke_hash("lifetime")
        self.assertEqual(access.top_niche_quota("lifetime"), {"limit": 0, "remaining": 0})
        self.assertIsNone(self.reserve("lifetime", "revoked"))

    def test_promo_and_expired_keys_have_no_allowance(self):
        self.code("promo", 1, "promo")
        self.code("expired", 1)
        with access._db() as db:
            db.execute("UPDATE codes SET activated_at=0 WHERE hash='expired'")
        self.assertIsNone(self.reserve("promo", "no-promo"))
        self.assertIsNone(self.reserve("expired", "no-expired"))
        self.assertEqual(access.top_niche_quota("admin", admin=True), {"limit": None, "remaining": None})


class DiscoveryTests(unittest.TestCase):
    today = dt.date(2026, 12, 14)
    topic = top_niches.TOPICS[0]

    def entry(self, vid, days, views, title="Abandoned Olympic venues", cid=""):
        return {"id": vid, "title": title, "view_count": views, "format": "long",
                "channel_id": cid, "upload_date": (self.today - dt.timedelta(days=days)).strftime("%Y%m%d")}

    def channel(self, cid, name, subs=1000, hot=4000):
        return {"id": cid, "title": name, "subs": subs, "lang": "en", "age_days": 180, "age_exact": True,
                "_ents": [self.entry(cid + "-hit", 12, hot, cid=cid),
                          *[self.entry(f"{cid}-{i}", 10 + i, 1000, cid=cid) for i in range(5)]]}

    def test_recommendation_requires_two_distinct_small_channels_and_low_competition(self):
        alpha = self.channel("alpha", "Alpha Docs")
        bravo = self.channel("bravo", "Bravo Lens")
        details = {v["id"]: v for c in [alpha, bravo] for v in c["_ents"]}
        with patch.object(top_niches.A, "video_info", side_effect=lambda vid, lang: details[vid]):
            row, failed = top_niches.evaluate(self.topic, [alpha, bravo], self.today)
            self.assertFalse(failed)
            self.assertEqual(row["breakout_channels"], 2)
            self.assertEqual(row["hits"][0]["multiple"], 4)
            self.assertEqual(row["competitors"], 2)
            bravo["title"] = "Alpha Docs Extra"
            self.assertIsNone(top_niches.evaluate(self.topic, [alpha, bravo], self.today)[0])
        crowded = [self.channel(str(i), name, 120_000) for i, name in enumerate(
            ("Birch", "Cedar", "Juniper", "Willow", "Oak", "Alder"))]
        with patch.object(top_niches.A, "video_info") as lookup:
            self.assertIsNone(top_niches.evaluate(self.topic, crowded, self.today)[0])
            lookup.assert_not_called()

    def test_missing_provider_data_cannot_be_reported_as_a_successful_scan(self):
        with patch.object(top_niches.A, "search", return_value=[]):
            with self.assertRaisesRegex(ValueError, "Запрос не списан"):
                top_niches.run()

    def test_unrelated_word_overlap_does_not_count(self):
        self.assertFalse(top_niches.matches(self.topic, "The new Olympic stadium"))
        self.assertFalse(top_niches.matches(self.topic, "An abandoned theme park"))
        self.assertTrue(top_niches.matches(self.topic, "Abandoned venues from the 2004 Olympics"))
