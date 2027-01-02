'use strict';

const {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} = require('node:crypto');

/**
 * Enkripsi dua arah untuk credential yang harus dipakai ulang (token bot
 * Telegram). Kunci diturunkan dari SESSION_SECRET agar tidak perlu secret
 * tambahan di .env.
 */
const VERSION = 'v1';
const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;

function deriveKey(secret) {
  if (typeof secret !== 'string' || secret.length === 0) {
    throw new Error('SESSION_SECRET wajib diisi untuk enkripsi token');
  }
  return createHash('sha256').update(secret, 'utf8').digest();
}

function encryptSecret(plainText, secret) {
  if (typeof plainText !== 'string') {
    throw new TypeError('Nilai yang dienkripsi harus string');
  }
  const key = deriveKey(secret);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plainText, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [
    VERSION,
    iv.toString('base64url'),
    tag.toString('base64url'),
    ciphertext.toString('base64url'),
  ].join('.');
}

function decryptSecret(payload, secret) {
  if (typeof payload !== 'string') return null;
  const parts = payload.split('.');
  if (parts.length !== 4 || parts[0] !== VERSION) return null;

  try {
    const key = deriveKey(secret);
    const iv = Buffer.from(parts[1], 'base64url');
    const tag = Buffer.from(parts[2], 'base64url');
    const ciphertext = Buffer.from(parts[3], 'base64url');
    if (iv.length !== IV_BYTES || tag.length !== 16) return null;

    const decipher = createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    return null;
  }
}

module.exports = {
  decryptSecret,
  encryptSecret,
};
