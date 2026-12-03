import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export const difficulties = ['Easy', 'Medium', 'Hard'];
export const scores = [5, 3, 1];

export function openStore(filename = process.env.DATABASE_PATH || 'data/sequence.sqlite') {
  if (filename !== ':memory:') {
    filename = resolve(filename);
    mkdirSync(dirname(filename), { recursive: true });
  }
  const database = new DatabaseSync(filename);
  database.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password TEXT NOT NULL,
      admin INTEGER NOT NULL DEFAULT 0 CHECK (admin IN (0, 1))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS players (
      id TEXT PRIMARY KEY,
      user_id INTEGER UNIQUE REFERENCES users(id) ON DELETE CASCADE
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      expires INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);
    CREATE TABLE IF NOT EXISTS admin_totp (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      secret TEXT NOT NULL,
      last_step INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS admin_sessions (
      token_hash TEXT PRIMARY KEY REFERENCES sessions(token_hash) ON DELETE CASCADE
    ) STRICT;
    CREATE TABLE IF NOT EXISTS admin_challenges (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      session_hash TEXT REFERENCES sessions(token_hash) ON DELETE CASCADE,
      enrollment_secret TEXT,
      expires INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS admin_challenges_expiry ON admin_challenges(expires);
    CREATE TABLE IF NOT EXISTS puzzles (
      date TEXT PRIMARY KEY,
      revision INTEGER NOT NULL DEFAULT 1,
      published INTEGER NOT NULL CHECK (published IN (0, 1)),
      rounds TEXT NOT NULL CHECK (json_valid(rounds))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS plays (
      player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      date TEXT NOT NULL REFERENCES puzzles(date),
      round INTEGER NOT NULL CHECK (round BETWEEN 0 AND 2),
      attempts TEXT NOT NULL CHECK (json_valid(attempts)),
      points INTEGER CHECK (points IN (0, 1, 3, 5)),
      PRIMARY KEY (player_id, date, round)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS plays_date ON plays(date);
  `);
  return database;
}

export function transaction(database, operate) {
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = operate();
    database.exec('COMMIT');
    return result;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

export function dateInZone(timezone, time = new Date()) {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(time);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === value;
}

export function normalize(value) {
  return value.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '')
    .replace(/[’']/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function gameState(puzzle, plays) {
  const source = JSON.parse(puzzle.rounds);
  const active = difficulties.findIndex((_, index) => plays[index]?.points == null);
  let total = 0;
  const rounds = source.map((round, index) => {
    const attempts = plays[index] ? JSON.parse(plays[index].attempts) : [];
    const points = plays[index]?.points ?? null;
    const finished = points != null;
    total += points ?? 0;
    const status = finished ? (points ? 'solved' : 'missed') : (index === active ? 'active' : 'locked');
    return {
      difficulty: difficulties[index], status, attempts, points,
      clues: round.clues.slice(0, finished ? 3 : status === 'active' ? attempts.length + 1 : 0),
      ...(finished ? { answer: round.answer, explanation: round.explanation } : {}),
    };
  });
  return { date: puzzle.date, revision: puzzle.revision, active, rounds, total, complete: active === -1 };
}

const demoPuzzles = [
  [
    { clues: ['Mercury', 'Venus', 'Earth'], answer: 'Mars', aliases: [], explanation: 'The planets in order from the Sun.' },
    { clues: ['Helsinki', 'Melbourne', 'Rome'], answer: 'Tokyo', aliases: ['Tōkyō'], explanation: 'Summer Olympic host cities in sequence from 1952 through 1964.' },
    { clues: ['A', 'D', 'G'], answer: 'C', aliases: ['C major'], explanation: 'The sequence moves up a perfect fourth each time, tracing part of the circle of fifths in reverse.' },
  ],
  [
    { clues: ['2', '4', '8'], answer: '16', aliases: ['sixteen'], explanation: 'Each number is double the one before it.' },
    { clues: ['A New Hope', 'The Empire Strikes Back', 'Return of the Jedi'], answer: 'The Phantom Menace', aliases: ['Phantom Menace', 'Episode I', 'Episode 1'], explanation: 'The first four main Star Wars films in theatrical release order.' },
    { clues: ['O', 'T', 'T'], answer: 'F', aliases: ['four'], explanation: 'The first letters of One, Two, Three and Four.' },
  ],
  [
    { clues: ['January', 'April', 'July'], answer: 'October', aliases: ['Oct'], explanation: 'The first month of each calendar quarter.' },
    { clues: ['Penny', 'Nickel', 'Dime'], answer: 'Quarter', aliases: ['25 cents', '25c'], explanation: 'Common US coins in ascending denomination.' },
    { clues: ['1', '11', '21'], answer: '1211', aliases: [], explanation: 'Read the digits of the previous entry aloud. “One 2, one 1” turns 21 into 1211.' },
  ],
];

export function seedDemo(database, date) {
  const insert = database.prepare('INSERT OR IGNORE INTO puzzles (date, published, rounds) VALUES (?, 1, ?)');
  for (const [offset, rounds] of demoPuzzles.entries()) {
    const day = new Date(`${date}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() + offset);
    insert.run(day.toISOString().slice(0, 10), JSON.stringify(rounds));
  }
}
