const get = id => document.getElementById(id);
const board = get('board');
const scorecard = get('scorecard');
const dialog = get('dialog');
const dialogContent = get('dialog-content');
const adminView = get('admin-view');
const difficulties = ['Easy', 'Medium', 'Hard'];
const cluePoints = [5, 3, 1];
const symbols = { correct: '🟩', wrong: '🟥', pass: '🟨' };
const escape = (value = '') => String(value).replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);
const formatDate = (date, options) => new Intl.DateTimeFormat('en', { timeZone: 'UTC', ...options })
  .format(new Date(date + 'T00:00:00Z'));
let state;
let selected = 0;
let feedback = '';
let busy = false;
let historyGames = [];
let historyCursor = null;
let adminState;
let dialogRevision = 0;

async function api(route, options = {}) {
  const request = { method: options.method ?? 'GET', credentials: 'same-origin' };
  if (options.body) {
    request.headers = { 'Content-Type': 'application/json' };
    request.body = JSON.stringify(options.body);
  }
  const response = await fetch('/api/' + route, request);
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || 'Something went wrong.');
    error.status = response.status;
    throw error;
  }
  return result;
}

function announce(message) {
  get('announcer').textContent = message;
}

function errorText(error) {
  return error instanceof TypeError ? 'Could not connect. Check your connection and try again.' : error.message;
}

function renderNavigation() {
  get('account-button').textContent = state?.user?.username ?? 'Sign in';
  get('history-button').hidden = !state?.user;
  get('admin-button').hidden = !state?.user?.admin;
}

async function loadToday() {
  state = await api('today');
  selected = state.game?.active === -1 ? 2 : state.game?.active ?? 0;
  feedback = '';
  renderNavigation();
  renderGame();
}

function renderGame() {
  const date = get('puzzle-date');
  date.dateTime = state.date;
  date.textContent = formatDate(state.date, { weekday: 'short', day: 'numeric', month: 'short' });
  const zone = state.timezone.split('/').at(-1).replaceAll('_', ' ');
  get('reset-note').textContent = `New puzzle at midnight · ${zone}`;
  const game = state.game;
  renderScore(game);
  if (!game) {
    board.innerHTML = `<div class="empty"><h2>No puzzle today</h2><p>Check back when the next daily puzzle goes live.</p>
      ${state.user?.admin ? '<button class="button primary" type="button" data-admin-open>Schedule a puzzle</button>' : ''}</div>`;
    return;
  }
  const round = game.rounds[selected];
  const finished = round.points != null;
  const step = round.attempts.length;
  const tiles = [0, 1, 2, 3].map(index => {
    const answer = index === 3;
    const value = answer ? round.answer : round.clues[index];
    const tileClass = answer ? 'answer ' + (finished ? round.status : '') : value ? 'revealed' : 'locked';
    return `<li class="tile ${tileClass}"><span class="tile-index"><span class="sr-only">${answer ? 'Answer tile ' : 'Clue '}</span>0${index + 1}</span>
      ${value ? `<span>${escape(value)}</span>` : `<span class="tile-symbol" aria-hidden="true">${answer ? '?' : '···'}</span><span class="sr-only">${answer ? 'Hidden' : 'Locked'}</span>`}
      </li>`;
  }).join('');
  board.innerHTML = `
    <div class="board-top"><div><h2 id="round-title" tabindex="-1">Round ${selected + 1} of 3</h2>
      <p class="round-label">${finished ? 'Round complete' : `Clue ${step + 1} of 3`}</p></div>
      <span class="badge ${round.difficulty.toLowerCase()}">${round.difficulty}</span></div>
    <ol class="tiles" aria-label="Sequence tiles">${tiles}</ol>
    ${finished ? renderRoundResult(game, round) : `
      <form class="guess-form" id="guess-form" autocomplete="off">
        <label class="form-label" for="guess">What’s the fourth tile?</label>
        <div class="guess-row"><input id="guess" name="guess" maxlength="120" placeholder="Enter your answer" required autocomplete="off" autocapitalize="off" spellcheck="false">
          <button class="button primary" type="submit">Guess</button></div>
        <div class="guess-footer"><p class="hint">Worth <strong>${cluePoints[step]} ${step === 2 ? 'point' : 'points'}</strong> on this clue</p>
          <button class="link-button" type="button" data-pass>${step === 2 ? 'Pass this round' : 'Pass for next clue'}</button></div>
        ${feedback ? `<p class="feedback">${escape(feedback)}</p>` : ''}
        <p id="guess-error" class="error" role="alert" hidden></p>
      </form>`}`;
}

