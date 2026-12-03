import { openStore, transaction } from './store.mjs';

const [operation, username] = process.argv.slice(2);
if (!['grant', 'revoke', 'reset-mfa'].includes(operation) || !/^[a-zA-Z0-9_]{3,24}$/.test(username ?? '')) {
  console.error('Usage: node manage.mjs grant|revoke|reset-mfa USERNAME');
  process.exit(1);
}
const database = openStore();
transaction(database, () => {
  const account = database.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (!account) {
    console.error('That account does not exist. Create it on Sequence.le first.');
    process.exitCode = 1;
    return;
  }
  if (operation === 'grant') {
    database.prepare('UPDATE users SET admin = 1 WHERE id = ?').run(account.id);
    console.log('Admin access granted. The account must complete two-factor authentication to edit puzzles.');
    return;
  }
  database.prepare('DELETE FROM admin_challenges WHERE user_id = ?').run(account.id);
  const sessionLookup = 'SELECT sessions.token_hash FROM sessions JOIN players ON players.id = sessions.player_id WHERE players.user_id = ?';
  if (operation === 'revoke') {
    database.prepare('UPDATE users SET admin = 0 WHERE id = ?').run(account.id);
    database.prepare(`DELETE FROM admin_sessions WHERE token_hash IN (${sessionLookup})`).run(account.id);
    console.log('Admin access revoked.');
    return;
  }
  database.prepare('DELETE FROM admin_totp WHERE user_id = ?').run(account.id);
  database.prepare('DELETE FROM sessions WHERE player_id IN (SELECT id FROM players WHERE user_id = ?)').run(account.id);
  console.log('Authenticator removed and sessions signed out. The account must set up a new authenticator.');
});
database.close();
