'use strict';

const { encryptSecret, decryptSecret } = require('../utils/secretBox');

const TELEGRAM_API = 'https://api.telegram.org';
const MAX_TELEGRAM_CHARS = 3600;
const MAX_CHAT_IDS = 50;

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/**
 * Pecah input chat ID (textarea/array) lalu validasi dan deduplikasi.
 * Format valid: ID angka (termasuk grup negatif) atau @username channel.
 */
function parseChatIds(value) {
  let entries = [];
  if (Array.isArray(value)) entries = value;
  else if (typeof value === 'string') entries = value.split(/[\s,;]+/);
  else return [];

  const seen = new Set();
  const result = [];
  for (const entry of entries) {
    const chatId = String(entry == null ? '' : entry).trim();
    if (!chatId || chatId.length > 64 || seen.has(chatId)) continue;
    if (!/^-?\d{4,20}$/.test(chatId) && !/^@[A-Za-z0-9_]{5,32}$/.test(chatId)) continue;
    seen.add(chatId);
    result.push(chatId);
  }
  return result;
}

function rawChatIdTokens(value) {
  if (Array.isArray(value)) return value.map((v) => String(v == null ? '' : v).trim()).filter(Boolean);
  return String(value || '').split(/[\s,;]+/).map((v) => v.trim()).filter(Boolean);
}

/**
 * Token tersimpan bisa berupa ciphertext v1.* atau plaintext lama (sebelum
 * fitur enkripsi). Plaintext tetap didukung agar data lama tidak hilang.
 */
function resolveBotToken(raw) {
  if (!raw) return { token: null, tokenSet: false, tokenBroken: false };
  const value = String(raw);
  if (value.startsWith('v1.')) {
    const token = decryptSecret(value, process.env.SESSION_SECRET);
    return { token, tokenSet: true, tokenBroken: !token };
  }
  return { token: value, tokenSet: true, tokenBroken: false };
}

function encryptBotToken(token) {
  return encryptSecret(String(token), process.env.SESSION_SECRET);
}