function renderRoundResult(game, round) {
  const solved = round.status === 'solved';
  const title = solved ? `Correct! +${round.points} ${round.points === 1 ? 'point' : 'points'}` : `The answer is ${round.answer}`;
  const actions = game.complete
    ? `<button class="button primary" type="button" data-share>Share result</button>
       ${state.user ? '' : '<button class="button" type="button" data-open="signup">Save to an account</button>'}`
    : `<button class="button primary" type="button" data-round="${game.active}">Play ${game.rounds[game.active].difficulty}</button>`;
  return `<div class="round-result"><h3>${escape(title)}</h3>
    ${round.explanation ? `<p>${escape(round.explanation)}</p>` : ''}
    ${game.complete ? `<p>Daily puzzle complete · ${game.total}/15 points</p>` : ''}
    <div class="button-row">${actions}</div></div>`;
}

function renderScore(game) {
  const rows = difficulties.map((difficulty, index) => {
    const round = game?.rounds[index];
    const status = round?.status ?? 'locked';
    const detail = status === 'locked' ? 'Locked' : status === 'active' ? 'In play' : `${round.points} / 5`;
    return `<button class="score-round ${status} ${selected === index ? 'selected' : ''}" type="button" data-round="${index}"
      aria-pressed="${selected === index}" ${status === 'locked' ? 'disabled' : ''}>
      <span class="round-dot" aria-hidden="true"></span><span>${difficulty}</span><small>${detail}</small></button>`;
  }).join('');
  scorecard.innerHTML = `<h2>Today’s score</h2><div class="score-total"><strong>${game?.total ?? 0}</strong><span>/ 15</span></div>
    <div class="score-rounds">${rows}</div>`;
}

async function submitAttempt(action) {
  const game = state?.game;
  if (busy || !game || game.active !== selected) return;
  const form = get('guess-form');
  const guess = get('guess').value.trim();
  const step = game.rounds[selected].attempts.length;
  busy = true;
  form.querySelectorAll('button').forEach(button => { button.disabled = true; });
  get('guess-error').hidden = true;
  try {
    const result = await api('attempt', { method: 'POST',
      body: { date: game.date, revision: game.revision, round: selected, step, action, guess } });
    state.game = result.game;
    const round = result.game.rounds[selected];
    const complete = round.points != null;
    feedback = complete ? '' : action === 'pass' ? 'Passed. The next clue is ready.' : 'That wasn’t it. Try the next clue.';
    renderGame();
    announce(complete ? (round.points ? `Correct. You earned ${round.points} points.` : `Round complete. The answer was ${round.answer}.`) : feedback);
    if (complete) get('round-title').focus();
    else get('guess').focus();
  } catch (error) {
    if (error.status === 409) {
      try {
        await loadToday();
        announce('Puzzle refreshed. Your latest progress is shown.');
        get('round-title')?.focus();
      } catch (reloadError) {
        showError(get('guess-error'), reloadError);
      }
    } else {
      showError(get('guess-error'), error);
    }
  } finally {
    busy = false;
    form.querySelectorAll('button').forEach(button => { button.disabled = false; });
  }
}

function showError(target, error) {
  if (!target) return;
  target.hidden = false;
  target.textContent = errorText(error);
}

function showDialog(html) {
  dialogRevision += 1;
  dialogContent.innerHTML = html;
  if (!dialog.open) dialog.showModal();
  return dialogRevision;
}

