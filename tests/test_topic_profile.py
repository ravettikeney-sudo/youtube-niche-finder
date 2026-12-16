import sqlite3
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import yt_dlp

import access
import analyzer
import customer_profile as profile
import niche
import topics


class ClosingConnection(sqlite3.Connection):
    def __exit__(self, *args):
        try:
            return super().__exit__(*args)
        finally:
            self.close()


class ProfileTests(unittest.TestCase):
    def setUp(self):
        temporary = self.enterContext(tempfile.TemporaryDirectory())
        path = Path(temporary)
        self.enterContext(patch.object(access, "SEED", path / "none.json"))
        self.enterContext(patch.object(access, "SECRET_FILE", path / "secret.key"))
        self.enterContext(patch.object(access, "_fernet", None))
        self.enterContext(patch.object(access, "_db", lambda: self.open_db(path / "test.db")))
        access.init()
        profile.init()

    @staticmethod
    def open_db(path):
        db = sqlite3.connect(path, factory=ClosingConnection)
        db.row_factory = sqlite3.Row
        return db

    def purchase(self, name, telegram_id):
        key, code_hash = access.create_key_for(1, 5, name)
        access.purchase_add(purchase_id=name, tg_id=telegram_id, code_hash=code_hash, status="ok")
        return key, code_hash

    def test_history_after_renewal_is_verified_against_telegram_owner(self):
        key, first_hash = self.purchase("first", 42)
        access.check(key)
        access.log_job("old-report", first_hash, "test")
        access.finish_job("old-report", "done")
        login = profile.login_link(42)
        session = profile.redeem(login)
        self.assertIsNone(profile.redeem(login))

        _, renewed_hash = self.purchase("renewal", 42)
        _, foreign_hash = self.purchase("foreign", 43)
        with access._db() as db:
            db.execute("UPDATE codes SET activated_at=? WHERE hash=?", (time.time() - 2 * 86400, first_hash))
        self.assertFalse(profile.can_refresh(first_hash))
        owner = profile.authenticate(session)
        self.assertTrue(profile.can_refresh(first_hash))
        self.assertEqual(owner["hash"], renewed_hash)
        self.assertEqual(set(profile.owners(owner)), {first_hash, renewed_hash})
        self.assertNotIn(foreign_hash, profile.owners(owner))
        self.assertEqual([r["id"] for r in access.list_jobs(profile.owners(owner))], ["old-report"])
        self.assertEqual(access.list_jobs(renewed_hash), [])
        access.revoke_hash(renewed_hash)
        self.assertFalse(profile.can_refresh(first_hash))
        self.assertIsNone(profile.authenticate(session))

    def test_paid_key_cannot_be_claimed_by_another_telegram_user(self):
        _, code_hash = self.purchase("order", 42)
        self.assertFalse(profile.claim(profile.claim_link(code_hash), 43))
        self.assertIsNone(profile.login_link(43))

    def test_manual_key_can_be_linked_only_once_to_the_same_user(self):
        _, code_hash = access.create_key_for(1, 5, "manual")
        invitation = profile.claim_link(code_hash)
        self.assertTrue(profile.claim(invitation, 42))
        self.assertFalse(profile.claim(invitation, 42))
        self.assertFalse(profile.claim(profile.claim_link(code_hash), 43))
        owner = profile.authenticate(profile.redeem(profile.login_link(42)))
        self.assertEqual(profile.owners(owner), (code_hash,))


class SearchCountryTests(unittest.TestCase):
    def test_regional_search_uses_country_and_language_in_youtube_context(self):
        for lang, country in (("en", "GB"), ("es", "MX")):
            with self.subTest(lang=lang, country=country):
                options = analyzer._opts(lang=niche.ylang_for(lang, country))
                with yt_dlp.YoutubeDL(options) as downloader:
                    for extractor in ("YoutubeSearchURL", "YoutubeTab"):
                        context = downloader.get_info_extractor(extractor)._extract_context()
                        self.assertEqual(context["client"]["gl"], country)
                        self.assertEqual(context["client"]["hl"], lang)


class TopicRankingTests(unittest.TestCase):
    def test_rank_uses_evidence_and_keeps_close_candidates(self):
        rows = [
            {"name": "baseline", "is_topic": True, "score": 97, "range": [90, 100],
             "reliability": "высокая", "independent_rising": 8},
            {"name": "little evidence", "is_topic": False, "score": 98, "range": [50, 100],
             "reliability": "низкая", "independent_rising": 1},
            {"name": "A", "is_topic": False, "score": 75, "range": [69, 80],
             "reliability": "высокая", "independent_rising": 3},
            {"name": "B", "is_topic": False, "score": 73, "range": [65, 77],
             "reliability": "средняя", "independent_rising": 2},
        ]
        self.assertEqual(topics.rank_subniches(rows), ["A", "B"])
        self.assertEqual([r["name"] for r in rows], ["A", "B", "little evidence", "baseline"])
        self.assertFalse(rows[2]["recommended"])
