const test = require('node:test');
const assert = require('node:assert/strict');

const {
  parseChatIds,
  rawChatIdTokens,
  encryptBotToken,
  resolveBotToken,
  buildExpiryMessage,
  buildTestMessage,
} = require('./telegram');
const { encryptSecret, decryptSecret } = require('../utils/secretBox');

test('parseChatIds memvalidasi, memecah, dan deduplikasi multi chat ID', () => {
  const raw = '123456789, -1001234567890\n@nama_channel 123456789 ; invalid id';
  assert.deepEqual(parseChatIds(raw), ['123456789', '-1001234567890', '@nama_channel']);
  assert.deepEqual(parseChatIds(['1111', '1111', 'abc', '@kanal_1']), ['1111', '@kanal_1']);
  assert.deepEqual(parseChatIds(null), []);
});

test('rawChatIdTokens mendeteksi token mentah termasuk yang tidak valid', () => {
  assert.deepEqual(rawChatIdTokens('123, abc'), ['123', 'abc']);
  assert.deepEqual(rawChatIdTokens(''), []);
});

test('secretBox enkripsi/dekripsi token bot roundtrip dan menolak secret salah', () => {
  const secret = 'rahasia-uji-yang-cukup-panjang-untuk-aes';
  const enc = encryptSecret('123456:ABC-def', secret);
  assert.ok(enc.startsWith('v1.'));
  assert.equal(decryptSecret(enc, secret), '123456:ABC-def');
  assert.equal(decryptSecret(enc, 'secret-lain'), null);
});

test('resolveBotToken mendukung token terenkripsi dan plaintext lama', () => {
  const prev = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = 'rahasia-uji-yang-cukup-panjang-untuk-aes';
  try {
    const enc = encryptBotToken('999:XYZ');
    assert.deepEqual(resolveBotToken(enc), { token: '999:XYZ', tokenSet: true, tokenBroken: false });
    assert.deepEqual(resolveBotToken('legacy-token'), { token: 'legacy-token', tokenSet: true, tokenBroken: false });
    assert.deepEqual(resolveBotToken(null), { token: null, tokenSet: false, tokenBroken: false });
    assert.equal(resolveBotToken('v1.rusak').tokenBroken, true);
  } finally {
    if (prev === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = prev;
  }
});

test('buildExpiryMessage memuat data produk dan meng-escape HTML', () => {
  const text = buildExpiryMessage({
    storeName: 'Toko <A&B>',
    product: {
      name: 'Indomie <Goreng>',
      brand: 'Indofood',
      gtin: '8991234567890',
      batch: 'B1',
      expiryDate: new Date('2027-01-10T00:00:00Z'),
      quantity: 5,
      unit: 'pcs',
    },
    alarmLabel: 'Semua Produk 1 BULAN',
    sisaHari: 8,
  });
  assert.match(text, /Notifikasi Expira/);
  assert.match(text, /Indomie &lt;Goreng&gt;/);
  assert.match(text, /Toko &lt;A&amp;B&gt;/);
  assert.match(text, /Sisa: <b>8 hari lagi<\/b>/);
  assert.match(text, /Kadaluarsa: 2027-01-10/);
});

test('buildTestMessage menyertakan nama toko', () => {
  const text = buildTestMessage({ storeName: 'Warung Uji' });
  assert.match(text, /Tes Notifikasi Telegram/);
  assert.match(text, /Warung Uji/);
});