function rules() {
  showDialog(`<h2 id="dialog-title">How to play</h2><p>Play three rounds a day, from Easy to Hard. Find the pattern and guess the fourth tile.</p>
    <ol><li>You start with one clue. Enter one guess or pass.</li>
    <li>A pass or wrong guess reveals the next clue. A correct guess on clues 1, 2 or 3 earns <strong>5, 3 or 1 point</strong>. An unsolved round earns 0.</li>
    <li>Play all three rounds to share a score out of 15. Sign in to save it to your history.</li></ol>
    <p>Capitalization, accents and punctuation are flexible. Some puzzles accept alternate answers.</p>`);
}

function auth(mode = 'login') {
  if (state?.user) {
    const adminButton = state.user.adminMfa === 'setup'
      ? '<button class="button" type="button" data-mfa-start>Set up two-factor authentication</button>' : '';
    showDialog(`<h2 id="dialog-title">Your account</h2><p>Signed in as <strong>${escape(state.user.username)}</strong>.</p>
      <div class="button-row copy-bar"><button class="button primary" type="button" data-history>View history</button>
      <button class="button" type="button" data-logout>Sign out</button>${adminButton}</div><p class="error" id="auth-error" role="alert" hidden></p>`);
    return;
  }
  const signup = mode === 'signup';
  showDialog(`<h2 id="dialog-title">${signup ? 'Create an account' : 'Sign in'}</h2><p>Keep your daily scores and pick up on another device.</p>
    <form class="auth-form" id="auth-form" data-mode="${mode}">
      <label>Username<input name="username" required maxlength="24" minlength="3" pattern="[A-Za-z0-9_]{3,24}" autocomplete="username" autocapitalize="off"></label>
      <label>Password<input name="password" type="password" required maxlength="128" minlength="10" autocomplete="${signup ? 'new-password' : 'current-password'}"></label>
      ${signup ? '<p class="status-note">Use at least 10 characters.</p>' : ''}
      <p class="error" id="auth-error" role="alert" hidden></p>
      <button class="button primary" type="submit">${signup ? 'Create account' : 'Sign in'}</button>
      <button class="link-button" type="button" data-open="${signup ? 'login' : 'signup'}">${signup ? 'Already have an account? Sign in' : 'New here? Create an account'}</button>
    </form>`);
  dialog.querySelector('input')?.focus();
}

async function submitAuth(form) {
  const button = form.querySelector('[type=submit]');
  const fields = Object.fromEntries(new FormData(form));
  button.disabled = true;
  get('auth-error').hidden = true;
  try {
    const result = await api('account/' + form.dataset.mode, { method: 'POST', body: fields });
    if (result.challenge) {
      if (dialog.open && dialog.contains(form)) showMfaCode(result.challenge);
      return;
    }
    await loadToday();
    dialog.close();
    announce(`Signed in as ${state.user.username}.`);
  } catch (error) {
    showError(get('auth-error'), error);
  } finally {
    button.disabled = false;
  }
}

function showMfaSetup() {
  showDialog(`<h2 id="dialog-title">Set up admin 2FA</h2>
    <p>Use an authenticator app on your phone. First, confirm your Sequence.le password.</p>
    <form class="auth-form" id="mfa-setup-form">
      <label>Password<input name="password" type="password" required maxlength="128" autocomplete="current-password"></label>
      <p class="error" id="auth-error" role="alert" hidden></p>
      <button class="button primary" type="submit">Continue</button>
    </form>`);
  dialog.querySelector('input')?.focus();
}

async function beginMfaSetup(form) {
  const button = form.querySelector('[type=submit]');
  button.disabled = true;
  get('auth-error').hidden = true;
  try {
    const result = await api('account/admin-mfa/setup', { method: 'POST', body: Object.fromEntries(new FormData(form)) });
    if (dialog.open && dialog.contains(form)) showMfaCode(result.challenge, result.setupKey);
  } catch (error) {
    if (dialog.contains(form)) showError(get('auth-error'), error);
  } finally {
    button.disabled = false;
  }
}

