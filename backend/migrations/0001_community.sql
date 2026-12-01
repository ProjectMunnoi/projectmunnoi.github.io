PRAGMA foreign_keys = ON;

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL COLLATE NOCASE UNIQUE,
  salt TEXT NOT NULL,
  passwordHash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user','moderator','admin')),
  allocated INTEGER NOT NULL DEFAULT 0 CHECK(allocated >= 0),
  createdAt TEXT NOT NULL
);
CREATE TABLE sessions (hash TEXT PRIMARY KEY, userId TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
CREATE INDEX sessions_expiry ON sessions(expires);
CREATE TABLE grants (challenge TEXT PRIMARY KEY, userId TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
CREATE INDEX grants_expiry ON grants(expires);
CREATE TABLE rate (key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE INDEX rate_expiry ON rate(expires);
CREATE TABLE days (period TEXT PRIMARY KEY, requests INTEGER NOT NULL);
CREATE TABLE operations (period TEXT PRIMARY KEY, reads INTEGER NOT NULL, writes INTEGER NOT NULL, deletes INTEGER NOT NULL);
CREATE TABLE storage (id INTEGER PRIMARY KEY CHECK(id=1), allocated INTEGER NOT NULL CHECK(allocated >= 0));
INSERT INTO storage VALUES(1,0);

CREATE TABLE levels (
  id TEXT PRIMARY KEY, authorId TEXT NOT NULL REFERENCES users(id), title TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '', bpm REAL NOT NULL DEFAULT 0, difficulty TEXT NOT NULL DEFAULT 'normal',
  version INTEGER NOT NULL DEFAULT 0, downloads INTEGER NOT NULL DEFAULT 0, createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','public','hidden','deleted'))
);
CREATE INDEX levels_new ON levels(status,updatedAt DESC,id);
CREATE INDEX levels_downloads ON levels(status,downloads DESC,id);
CREATE INDEX levels_bpm ON levels(status,bpm,id);
CREATE INDEX levels_title ON levels(status,title COLLATE NOCASE,id);
CREATE INDEX levels_author ON levels(authorId,status,updatedAt DESC);

CREATE TABLE uploads (
  id TEXT PRIMARY KEY, levelId TEXT NOT NULL REFERENCES levels(id), owner TEXT NOT NULL REFERENCES users(id),
  version INTEGER NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL, bpm REAL NOT NULL, difficulty TEXT NOT NULL,
  size INTEGER NOT NULL CHECK(size > 0), sha256 TEXT NOT NULL, coverSize INTEGER NOT NULL CHECK(coverSize >= 0), coverType TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','checking','live','garbage')),
  packageReady INTEGER NOT NULL DEFAULT 0, coverReady INTEGER NOT NULL DEFAULT 0,
  noteCount INTEGER NOT NULL DEFAULT 0, durationMs INTEGER NOT NULL DEFAULT 0, mode TEXT NOT NULL DEFAULT '',
  rankable INTEGER NOT NULL DEFAULT 0, createdAt TEXT NOT NULL, expires INTEGER NOT NULL, UNIQUE(levelId,version)
);
CREATE UNIQUE INDEX one_pending ON uploads(levelId) WHERE state IN ('pending','checking');
CREATE INDEX uploads_gc ON uploads(state,expires);
CREATE INDEX uploads_owner ON uploads(owner,createdAt);
CREATE TRIGGER reserve_bytes AFTER INSERT ON uploads BEGIN
  UPDATE storage SET allocated=allocated+NEW.size+NEW.coverSize WHERE id=1;
  UPDATE users SET allocated=allocated+NEW.size+NEW.coverSize WHERE id=NEW.owner;
END;
CREATE TRIGGER release_bytes AFTER DELETE ON uploads BEGIN
  UPDATE storage SET allocated=allocated-OLD.size-OLD.coverSize WHERE id=1;
  UPDATE users SET allocated=allocated-OLD.size-OLD.coverSize WHERE id=OLD.owner;
END;

CREATE TABLE reports (
  id TEXT PRIMARY KEY, levelId TEXT NOT NULL REFERENCES levels(id), reporter TEXT NOT NULL REFERENCES users(id),
  reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', createdAt TEXT NOT NULL, reviewedBy TEXT REFERENCES users(id),
  reviewedAt TEXT
);
CREATE UNIQUE INDEX report_once ON reports(levelId,reporter) WHERE status='open';
CREATE INDEX report_queue ON reports(status,createdAt DESC);

CREATE TABLE runs (
  id TEXT PRIMARY KEY, userId TEXT NOT NULL REFERENCES users(id), uploadId TEXT NOT NULL REFERENCES uploads(id) ON DELETE CASCADE,
  issued INTEGER NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX runs_expiry ON runs(expires);
CREATE TABLE scores (
  id TEXT PRIMARY KEY, userId TEXT NOT NULL REFERENCES users(id), uploadId TEXT NOT NULL REFERENCES uploads(id) ON DELETE CASCADE,
  score INTEGER NOT NULL, accuracy REAL NOT NULL, maxCombo INTEGER NOT NULL, hits INTEGER NOT NULL, misses INTEGER NOT NULL,
  judgments TEXT NOT NULL, modifiers TEXT NOT NULL, gameVersion TEXT NOT NULL, replayId TEXT, verification TEXT NOT NULL,
  createdAt TEXT NOT NULL
);
CREATE TABLE bests (
  uploadId TEXT NOT NULL REFERENCES uploads(id) ON DELETE CASCADE, userId TEXT NOT NULL REFERENCES users(id),
  scoreId TEXT NOT NULL REFERENCES scores(id) ON DELETE CASCADE, points INTEGER NOT NULL, combo INTEGER NOT NULL, createdAt TEXT NOT NULL,
  PRIMARY KEY(uploadId,userId)
);
CREATE INDEX ranking_order ON bests(uploadId,points DESC,combo DESC,createdAt,userId);
CREATE TRIGGER score_accepted AFTER INSERT ON scores BEGIN
  UPDATE runs SET used=1 WHERE id=NEW.id;
  INSERT INTO bests(uploadId,userId,scoreId,points,combo,createdAt)
    SELECT NEW.uploadId,NEW.userId,NEW.id,NEW.score,NEW.maxCombo,NEW.createdAt WHERE NEW.modifiers='[]'
    ON CONFLICT(uploadId,userId) DO UPDATE SET scoreId=excluded.scoreId,points=excluded.points,combo=excluded.combo,createdAt=excluded.createdAt
    WHERE excluded.points>bests.points OR (excluded.points=bests.points AND excluded.combo>bests.combo);
END;
