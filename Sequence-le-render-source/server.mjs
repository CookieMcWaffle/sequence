import { createServer } from 'node:http';
import { randomBytes, randomUUID, createHash, scrypt, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { encodeSetupKey, loadMfaKey, sealSecret, unsealSecret, validTotpStep } from './admin-mfa.mjs';
import { dateInZone, gameState, normalize, openStore, scores, seedDemo, transaction, validDate } from './store.mjs';

const derive = promisify(scrypt);
const scryptOptions = { N: 32768, r: 8, p: 3, maxmem: 40 * 1024 * 1024 };
const month = 30 * 24 * 60 * 60;
const adminSessionSeconds = 8 * 60 * 60;
const challengeMilliseconds = 5 * 60_000;
const minimumPasswordLength = 10;
const usernamePattern = /^[a-zA-Z0-9_]{3,24}$/;
const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
].map(([route, [file, type]]) => [route, [readFileSync(new URL(`./public/${file}`, import.meta.url)), type]]));

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requireValue(condition, status, message) {
  if (!condition) throw new HttpError(status, message);
}

async function readJson(request) {
  requireValue(request.headers['content-type']?.split(';')[0].trim() === 'application/json', 415, 'Expected JSON.');
  const limit = 24 * 1024;
  requireValue(!(Number(request.headers['content-length']) > limit), 413, 'This submission is too large.');
  let length = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    requireValue(length <= limit, 413, 'This submission is too large.');
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'This submission could not be read.');
  }
  requireValue(body && typeof body === 'object' && !Array.isArray(body), 400, 'Expected an object.');
  return body;
}

function validateRound(round, index) {
  const label = ['Easy', 'Medium', 'Hard'][index];
  const clean = (value, limit, required = true) => {
    requireValue(typeof value === 'string' && value.length <= limit && (!required || value.trim()),
      400, `${label} has a missing or overly long field.`);
    return value.trim();
  };
  requireValue(round && Array.isArray(round.clues) && round.clues.length === 3
    && Array.isArray(round.aliases) && round.aliases.length <= 20, 400, `Check the fields for ${label}.`);
  const clues = round.clues.map(clue => clean(clue, 100));
  const answer = clean(round.answer, 100);
  const aliases = [...new Set(round.aliases.map(alias => clean(alias, 100)))];
  const explanation = clean(round.explanation, 650, false);
  requireValue([answer, ...aliases].every(value => normalize(value)), 400, `${label} answers need a letter or number.`);
  return { clues, answer, aliases, explanation };
}

function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

async function encodePassword(password, salt = randomBytes(16).toString('hex')) {
  const key = await derive(password, salt, 64, scryptOptions);
  return `${salt}:${key.toString('hex')}`;
}

async function checkPassword(password, stored) {
  const fallback = '0'.repeat(32) + ':' + '0'.repeat(128);
  const input = stored ?? fallback;
  const candidate = await encodePassword(password, input.split(':')[0]);
  return timingSafeEqual(Buffer.from(candidate), Buffer.from(input)) && Boolean(stored);
}

function send(response, status, data, contentType = 'application/json; charset=utf-8') {
  response.writeHead(status, { 'Content-Type': contentType });
  response.end(contentType.startsWith('application/json') ? JSON.stringify(data) : data);
}

function publicUser(session) {
  if (!session?.user_id) return null;
  const user = { username: session.username, admin: Boolean(session.admin) };
  if (user.admin) {
    user.adminMfa = session.admin_verified ? 'verified' : session.admin_enrolled ? 'sign-in' : 'setup';
  }
  return user;
}

