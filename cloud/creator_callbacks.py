"""Route a cross-device Shop callback to the space that issued its OAuth state."""
from __future__ import annotations

import hashlib
from contextlib import closing, contextmanager
from pathlib import Path
import sqlite3
import time


class CreatorCallbacks:
    def __init__(self, directory: str):
        self.path = Path(directory) / 'publication_callbacks.sqlite'
        with self._open() as db:
            db.execute('CREATE TABLE IF NOT EXISTS callbacks (digest TEXT PRIMARY KEY, '
                       'space TEXT NOT NULL, expires INTEGER NOT NULL)')

    @contextmanager
    def _open(self):
        with closing(sqlite3.connect(self.path, timeout=5)) as db, db:
            yield db

    @staticmethod
    def _digest(state: str) -> str:
        return hashlib.sha256(state.encode('utf-8')).hexdigest()

    def remember(self, state: str, space: str) -> None:
        now = int(time.time())
        with self._open() as db:
            db.execute('DELETE FROM callbacks WHERE expires<=?', (now,))
            db.execute('INSERT INTO callbacks VALUES (?, ?, ?)',
                       (self._digest(state), space, now + 3600))

    def lookup(self, state: str) -> str | None:
        if not 1 <= len(state) <= 256:
            return None
        with self._open() as db:
            row = db.execute('SELECT space FROM callbacks WHERE digest=? AND expires>?',
                             (self._digest(state), int(time.time()))).fetchone()
        # The Shop service subsequently validates and consumes the actual state.
        return row[0] if row else None
