"""Вход из личного чата с ботом и доступ к истории покупок."""
import hashlib
import re
import secrets
import time

import access


SESSION_PREFIX = "NFP-"


def _digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def init():
    with access._lock, access._db() as db:
        db.executescript("""
            CREATE TABLE IF NOT EXISTS profile_codes(
                code_hash TEXT PRIMARY KEY, telegram_id INTEGER NOT NULL);
            CREATE INDEX IF NOT EXISTS profile_codes_telegram ON profile_codes(telegram_id);
            CREATE TABLE IF NOT EXISTS profile_tokens(
                hash TEXT PRIMARY KEY, telegram_id INTEGER NOT NULL,
                purpose TEXT NOT NULL, expires_at REAL NOT NULL);
            CREATE TABLE IF NOT EXISTS profile_claims(
                hash TEXT PRIMARY KEY, code_hash TEXT NOT NULL, expires_at REAL NOT NULL);
        """)


def _codes(db, telegram_id):
    return db.execute("""
        SELECT c.hash, c.days, c.activated_at, c.revoked, c.created_at
        FROM codes c
        WHERE c.hash IN (SELECT code_hash FROM purchases WHERE tg_id=?
                         UNION SELECT code_hash FROM profile_codes WHERE telegram_id=?)
        ORDER BY c.created_at, c.hash
        """, (telegram_id, telegram_id)).fetchall()


def _active_code(rows, now):
    usable = [row for row in rows if not row["revoked"]]
    pending = [row for row in usable if row["activated_at"] is None]
    active = [row for row in usable if row["activated_at"] is not None
              and (not row["days"] or access._exp(row["activated_at"], row["days"]) >= now)]
    if active:
        return max(active, key=lambda row: access._exp(row["activated_at"], row["days"]) or float("inf"))
    return next(iter(pending), None)


def _issued(db, telegram_id, purpose, ttl):
    token = secrets.token_urlsafe(24)
    now = time.time()
    db.execute("DELETE FROM profile_tokens WHERE expires_at<=?", (now,))
    db.execute("INSERT INTO profile_tokens VALUES(?,?,?,?)",
               (_digest(token), telegram_id, purpose, now + ttl))
    return token


def login_link(telegram_id):
    with access._lock, access._db() as db:
        if not _codes(db, telegram_id):
            return None
        return _issued(db, telegram_id, "login", 600)


def redeem(token):
    if not re.fullmatch(r"[A-Za-z0-9_-]{32}", token):
        return None
    with access._lock, access._db() as db:
        row = db.execute("""
            DELETE FROM profile_tokens WHERE hash=? AND purpose='login' AND expires_at>?
            RETURNING telegram_id
            """, (_digest(token), time.time())).fetchone()
        if row is None:
            return None
        telegram_id = row["telegram_id"]
        db.execute("""
            INSERT OR IGNORE INTO profile_codes(code_hash, telegram_id)
            SELECT code_hash, tg_id FROM purchases WHERE tg_id=? AND code_hash IS NOT NULL
            """, (telegram_id,))
        return SESSION_PREFIX + _issued(db, telegram_id, "session", 30 * 86400)


def authenticate(key, *, activate=True, count=False):
    if not key.startswith(SESSION_PREFIX):
        return access.check(key, activate=activate, count=count)
    now = time.time()
    with access._lock, access._db() as db:
        account = db.execute("""
            SELECT telegram_id FROM profile_tokens WHERE hash=? AND purpose='session' AND expires_at>?
            """, (_digest(key[len(SESSION_PREFIX):]), now)).fetchone()
        if not account:
            return None
        rows = _codes(db, account["telegram_id"])
        selected = _active_code(rows, now)
    if selected is None:
        return None
    auth = access._check_code(selected["hash"], activate=activate, count=count)
    if auth:
        auth["profile"] = True
        auth["owners"] = tuple(row["hash"] for row in rows)
    return auth


def can_refresh(code_hash):
    """Слежение продолжает работать после активации нового доступа."""
    if access.hash_valid(code_hash):
        return True
    now = time.time()
    with access._lock, access._db() as db:
        ids = db.execute("""
            SELECT telegram_id FROM profile_codes WHERE code_hash=?
            UNION SELECT tg_id FROM purchases WHERE code_hash=? AND tg_id IS NOT NULL
            """, (code_hash, code_hash)).fetchall()
        if len(ids) != 1:
            return False
        active = _active_code(_codes(db, ids[0][0]), now)
    return active is not None and active["activated_at"] is not None


def owners(auth):
    return auth.get("owners") or (auth["hash"],)


def claim_link(code_hash):
    token = secrets.token_urlsafe(24)
    now = time.time()
    with access._lock, access._db() as db:
        db.execute("DELETE FROM profile_claims WHERE expires_at<=?", (now,))
        db.execute("INSERT INTO profile_claims VALUES(?,?,?)", (_digest(token), code_hash, now + 600))
    return token


def claim(token, telegram_id):
    if not re.fullmatch(r"[A-Za-z0-9_-]{32}", token):
        return False
    with access._lock, access._db() as db:
        link = db.execute("""
            DELETE FROM profile_claims WHERE hash=? AND expires_at>? RETURNING code_hash
            """, (_digest(token), time.time())).fetchone()
        if not link:
            return False
        code_hash = link["code_hash"]
        if not db.execute("SELECT 1 FROM codes WHERE hash=? AND revoked=0", (code_hash,)).fetchone():
            return False
        linked = db.execute("""
            SELECT telegram_id FROM profile_codes WHERE code_hash=?
            UNION SELECT tg_id FROM purchases WHERE code_hash=? AND tg_id IS NOT NULL
            """, (code_hash, code_hash)).fetchall()
        if linked:
            return {row[0] for row in linked} == {telegram_id}
        db.execute("INSERT INTO profile_codes VALUES(?,?)", (code_hash, telegram_id))
    return True