export function createApp({
  database = openStore(),
  origin = process.env.PUBLIC_ORIGIN,
  timezone = process.env.PUZZLE_TIMEZONE || 'Australia/Sydney',
  now = () => new Date(),
  trustedProxy = process.env.TRUST_PROXY_IP,
  mfaKey = randomBytes(32),
} = {}) {
  const publicOrigin = origin ? new URL(origin).origin : null;
  const secure = publicOrigin?.startsWith('https://') ?? false;
  const cookieName = secure ? '__Host-sequence' : 'sequence';
  const windows = new Map();
  let maintenanceAfter = 0;
  const today = () => dateInZone(timezone, now());
  today();

  function getSession(request) {
    const token = request.headers.cookie?.split(';').map(part => part.trim())
      .find(part => part.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
    return database.prepare(`
      SELECT sessions.token_hash, players.id AS player_id, users.id AS user_id, users.username, users.admin,
        EXISTS (SELECT 1 FROM admin_totp WHERE user_id = users.id) AS admin_enrolled,
        EXISTS (SELECT 1 FROM admin_sessions WHERE token_hash = sessions.token_hash) AS admin_verified
      FROM sessions JOIN players ON players.id = sessions.player_id
      LEFT JOIN users ON users.id = players.user_id
      WHERE token_hash = ? AND expires > ?
    `).get(tokenHash(token), Date.now()) ?? null;
  }

  function setCookie(response, token, age) {
    response.setHeader('Set-Cookie', `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure ? '; Secure' : ''}`);
  }

  function issueSession(playerId, previous, adminVerified = false) {
    const token = randomBytes(32).toString('hex');
    const hash = tokenHash(token);
    const duration = adminVerified ? adminSessionSeconds : month;
    if (previous) database.prepare('DELETE FROM sessions WHERE token_hash = ?').run(previous.token_hash);
    database.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(hash, playerId, Date.now() + duration * 1000);
    if (adminVerified) database.prepare('INSERT INTO admin_sessions VALUES (?)').run(hash);
    return token;
  }

  function guest(response) {
    const playerId = randomUUID();
    const token = transaction(database, () => {
      database.prepare('INSERT INTO players (id) VALUES (?)').run(playerId);
      return issueSession(playerId);
    });
    setCookie(response, token, month);
    return { player_id: playerId };
  }

  function rate(key, limit, duration) {
    const clock = Date.now();
    if (clock >= maintenanceAfter) {
      maintenanceAfter = clock + 60_000;
      for (const [item, value] of windows) if (value.until <= clock) windows.delete(item);
      database.prepare('DELETE FROM sessions WHERE expires <= ?').run(clock);
      database.prepare('DELETE FROM admin_challenges WHERE expires <= ?').run(clock);
    }
    requireValue(windows.has(key) || windows.size < 25_000, 429, 'Please try again in a minute.');
    const window = windows.get(key);
    if (!window || window.until <= clock) {
      windows.set(key, { count: 1, until: clock + duration });
      return;
    }
    requireValue(window.count < limit, 429, 'Too many requests. Please try again shortly.');
    window.count += 1;
  }

  function puzzleOn(date) {
    return database.prepare('SELECT * FROM puzzles WHERE date = ? AND published = 1').get(date);
  }

  function playsFor(playerId, date) {
    const plays = [];
    for (const row of database.prepare('SELECT * FROM plays WHERE player_id = ? AND date = ?').all(playerId, date)) {
      plays[row.round] = row;
    }
    return plays;
  }

  function todayState(session) {
    const date = today();
    const puzzle = puzzleOn(date);
    const game = puzzle ? gameState(puzzle, playsFor(session.player_id, date)) : null;
    return { date, timezone, user: publicUser(session), game };
  }

  function requireCurrentSession(session) {
    if (!session) return;
    const current = database.prepare('SELECT 1 FROM sessions WHERE token_hash = ? AND expires > ?')
      .get(session.token_hash, Date.now());
    requireValue(current, 409, 'Your session changed. Reload and try again.');
  }

  function playerForLogin(accountId, session) {
    const destination = database.prepare('SELECT id FROM players WHERE user_id = ?').get(accountId).id;
    if (session) {
      database.prepare(`
        INSERT INTO plays (player_id, date, round, attempts, points)
        SELECT ?, guest.date, guest.round, guest.attempts, guest.points FROM plays AS guest
        WHERE guest.player_id = ? AND NOT EXISTS (
          SELECT 1 FROM plays AS saved WHERE saved.player_id = ? AND saved.date = guest.date
        )
      `).run(destination, session.player_id, destination);
      database.prepare('DELETE FROM players WHERE id = ? AND user_id IS NULL').run(session.player_id);
    }
    return destination;
  }

  function newAdminChallenge(accountId, session, enrollmentSecret = null) {
    const token = randomBytes(32).toString('hex');
    const sessionHash = session?.token_hash ?? null;
    database.prepare(`
      DELETE FROM admin_challenges WHERE user_id = ? AND session_hash IS ?
        AND (enrollment_secret IS NULL) = ?
    `).run(accountId, sessionHash, Number(enrollmentSecret === null));
    database.prepare('INSERT INTO admin_challenges VALUES (?, ?, ?, ?, ?)')
      .run(tokenHash(token), accountId, sessionHash, enrollmentSecret, Date.now() + challengeMilliseconds);
    return token;
  }

  async function authenticate(request, response, session, ip, signup) {
    rate(`auth:${ip}`, 20, 15 * 60_000);
    requireValue(!session?.user_id, 409, 'Sign out before switching accounts.');
    const { username, password } = await readJson(request);
    requireValue(typeof username === 'string' && usernamePattern.test(username), 400,
      'Use 3–24 letters, numbers or underscores for your username.');
    requireValue(typeof password === 'string' && password.length >= minimumPasswordLength && password.length <= 128,
      400, 'Use a password of 10–128 characters.');
    rate(`account:${ip}:${username.toLowerCase()}`, 8, 15 * 60_000);
    const lookup = database.prepare('SELECT * FROM users WHERE username = ?');
    let account = lookup.get(username);
    const hash = signup ? await encodePassword(password) : null;
    if (!signup) {
      const valid = await checkPassword(password, account?.password);
      requireValue(valid, 401, 'That username or password is incorrect.');
    }
    const result = transaction(database, () => {
      requireCurrentSession(session);
      let destination;
      if (signup) {
        requireValue(!lookup.get(username), 409, 'That username is already taken.');
        database.prepare('INSERT INTO users (username, password) VALUES (?, ?)').run(username, hash);
        account = lookup.get(username);
        destination = session?.player_id ?? randomUUID();
        if (session) {
          database.prepare('UPDATE players SET user_id = ? WHERE id = ?').run(account.id, destination);
        } else {
          database.prepare('INSERT INTO players (id, user_id) VALUES (?, ?)').run(destination, account.id);
        }
      } else {
        account = lookup.get(username);
        const enrolled = account.admin && database.prepare('SELECT 1 FROM admin_totp WHERE user_id = ?').get(account.id);
        if (enrolled) {
          return { challenge: newAdminChallenge(account.id, session) };
        }
        destination = playerForLogin(account.id, session);
      }
      return { token: issueSession(destination, session) };
    });
    if (result.challenge) return send(response, 200, { challenge: result.challenge });
    setCookie(response, result.token, month);
    send(response, 200, { user: publicUser({ user_id: account.id, username: account.username, admin: account.admin }) });
  }

  async function beginAdminEnrollment(request, response, session, ip) {
    requireValue(session?.admin, 403, 'Admin access is required.');
    requireValue(!session.admin_enrolled, 409, 'Two-factor authentication is already set up. Sign in again.');
    rate(`mfa-enroll:${ip}`, 12, challengeMilliseconds);
    rate(`mfa-enroll-account:${session.user_id}`, 6, challengeMilliseconds);
    const { password } = await readJson(request);
    requireValue(typeof password === 'string' && password.length >= minimumPasswordLength && password.length <= 128,
      400, 'Enter your account password.');
    const account = database.prepare('SELECT password FROM users WHERE id = ? AND admin = 1').get(session.user_id);
    requireValue(await checkPassword(password, account?.password), 401, 'That password is incorrect.');
    const secret = randomBytes(20);
    const challenge = transaction(database, () => {
      const current = getSession(request);
      requireValue(current?.admin && !current.admin_enrolled, 409, 'Admin access or setup changed. Reload and try again.');
      return newAdminChallenge(current.user_id, current, sealSecret(mfaKey, current.user_id, secret));
    });
    send(response, 200, { challenge, setupKey: encodeSetupKey(secret) });
  }

  async function verifyAdminCode(request, response, session, ip) {
    rate(`mfa-verify:${ip}`, 30, challengeMilliseconds);
    const { challenge, code } = await readJson(request);
    requireValue(typeof challenge === 'string' && /^[a-f\d]{64}$/.test(challenge), 400, 'Start two-factor authentication again.');
    requireValue(typeof code === 'string' && /^\d{6}$/.test(code), 400, 'Enter the six-digit code.');
    const result = transaction(database, () => {
      requireCurrentSession(session);
      const lookupHash = tokenHash(challenge);
      const pending = database.prepare(`
        SELECT admin_challenges.*, users.username FROM admin_challenges
        JOIN users ON users.id = admin_challenges.user_id AND users.admin = 1
        WHERE admin_challenges.token_hash = ? AND session_hash IS ? AND expires > ?
      `).get(lookupHash, session?.token_hash ?? null, Date.now());
      requireValue(pending, 409, 'This two-factor request expired. Start again.');
      rate(`mfa-code:${pending.user_id}`, 8, challengeMilliseconds);
      const credential = database.prepare('SELECT * FROM admin_totp WHERE user_id = ?').get(pending.user_id);
      const enrollment = pending.enrollment_secret !== null;
      requireValue(enrollment ? !credential && session?.user_id === pending.user_id : credential && !session?.user_id,
        409, 'Your two-factor settings changed. Sign in again.');
      const secret = unsealSecret(mfaKey, pending.user_id, enrollment ? pending.enrollment_secret : credential.secret);
      const step = validTotpStep(secret, code, Date.now(), credential?.last_step);
      requireValue(step !== null, 401, 'That code was incorrect or already used. Try the current code from your authenticator.');
      database.prepare('DELETE FROM admin_challenges WHERE token_hash = ?').run(lookupHash);
      let destination;
      if (enrollment) {
        database.prepare('INSERT INTO admin_totp VALUES (?, ?, ?)').run(pending.user_id, pending.enrollment_secret, step);
        database.prepare('DELETE FROM sessions WHERE player_id = ? AND token_hash != ?').run(session.player_id, session.token_hash);
        destination = session.player_id;
      } else {
        database.prepare('UPDATE admin_totp SET last_step = ? WHERE user_id = ?').run(step, pending.user_id);
        destination = playerForLogin(pending.user_id, session);
      }
      return {
        token: issueSession(destination, session, true),
        user: publicUser({ user_id: pending.user_id, username: pending.username, admin: 1, admin_verified: 1 }),
      };
    });
    setCookie(response, result.token, adminSessionSeconds);
    send(response, 200, { user: result.user });
  }

  async function attempt(request, response, session) {
    requireValue(session, 401, 'Reload to start a new session.');
    const { date, revision, round, step, action, guess } = await readJson(request);
    requireValue(action === 'pass' || action === 'guess', 400, 'Choose Guess or Pass.');
    if (action === 'guess') {
      requireValue(typeof guess === 'string' && guess.length <= 120 && normalize(guess), 400, 'Enter a short answer.');
    }
    const result = transaction(database, () => {
      requireValue(database.prepare('SELECT 1 FROM sessions WHERE token_hash = ? AND expires > ?')
        .get(session.token_hash, Date.now()), 401, 'Your session changed. Reload to continue.');
      requireValue(date === today(), 409, 'A new daily puzzle is available. Reload to play.');
      const puzzle = puzzleOn(date);
      requireValue(puzzle && puzzle.revision === revision, 409, 'This puzzle changed. Reload to continue.');
      const plays = playsFor(session.player_id, date);
      const state = gameState(puzzle, plays);
      requireValue(state.active >= 0 && state.active === round, 409, 'This round is no longer active.');
      const attempts = state.rounds[round].attempts;
      requireValue(attempts.length === step, 409, 'This clue has already been played.');
      const { answer, aliases } = JSON.parse(puzzle.rounds)[round];
      const matched = action === 'guess' && [answer, ...aliases].some(value => normalize(value) === normalize(guess));
      attempts.push(matched ? 'correct' : action === 'pass' ? 'pass' : 'wrong');
      const points = matched ? scores[step] : attempts.length === 3 ? 0 : null;
      const updated = { attempts: JSON.stringify(attempts), points };
      database.prepare(`
        INSERT INTO plays (player_id, date, round, attempts, points) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (player_id, date, round) DO UPDATE SET attempts = excluded.attempts, points = excluded.points
      `).run(session.player_id, date, round, updated.attempts, points);
      plays[round] = updated;
      return gameState(puzzle, plays);
    });
    send(response, 200, { game: result });
  }

  function history(response, session, before) {
    requireValue(session?.user_id, 401, 'Sign in to see your history.');
    requireValue(!before || validDate(before), 400, 'This history date is invalid.');
    const dates = database.prepare(`
      SELECT DISTINCT date FROM plays WHERE player_id = ? AND date < ? ORDER BY date DESC LIMIT 31
    `).all(session.player_id, before || '9999-12-31').map(row => row.date);
    const games = dates.slice(0, 30).map(date => gameState(puzzleOn(date), playsFor(session.player_id, date)));
    send(response, 200, { games, next: dates.length > 30 ? dates[29] : null });
  }

  async function admin(request, response, session, url) {
    requireValue(session?.admin && session.admin_verified, 403, 'Sign in with two-factor authentication to open the puzzle editor.');
    const date = url.searchParams.get('date') ?? today();
    requireValue(validDate(date), 400, 'Choose a valid date.');
    const readPuzzle = database.prepare('SELECT * FROM puzzles WHERE date = ?');
    const hasPlays = database.prepare('SELECT 1 FROM plays WHERE date = ? LIMIT 1');
    if (request.method === 'GET') {
      const puzzle = readPuzzle.get(date);
      const schedule = database.prepare(`
        SELECT date, published FROM puzzles WHERE date >= ? ORDER BY date LIMIT 60
      `).all(today());
      send(response, 200, { date, today: today(), timezone, schedule, locked: date < today() || Boolean(hasPlays.get(date)),
        puzzle: puzzle ? { ...puzzle, rounds: JSON.parse(puzzle.rounds) } : null });
      return;
    }
    const payload = await readJson(request);
    requireValue(typeof payload.published === 'boolean' && Number.isInteger(payload.revision)
      && Array.isArray(payload.rounds) && payload.rounds.length === 3, 400, 'Enter all three rounds.');
    const rounds = payload.rounds.map(validateRound);
    const revision = transaction(database, () => {
      const current = getSession(request);
      requireValue(current?.admin && current.admin_verified, 403, 'Sign in with two-factor authentication to save a puzzle.');
      requireValue(date >= today() && !hasPlays.get(date), 409, 'This puzzle is locked because play has started or the date has passed.');
      const old = readPuzzle.get(date);
      requireValue((old?.revision ?? 0) === payload.revision, 409, 'This puzzle was edited elsewhere. Reload before saving.');
      database.prepare(`
        INSERT INTO puzzles (date, published, rounds) VALUES (?, ?, ?)
        ON CONFLICT (date) DO UPDATE SET rounds = excluded.rounds, published = excluded.published, revision = puzzles.revision + 1
      `).run(date, Number(payload.published), JSON.stringify(rounds));
      return (old?.revision ?? 0) + 1;
    });
    send(response, 200, { revision });
  }

  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'same-origin');
    if (secure) response.setHeader('Strict-Transport-Security', 'max-age=31536000');
    try {
      const url = new URL(request.url, 'http://sequence.local');
      const route = url.pathname;
      const method = request.method;
      if (method === 'GET' || method === 'HEAD') {
        if (staticFiles.has(route)) {
          const [file, type] = staticFiles.get(route);
          return send(response, 200, method === 'HEAD' ? undefined : file, type);
        }
        if (route === '/healthz') return send(response, 200, { ok: true });
      }
      requireValue(route.startsWith('/api/'), 404, 'Page not found.');
      requireValue(['POST', 'GET', 'PUT'].includes(method), 405, 'Method not allowed.');
      if (method !== 'GET') {
        const localOrigins = ['127.0.0.1', 'localhost', '[::1]']
          .map(host => `http://${host}:${request.socket.localPort}`);
        const allowed = publicOrigin ? [publicOrigin] : localOrigins;
        requireValue(allowed.includes(request.headers.origin), 403, 'This request must come from Sequence.le.');
      }
      const address = request.socket.remoteAddress;
      const forwarded = request.headers['x-forwarded-for'];
      const ip = trustedProxy === address && typeof forwarded === 'string' ? (forwarded.split(',').at(-1).trim().slice(0, 64) || address) : address;
      const session = getSession(request);
      if (route === '/api/today' && method === 'GET') {
        if (!session) rate(`guest:${ip}`, 120, 60_000);
        return send(response, 200, todayState(session ?? guest(response)));
      }
      if (route === '/api/account/signup' && method === 'POST') return await authenticate(request, response, session, ip, true);
      if (route === '/api/account/login' && method === 'POST') return await authenticate(request, response, session, ip, false);
      if (route === '/api/account/admin-mfa/setup' && method === 'POST') return await beginAdminEnrollment(request, response, session, ip);
      if (route === '/api/account/admin-mfa/verify' && method === 'POST') return await verifyAdminCode(request, response, session, ip);
      if (route === '/api/account/logout' && method === 'POST') {
        if (session) database.prepare('DELETE FROM sessions WHERE token_hash = ?').run(session.token_hash);
        setCookie(response, '', 0);
        return send(response, 200, { user: null });
      }
      if (route === '/api/attempt' && method === 'POST') {
        rate(`play:${ip}`, 300, 60_000);
        return await attempt(request, response, session);
      }
      if (route === '/api/history' && method === 'GET') return history(response, session, url.searchParams.get('before'));
      if (route === '/api/admin/puzzle' && ['GET', 'PUT'].includes(method)) return await admin(request, response, session, url);
      send(response, 404, { error: 'This action does not exist.' });
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      if (status === 500) console.error(error);
      if (status === 429) response.setHeader('Retry-After', '60');
      if (status === 413) response.setHeader('Connection', 'close');
      if (!response.destroyed) send(response, status, { error: status === 500 ? 'Something went wrong. Please try again.' : error.message });
    }
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const production = process.env.NODE_ENV === 'production';
  const origin = process.env.PUBLIC_ORIGIN || process.env.RENDER_EXTERNAL_URL;
  const demo = process.argv.includes('--demo');
  if (production && (!origin || new URL(origin).protocol !== 'https:' || demo)) {
    throw new Error('Production requires an HTTPS PUBLIC_ORIGIN. Run the demo in local mode.');
  }
  const databasePath = process.env.DATABASE_PATH || (demo ? 'data/demo.sqlite' : 'data/sequence.sqlite');
  const database = openStore(databasePath);
  const mfaKey = loadMfaKey(databasePath, process.env.ADMIN_MFA_KEY, production);
  const timezone = process.env.PUZZLE_TIMEZONE || 'Australia/Sydney';
  if (demo) seedDemo(database, dateInZone(timezone));
  const server = createApp({ database, origin, timezone, mfaKey });
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 3000);
  server.listen(port, host, () => console.log(`Sequence.le is running at ${origin || `http://127.0.0.1:${server.address().port}`}`));
}
