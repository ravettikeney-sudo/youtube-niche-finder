import datetime as dt
import sqlite3
import unittest
from contextlib import contextmanager
from unittest.mock import Mock, patch

import analyzer
import brief
import export
import fresh
import ideas
import molecules
import radar
import reportview
import saturation
import thumbtest
import verify
import watchdiff


class EvidenceTests(unittest.TestCase):
    def test_score_withholds_competition_and_overall_when_subscribers_are_missing(self):
        sample = [{"subs": 700_000}, {"subs": 0}, {"subs": None}, {"subs": None}, {"subs": None}]
        views = [5_000] * 5
        missing = verify.niche_scores(sample, views)
        self.assertEqual(missing["subs_known"], 2)
        self.assertIsNone(missing["competition"])
        self.assertIsNone(missing["overall"])
        self.assertIsNone(verify.bootstrap(sample, views))

        sample[2]["subs"] = 0
        complete = verify.niche_scores(sample, views)
        self.assertEqual(complete["subs_known"], 3)
        self.assertEqual(complete["med_subs"], 0)
        self.assertIsNotNone(complete["competition"])
        self.assertIsNotNone(complete["overall"])
        self.assertNotIn("monet", complete)
        self.assertIsNotNone(verify.bootstrap(sample, views))

    def test_changed_score_formula_is_not_reported_as_growth(self):
        old = {"niche": {"overall": 53, "scores": {"demand": 25}}}
        new = {"niche": {"overall": 64, "score_version": 2, "scores": {"demand": 28}}}
        comparison = watchdiff.diff(old, new)
        self.assertIsNone(comparison["overall_delta"])
        self.assertEqual(comparison["scores_delta"]["demand"], 3)

    def test_thumbnail_pairs_check_each_title_and_keep_unknown_ocr_neutral(self):
        thumbs = [{"n": 1, "score": 80, "text": "21 DAYS", "text_known": True},
                  {"n": 2, "score": 75, "text": "Unknown", "text_known": False}]
        titles = [{"n": 1, "score": 80, "text": "21 days underwater"},
                  {"n": 2, "score": 79, "text": "The Water Ran Out"}]
        pairs = thumbtest.rank_pairs(thumbs, titles)
        self.assertEqual(len(pairs), 4)
        self.assertEqual((pairs[0]["thumb_n"], pairs[0]["title_n"]), (1, 2))
        checks = {(p["thumb_n"], p["title_n"]): p["check"]["ok"] for p in pairs}
        self.assertIs(checks[(1, 1)], False)
        self.assertIs(checks[(1, 2)], True)
        self.assertIsNone(checks[(2, 1)])

    def test_thumbnail_reports_small_secondary_words_when_ocr_is_available(self):
        features = {"faces": 0, "face_pct": 0, "text_known": True, "words": 2, "contrast": 35,
                    "bright": 60, "detail": 10, "_words": [{"w": "CASTLE", "h": 25}, {"w": "secret", "h": 12}]}
        median = {"face_pct": 0, "contrast": 35, "detail": 10, "words": None}
        shares = {"face": 0.5, "text": None}
        with patch.object(thumbtest, "_hue", return_value=None):
            checks, score = thumbtest.thumb_checks(features, None, [], median, shares, None)
            unknown, _ = thumbtest.thumb_checks(dict(features, text_known=False), None, [], median, shares, None)
            clear, clear_score = thumbtest.thumb_checks(
                dict(features, _words=[{"w": "CASTLE", "h": 25}]), None, [], median, shares, None)
        check = next(c for c in checks if c["label"] == "Мелкие слова на телефоне")
        self.assertIn("secret", check["detail"])
        self.assertIsNone(check["ok"])
        self.assertEqual(score, clear_score)
        self.assertFalse(any(c["label"] == check["label"] for c in unknown + clear))

    def test_search_deduplicates_and_keeps_measured_zero(self):
        seen = verify.unique_videos([{"id": "a", "view_count": None}, {"id": "b", "view_count": 0},
                                    {"id": "a", "view_count": 10000}, {"id": "a", "view_count": 10000}])
        self.assertEqual({row["id"]: row["view_count"] for row in seen}, {"a": 10000, "b": 0})
        self.assertFalse(verify.data_sufficient([], [100] * 12))
        self.assertFalse(verify.data_sufficient([{}, {}, {}], []))

    def test_mismatched_channel_is_detected_on_video_page(self):
        listed = {"id": "expected", "title": "Channel", "_ents": [{"id": "a", "view_count": 700}]}
        full = {"id": "a", "channel_id": "another", "upload_date": "20261124", "view_count": 700}
        with patch.object(analyzer, "_extract", return_value=full):
            outcome = verify.crosscheck([listed], analyzer.video_info)
        self.assertTrue(outcome[0]["wrong_channel"])

    def test_format_comes_from_youtube_not_duration(self):
        self.assertEqual(analyzer.video_format({"url": "https://www.youtube.com/shorts/video", "duration": 150}), "shorts")
        self.assertEqual(analyzer.video_format({"duration": 30}, "videos"), "long")
        self.assertEqual(analyzer.video_format({"duration": 150}), "unknown")
        self.assertEqual(analyzer.video_format({"live_status": "was_live"}, "videos"), "live")

    def test_excluded_channel_withdraws_score_without_enough_data(self):
        report = {"niche": {"overall": 75, "rpm_range": [2, 4]}, "competitor": {"title": "Example", "url": "https://example.com/seed"},
                  "channels": [{"id": k, "relevant": True, "url": "https://example.com/" + k}
                               for k in ("a", "b", "c")], "excluded": ["b"],
                  "_score_basis": {"search": [["a", 10], ["a", 20], ["b", 10000], ["b", 10000], ["c", 30]]}}
        edited = reportview.build(report)
        self.assertIsNone(edited["niche"]["overall"])
        self.assertEqual(edited["niche"]["median_search_views"], 20)
        self.assertEqual(edited["niche"]["relevant"], 2)
        self.assertEqual(report["niche"]["overall"], 75)
        self.assertNotIn("_score_basis", edited)
        self.assertIn("Мало проверенных данных", export.niche_md(dict(edited, channels=[])))

    def test_watch_handles_reports_without_a_score(self):
        before = {"niche": {"overall": None, "scores": {"demand": None}}}
        after = {"niche": {"overall": 50, "scores": {"demand": 30}}}
        change = watchdiff.diff(before, after)
        self.assertIsNone(change["overall_delta"])
        self.assertEqual(change["scores_delta"], {})

    def test_legacy_exclusion_preserves_report_without_fake_recalculation(self):
        report = {"niche": {"overall": 65, "rpm_range": [2, 4]}, "excluded": ["a"],
                  "channels": [{"id": "a", "relevant": True}]}
        edited = reportview.build(report)
        self.assertIsNone(edited["niche"]["overall"])
        self.assertIn("старого отчёта", edited["niche"]["verdict"])

    def test_unavailable_ocr_preserves_preview_summary(self):
        report = {"type": "thumbs", "channel": {"title": "Channel"},
                  "comp": {"recipe": {"n": 5, "face_share": 40, "text_share": None}}}
        self.assertTrue(brief.build(report)["items"])

    def test_intro_stops_at_requested_time(self):
        sents = [{"text": "ordinary " * 80 + "Masdar City?"}]
        dur = molecules.timed(sents, 148)
        result = molecules.feats([(0, sents[0]["text"])], dur, "Masdar City", wpm=148)
        self.assertFalse(result["topic15"])
        self.assertFalse(result["q20"])
        self.assertNotIn("Masdar", result["first30"])