function showMfaCode(challenge, setupKey) {
  const enrollment = Boolean(setupKey);
  showDialog(`<h2 id="dialog-title">${enrollment ? 'Add Sequence.le to your authenticator' : 'Verify admin sign-in'}</h2>
    <p>${enrollment
      ? 'Add an account in your authenticator and choose the option to enter a setup key. Name it Sequence.le and choose time-based if prompted.'
      : 'Enter the current six-digit code from your authenticator.'}</p>
    <form class="auth-form" id="mfa-code-form" data-challenge="${escape(challenge)}" data-enrollment="${enrollment}">
      ${enrollment ? `<label>Setup key<input class="setup-key" value="${escape(setupKey)}" readonly autocomplete="off"></label>
      <p>Keep the setup key private. Then enter the six-digit code your app shows.</p>` : ''}
      <label>Authenticator code<input name="code" inputmode="numeric" autocomplete="one-time-code"
        pattern="[0-9]{6}" maxlength="6" required></label>
      <p class="error" id="auth-error" role="alert" hidden></p>
      <button class="button primary" type="submit">${enrollment ? 'Enable 2FA' : 'Verify and sign in'}</button>
      <button class="link-button" type="button" ${enrollment ? 'data-mfa-start' : 'data-open="login"'}>Start over</button>
    </form>`);
  dialog.querySelector('[name=code]')?.focus();
}

async function submitMfaCode(form) {
  const button = form.querySelector('[type=submit]');
  const enrollment = form.dataset.enrollment === 'true';
  button.disabled = true;
  get('auth-error').hidden = true;
  try {
    await api('account/admin-mfa/verify', { method: 'POST',
      body: { challenge: form.dataset.challenge, code: new FormData(form).get('code') } });
    await loadToday();
    if (dialog.open && dialog.contains(form)) dialog.close();
    announce(enrollment ? 'Two-factor authentication enabled.' : 'Admin sign-in verified.');
    if (enrollment) await openAdmin();
  } catch (error) {
    if (dialog.contains(form)) showError(get('auth-error'), error);
  } finally {
    button.disabled = false;
  }
}

async function signOut(button) {
  button.disabled = true;
  try {
    await api('account/logout', { method: 'POST' });
    closeAdmin();
    await loadToday();
    dialog.close();
    announce('Signed out.');
  } catch (error) {
    showError(get('auth-error'), error);
  } finally {
    button.disabled = false;
  }
}

function share(game) {
  if (!game?.complete) return;
  const date = formatDate(game.date, { day: 'numeric', month: 'short', year: 'numeric' });
  const rows = game.rounds.map(round => {
    const track = [...round.attempts.map(attempt => symbols[attempt]), ...Array(3 - round.attempts.length).fill('⬜')].join('');
    return `${track} ${round.difficulty} ${round.points}/5`;
  });
  const result = [`Sequence.le · ${date}`, `${game.total}/15`, ...rows, location.origin].join('\n');
  showDialog(`<h2 id="dialog-title">Share your result</h2>
    <label class="form-label" for="share-text">Spoiler-free results</label>
    <textarea class="share-text" id="share-text" rows="6" readonly>${escape(result)}</textarea>
    <div class="copy-bar"><button class="button primary" type="button" data-copy>Copy result</button>
    <p id="copy-status" class="status-note" role="status"></p></div>`);
}

async function copyResult() {
  const field = get('share-text');
  try {
    await navigator.clipboard.writeText(field.value);
    get('copy-status').textContent = 'Copied to clipboard.';
  } catch {
    field.focus();
    field.select();
    get('copy-status').textContent = 'Text selected. Use your device’s Copy command.';
  }
}

