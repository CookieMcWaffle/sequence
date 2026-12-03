import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const base32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function loadMfaKey(databasePath, configuredKey, production) {
  if (configuredKey) {
    if (!/^[a-f\d]{64}$/i.test(configuredKey)) throw new Error('ADMIN_MFA_KEY must contain exactly 64 hexadecimal characters.');
    return Buffer.from(configuredKey, 'hex');
  }
  if (production) throw new Error('Set ADMIN_MFA_KEY before starting production.');
  if (databasePath === ':memory:') return randomBytes(32);
  const path = databasePath + '.mfa-key';
  try {
    writeFileSync(path, randomBytes(32), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const key = readFileSync(path);
  if (key.length !== 32) throw new Error('The local admin authenticator key is invalid.');
  return key;
}

export function encodeSetupKey(secret) {
  let bits = 0;
  let pending = 0;
  let result = '';
  for (const byte of secret) {
    pending = (pending << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      result += base32[(pending >>> bits) & 31];
    }
  }
  if (bits) result += base32[(pending << (5 - bits)) & 31];
  return result;
}

export function sealSecret(key, userId, secret) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(String(userId)));
  const encrypted = Buffer.concat([cipher.update(secret), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
}

export function unsealSecret(key, userId, encrypted) {
  const data = Buffer.from(encrypted, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
  decipher.setAAD(Buffer.from(String(userId)));
  decipher.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]);
}

export function totpCode(secret, step, digits = 6) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', secret).update(counter).digest();
  const offset = digest.at(-1) & 15;
  const value = digest.readUInt32BE(offset) & 0x7fff_ffff;
  return String(value % (10 ** digits)).padStart(digits, '0');
}

export function validTotpStep(secret, code, time, lastStep = -1) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return null;
  const current = Math.floor(time / 30_000);
  const input = Buffer.from(code);
  for (const step of [current + 1, current, current - 1]) {
    if (step >= 0 && step > lastStep && timingSafeEqual(input, Buffer.from(totpCode(secret, step)))) {
      return step;
    }
  }
  return null;
}