class FreshnessTests(unittest.TestCase):
    def test_fresh_ideas_use_measured_same_age_baseline_instead_of_guess(self):
        channel = {"id": "c", "title": "Channel", "url": "https://example.com"}
        clips = [{"id": "fast", "title": "Fast", "views": 5200, "age": 2, "format": "long"},
                 {"id": "slow", "title": "Slow", "views": 5300, "age": 2, "format": "long"}]
        clips += [{"id": f"old{i}", "title": "Older", "views": 1500, "age": 20, "format": "long"} for i in range(4)]
        points = [{"vid": f"old{i}", "age_h": 25, "ts": 60, "precise": 1, "views": 1000} for i in range(4)]
        points += [{"vid": "fast", "age_h": 24, "ts": 100, "precise": 1, "views": 3500},
                   {"vid": "slow", "age_h": 24, "ts": 100, "precise": 1, "views": 500}]
        fast, = fresh.outliers(channel, clips, points)
        self.assertEqual(fast["id"], "fast")
        self.assertEqual(fast["x"], 3.5)
        self.assertEqual(fast["measurement"]["age_h"], 24)
        self.assertEqual(fast["measurement"]["sample_size"], 5)
        self.assertEqual(fast["views"], 5200)
        estimates = fresh.outliers(channel, clips, points[:1])
        self.assertEqual(len(estimates), 2)
        self.assertTrue(all(row["measurement"] is None for row in estimates))

    def test_todays_upload_is_fresh_and_empty_search_is_unknown(self):
        today = dt.date(2026, 11, 25)
        upload = {"id": "x", "title": "Masdar City", "upload_date": "20261125", "view_count": 1000}
        with patch.object(analyzer, "search", return_value=[upload, upload]):
            result = ideas.demand("Masdar City", "en@US", "lat", 100, today)
        self.assertEqual(result["fresh"], 1)
        with patch.object(saturation, "_search_dated", return_value=[]):
            self.assertIsNone(saturation.copies("Masdar City Desert Megaproject"))

    def test_radar_requires_distinct_comparable_videos(self):
        points = [{"vid": str(i), "age_h": 25, "precise": 1, "views": 1000} for i in range(4)]
        self.assertEqual(radar.measured_ratio("new", 24, 1, 3500, points), 3.5)
        self.assertIsNone(radar.measured_ratio("new", 24, 1, 3500, [points[0]] * 4))
        self.assertIsNone(radar.measured_ratio("new", 24, 0, 3500, points))
        self.assertIsNone(radar.measured_ratio("new", 480, 1, 3500, points))

    def test_radar_does_not_convert_old_publication_into_new_discovery(self):
        now = 1_800_000_000
        saved = sqlite3.connect(":memory:")
        self.addCleanup(saved.close)
        saved.row_factory = sqlite3.Row

        @contextmanager
        def db():
            with saved:
                yield saved

        channel = {"id": "c", "title": "Channel"}
        watched = {"id": "r", "active": True, "last_run": now - 14400, "channels": [channel],
                   "code_hash": "test", "title": "Test"}
        old = {"id": "old", "title": "Old", "views": 35000, "ts": now - 20 * 86400, "precise": 1}
        snapshot = {"total": None, "subs": None, "vids": [old]}
        notify = Mock()
        with patch.object(radar.access, "_db", db), patch.object(radar, "get", return_value=watched), \
                patch.object(radar, "_check_channel", return_value=snapshot), patch.object(radar.time, "time", return_value=now):
            radar.init()
            saved.execute("INSERT INTO radars(id, running) VALUES ('r', 0)")
            radar.run("r", notify)
            row = saved.execute("SELECT published, rocket_at FROM radar_vids").fetchone()
        self.assertEqual(row["published"], old["ts"])
        self.assertIsNone(row["rocket_at"])
        notify.assert_not_called()


if __name__ == "__main__":
    unittest.main()