async function showHistory(more = false) {
  if (!state?.user) return auth();
  if (!more) {
    historyGames = [];
    historyCursor = null;
  }
  const marker = showDialog('<h2 id="dialog-title">Your history</h2><p>Loading your games…</p>');
  try {
    const data = await api('history' + (historyCursor ? '?before=' + historyCursor : ''));
    if (!dialog.open || dialogRevision !== marker) return;
    historyGames.push(...data.games);
    historyCursor = data.next;
    showDialog(`<h2 id="dialog-title">Your history</h2>
      ${historyGames.length ? `<div class="history-list">${historyGames.map((game, index) => `
        <article class="history-item"><h3>${formatDate(game.date, { dateStyle: 'long' })}</h3>
        <span>${game.total}/15 · ${game.complete ? 'Complete' : `${game.rounds.filter(round => round.points != null).length}/3 rounds`}</span>
        ${game.complete ? `<button class="button" type="button" data-history-share="${index}">Share</button>` : ''}</article>`).join('')}</div>`
      : '<p>Your scores will appear here after you start playing.</p>'}
      ${historyCursor ? '<button class="link-button" type="button" data-history-more>Load older games</button>' : ''}`);
  } catch (error) {
    if (dialog.open && dialogRevision === marker) {
      showDialog(`<h2 id="dialog-title">Your history</h2><p role="alert">${escape(errorText(error))}</p>`);
    }
  }
}

function closeAdmin() {
  adminView.hidden = true;
  get('game-view').hidden = false;
}

async function openAdmin(date = state?.date, message = '') {
  if (!state?.user?.admin) return;
  if (state.user.adminMfa === 'setup') return showMfaSetup();
  if (state.user.adminMfa !== 'verified') {
    showDialog(`<h2 id="dialog-title">Verify admin sign-in</h2>
      <p>Sign out and sign in again to verify this session with your authenticator.</p>
      <button class="button primary copy-bar" type="button" data-logout>Sign out</button>
      <p class="error" id="auth-error" role="alert" hidden></p>`);
    return;
  }
  get('game-view').hidden = true;
  adminView.hidden = false;
  adminView.innerHTML = '<p class="loading">Loading puzzle editor…</p>';
  try {
    adminState = await api('admin/puzzle?date=' + encodeURIComponent(date));
    renderAdmin(message);
    get('editor-title').focus();
  } catch (error) {
    if (error.status === 403) {
      try {
        await loadToday();
        closeAdmin();
        if (!state.user) return auth();
        if (state.user.admin && state.user.adminMfa !== 'verified') return await openAdmin(date);
      } catch (reloadError) {
        error = reloadError;
      }
      adminView.hidden = false;
      get('game-view').hidden = true;
    }
    adminView.innerHTML = `<p role="alert">${escape(errorText(error))}</p><button class="button copy-bar" type="button" data-admin-close>Back to game</button>`;
  }
}

function renderAdmin(message) {
  const { date, today, puzzle, locked, schedule } = adminState;
  const fields = difficulties.map((difficulty, index) => {
    const round = puzzle?.rounds[index];
    return `<fieldset ${locked ? 'disabled' : ''}><legend><strong>${difficulty}</strong></legend>
      ${[0, 1, 2].map(clue => `<label>Clue ${clue + 1}<input name="clue-${index}-${clue}" maxlength="100" required value="${escape(round?.clues[clue])}"></label>`).join('')}
      <label>Answer<input name="answer-${index}" maxlength="100" required value="${escape(round?.answer)}"></label>
      <label>Accepted aliases<textarea name="aliases-${index}" rows="2" maxlength="2050" placeholder="One per line">${escape(round?.aliases.join('\n'))}</textarea></label>
      <label>Explanation<textarea name="explanation-${index}" rows="3" maxlength="650">${escape(round?.explanation)}</textarea></label>
    </fieldset>`;
  }).join('');
  adminView.innerHTML = `<div class="admin-header">
    <button class="link-button" type="button" data-admin-close>Back to game</button>
    <h1 id="editor-title" tabindex="-1">Puzzle editor</h1>
    <p class="status-note">Schedule three rounds for a date in ${escape(adminState.timezone)}.</p>
    </div>
    <div class="admin-panel paper">
      <form class="admin-toolbar" id="date-form"><label class="form-label" for="admin-date">Puzzle date</label>
        <input id="admin-date" name="date" type="date" value="${escape(date)}" required>
        <button class="button" type="submit">Open date</button></form>
      ${schedule.length ? `<div class="schedule" aria-label="Upcoming puzzles">${schedule.map(entry => `
        <button class="button" type="button" data-admin-date="${escape(entry.date)}">${entry.date === today ? 'Today' : formatDate(entry.date, { day: 'numeric', month: 'short' })}
        <small>${entry.published ? 'Scheduled' : 'Draft'}</small></button>`).join('')}</div>` : ''}
      <form class="admin-form" id="admin-form">
        <div class="editor-rounds">${fields}</div>
        <label class="checkbox"><input type="checkbox" name="published" ${puzzle?.published ? 'checked' : ''} ${locked ? 'disabled' : ''}> Publish on this date</label>
        <p class="status-note" id="admin-status" role="status">${escape(message || (locked ? 'This date is locked because play has begun or the day has passed.' : 'Leave unchecked to save a draft. Published puzzles go live at midnight.'))}</p>
        ${locked ? '' : '<button class="button primary" type="submit">Save puzzle</button>'}
      </form>
    </div>`;
}