function formatTimestamp(date = new Date()) {
  try {
    return new Intl.DateTimeFormat('id-ID', {
      timeZone: process.env.TZ || 'Asia/Jakarta',
      dateStyle: 'medium',
      timeStyle: 'medium',
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

function truncateLines(lines) {
  let text = lines.join('\n');
  if (text.length <= MAX_TELEGRAM_CHARS) return text;
  const suffix = '\n… dipotong';
  const kept = [];
  let length = 0;
  for (const line of lines) {
    const extra = (kept.length > 0 ? 1 : 0) + line.length;
    if (length + extra + suffix.length > MAX_TELEGRAM_CHARS) break;
    kept.push(line);
    length += extra;
  }
  return `${kept.join('\n')}${suffix}`;
}

function buildExpiryMessage({ storeName, product, alarmLabel, sisaHari }) {
  const lines = [
    '⚠️ <b>Notifikasi Expira</b>',
    `<b>${escapeHtml(product?.name || 'Produk')}</b>`,
  ];
  if (product?.brand) lines.push(`Brand: ${escapeHtml(product.brand)}`);
  if (product?.gtin) lines.push(`GTIN: <code>${escapeHtml(product.gtin)}</code>`);
  if (product?.batch) lines.push(`Batch: ${escapeHtml(product.batch)}`);
  if (product?.expiryDate) {
    const exp = new Date(product.expiryDate);
    if (!Number.isNaN(exp.getTime())) lines.push(`Kadaluarsa: ${escapeHtml(exp.toISOString().slice(0, 10))}`);
  }
  if (sisaHari !== undefined && sisaHari !== null && Number.isFinite(Number(sisaHari))) {
    const days = Number(sisaHari);
    lines.push(`Sisa: <b>${days <= 0 ? 'sudah lewat / hari ini' : `${days} hari lagi`}</b>`);
  }
  if (product?.quantity !== undefined && product?.quantity !== null) {
    lines.push(`Qty: ${escapeHtml(product.quantity)} ${escapeHtml(product.unit || 'pcs')}`);
  }
  if (alarmLabel) lines.push(`Alarm: ${escapeHtml(alarmLabel)}`);
  if (storeName) lines.push(`Toko: ${escapeHtml(storeName)}`);
  lines.push(`Waktu: ${escapeHtml(formatTimestamp(new Date()))}`);
  return truncateLines(lines);
}

function buildTestMessage({ storeName }) {
  return truncateLines([
    '🔔 <b>Expira — Tes Notifikasi Telegram</b>',
    `Toko: ${escapeHtml(storeName || '-')}`,
    `Waktu: ${escapeHtml(formatTimestamp(new Date()))}`,
    'Bot Telegram siap mengirim notifikasi produk mendekati kadaluarsa.',
  ]);
}

async function sendTelegramBot(token, chatId, text) {
  const response = await fetch(`${TELEGRAM_API}/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }),
    signal: AbortSignal.timeout(10000),
  });

  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok || !body || body.ok !== true) {
    const reason = body && body.description
      ? body.description
      : `HTTP ${response.status} dari Telegram`;
    throw new Error(reason);
  }
  return body.result;
}

async function sendTelegramToAll({ token, chatIds, text }) {
  const results = await Promise.all(
    chatIds.map(async (chatId) => {
      try {
        await sendTelegramBot(token, chatId, text);
        return { chatId, ok: true };
      } catch (error) {
        return { chatId, ok: false, error: error.message };
      }
    }),
  );
  const failed = results.filter((item) => !item.ok);
  return { results, failed: failed.length };
}

function storedChatIds(setting) {
  let chatIds = parseChatIds(setting?.telegramChatIds);
  if (chatIds.length === 0 && setting?.telegramChatId) {
    chatIds = parseChatIds(setting.telegramChatId);
  }
  return chatIds;
}

async function getTelegramView(prisma) {
  const setting = await prisma.setting.findUnique({ where: { id: 1 } });
  const resolved = resolveBotToken(setting?.telegramBotToken);
  const chatIds = storedChatIds(setting);
  return {
    enabled: Boolean(setting?.telegramEnabled),
    tokenSet: resolved.tokenSet,
    tokenBroken: resolved.tokenBroken,
    chatIds,
    chatIdsText: chatIds.join('\n'),
    lastTestAt: setting?.telegramLastTestAt || null,
    lastError: setting?.telegramLastError || null,
  };
}

async function sendTestTelegram(prisma, text) {
  const setting = await prisma.setting.findUnique({ where: { id: 1 } });
  if (!setting) throw new Error('Pengaturan belum ada.');
  const resolved = resolveBotToken(setting.telegramBotToken);
  if (!resolved.token) {
    throw new Error(
      resolved.tokenBroken
        ? 'Token bot tidak dapat didekripsi. Simpan ulang token.'
        : 'Token bot Telegram belum diisi.',
    );
  }
  const chatIds = storedChatIds(setting);
  if (chatIds.length === 0) throw new Error('Belum ada chat ID valid.');

  const result = await sendTelegramToAll({ token: resolved.token, chatIds, text });
  const firstError = result.results.find((item) => !item.ok)?.error || null;
  await prisma.setting.update({
    where: { id: 1 },
    data: {
      telegramLastTestAt: new Date(),
      telegramLastError: result.failed > 0 ? String(firstError || 'Gagal mengirim').slice(0, 2000) : null,
    },
  }).catch(() => {});
  return result;
}

/**
 * Kirim notifikasi alarm kadaluarsa ke semua chat ID terdaftar bila fitur
 * Telegram aktif. Dipanggil dari alarmCheck setelah notifikasi WEB baru dibuat.
 */
async function sendTelegramNotification(prisma, { product, alarmLabel, sisaHari }) {
  const setting = await prisma.setting.findUnique({ where: { id: 1 } });
  if (!setting || !setting.telegramEnabled) return { skipped: true, reason: 'disabled' };
  const resolved = resolveBotToken(setting.telegramBotToken);
  if (!resolved.token) return { skipped: true, reason: 'token' };
  const chatIds = storedChatIds(setting);
  if (chatIds.length === 0) return { skipped: true, reason: 'chat_ids' };

  const text = buildExpiryMessage({
    storeName: setting.storeName,
    product,
    alarmLabel,
    sisaHari,
  });
  const result = await sendTelegramToAll({ token: resolved.token, chatIds, text });
  const firstError = result.results.find((item) => !item.ok)?.error || null;
  await prisma.setting.update({
    where: { id: 1 },
    data: {
      telegramLastError: result.failed > 0 ? String(firstError || 'Gagal mengirim').slice(0, 2000) : null,
    },
  }).catch(() => {});
  return result;
}

module.exports = {
  MAX_CHAT_IDS,
  parseChatIds,
  rawChatIdTokens,
  resolveBotToken,
  encryptBotToken,
  buildExpiryMessage,
  buildTestMessage,
  sendTelegramBot,
  sendTelegramToAll,
  getTelegramView,
  sendTestTelegram,
  sendTelegramNotification,
};