async function savePuzzle(form) {
  const fields = new FormData(form);
  const button = form.querySelector('[type=submit]');
  const status = get('admin-status');
  const rounds = difficulties.map((_, index) => ({
    clues: [0, 1, 2].map(clue => fields.get(`clue-${index}-${clue}`)),
    answer: fields.get(`answer-${index}`),
    aliases: fields.get(`aliases-${index}`).split(/\r?\n/).map(alias => alias.trim()).filter(Boolean),
    explanation: fields.get(`explanation-${index}`),
  }));
  const published = fields.has('published');
  button.disabled = true;
  status.className = 'status-note';
  status.textContent = 'Saving…';
  try {
    await api('admin/puzzle?date=' + encodeURIComponent(adminState.date), {
      method: 'PUT', body: { published, revision: adminState.puzzle?.revision ?? 0, rounds },
    });
    await openAdmin(adminState.date, published ? 'Puzzle scheduled.' : 'Draft saved.');
  } catch (error) {
    status.className = 'error';
    status.textContent = errorText(error);
  } finally {
    button.disabled = false;
  }
}

document.addEventListener('submit', event => {
  const form = event.target;
  event.preventDefault();
  if (form.id === 'guess-form') void submitAttempt('guess');
  if (form.id === 'auth-form') void submitAuth(form);
  if (form.id === 'mfa-setup-form') void beginMfaSetup(form);
  if (form.id === 'mfa-code-form') void submitMfaCode(form);
  if (form.id === 'date-form') void openAdmin(new FormData(form).get('date'));
  if (form.id === 'admin-form') void savePuzzle(form);
});

document.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  const action = button.dataset;
  if (action.open === 'rules') rules();
  if (action.open === 'signup' || action.open === 'login') auth(action.open);
  if (button.classList.contains('dialog-close')) dialog.close();
  if (button.id === 'account-button') auth();
  if (button.id === 'history-button' || 'history' in action) void showHistory();
  if (button.id === 'admin-button' || 'adminOpen' in action) void openAdmin();
  if ('mfaStart' in action) showMfaSetup();
  if ('adminClose' in action) {
    closeAdmin();
    void loadToday().then(() => get('round-title')?.focus()).catch(showStartupError);
  }
  if (action.adminDate) void openAdmin(action.adminDate);
  if ('logout' in action) void signOut(button);
  if ('pass' in action) void submitAttempt('pass');
  if ('round' in action && !busy) {
    selected = Number(action.round);
    feedback = '';
    renderGame();
    get('round-title')?.focus();
  }
  if ('share' in action) share(state.game);
  if ('historyShare' in action) share(historyGames[Number(action.historyShare)]);
  if ('historyMore' in action) void showHistory(true);
  if ('copy' in action) void copyResult();
  if ('reload' in action) void loadToday().catch(showStartupError);
});

function showStartupError(error) {
  board.innerHTML = `<div class="empty"><h2>Couldn’t load the puzzle</h2><p role="alert">${escape(errorText(error))}</p>
    <button class="button primary" type="button" data-reload>Try again</button></div>`;
}

dialog.addEventListener('close', () => {
  if (!dialog.open) dialogContent.replaceChildren();
});

loadToday().catch(showStartupError);
