// Diagnosa MQTT: cek kredensial, hasil CONNECT, izin topik, dan izin publish.
// Cara pakai: npm run mqtt-check   (tidak butuh database)
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mqtt = require('mqtt');
const { getMqttIdentity, legacyTopicVars } = require('../config/mqttTopics');

const url = process.env.MQTT_URL || `mqtt://${process.env.MQTT_HOST || 'localhost'}:${process.env.MQTT_PORT_TCP || 1883}`;
const identity = getMqttIdentity();
const topics = identity.topics;
const password = process.env.MQTT_PASSWORD || '';

const REASON_V5 = {
  0: 'Success', 128: 'Unspecified error', 129: 'Malformed packet', 130: 'Protocol error',
  131: 'Implementation specific error', 132: 'Unsupported protocol version', 133: 'Client ID not valid',
  134: 'Bad username or password', 135: 'Not authorized', 136: 'Server unavailable', 137: 'Server busy',
  138: 'Banned', 139: 'Bad authentication method', 140: 'Topic filter invalid', 141: 'Topic name invalid',
  142: 'Packet identifier in use', 143: 'Packet identifier not found', 144: 'Receive maximum exceeded',
  145: 'Topic alias invalid', 146: 'Packet too large', 147: 'Message rate too high', 148: 'Quota exceeded',
  149: 'Administrative action', 150: 'Payload format invalid', 151: 'Retain not supported',
  152: 'QoS not supported', 153: 'Use another server', 154: 'Server moved',
  155: 'Shared subscription not supported', 156: 'Connection rate exceeded', 157: 'Maximum connect time',
  158: 'Subscription identifiers not supported', 159: 'Wildcard subscription not supported',
};
const REASON_V4 = {
  1: 'Unacceptable protocol version', 2: 'Identifier rejected', 3: 'Server unavailable',
  4: 'Bad username or password', 5: 'Not authorized',
};

function reasonText(version, code) {
  if (code === undefined || code === null) return 'tidak ada kode';
  const map = version === 5 ? REASON_V5 : REASON_V4;
  return `${code} (0x${Number(code).toString(16)}) ${map[code] || 'kode tidak dikenal'}`;
}

function isAuthReason(version, code) {
  if (version === 5) return code === 134 || code === 135 || code === 138;
  return code === 4 || code === 5;
}

function isAuthMessage(message) {
  const m = String(message || '').toLowerCase();
  return m.includes('not authorized') || m.includes('not authorised') || m.includes('bad user name') || m.includes('bad username');
}

// ---------- Cek isi .env (tanpa membocorkan password) ----------
function rawEnvValue(key) {
  const file = path.join(process.cwd(), '.env');
  if (!fs.existsSync(file)) return null;
  const line = fs.readFileSync(file, 'utf8').split(/\r?\n/).find((l) => new RegExp('^\\s*' + key + '\\s*=').test(l));
  if (!line) return null;
  return line.slice(line.indexOf('=') + 1).trim();
}

function stripQuotes(v) {
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1);
  return v;
}

function checkEnv() {
  console.log('\n===== Cek .env =====');
  const rawPass = rawEnvValue('MQTT_PASSWORD');
  const rawUser = rawEnvValue('MQTT_USERNAME');

  console.log(`Username : ${identity.username || '(kosong)'} (${identity.username.length} karakter)`);
  console.log(`Password : ${password.length} karakter (isi tidak ditampilkan)`);

  let suspicious = false;
  const warn = (msg) => { suspicious = true; console.log('  [PERINGATAN] ' + msg); };

  if (!identity.username) warn('MQTT_USERNAME kosong. Broker kemungkinan menolak koneksi anonim.');
  if (!password) warn('MQTT_PASSWORD kosong.');
  if (/^\s|\s$/.test(password)) warn('Password diawali/diakhiri spasi. Hapus spasinya.');
  if (/[^\x20-\x7e]/.test(password)) warn('Password mengandung karakter non-ASCII. Pastikan bukan hasil copy dari dokumen.');
  if (/^\s|\s$/.test(identity.username)) warn('Username diawali/diakhiri spasi.');

  if (rawPass !== null) {
    const unquoted = !/^["']/.test(rawPass);
    if (unquoted && rawPass.includes('#')) warn('Password di .env mengandung tanda # tanpa tanda kutip. Semua karakter setelah # dipotong oleh dotenv. Bungkus dengan tanda kutip.');
    if (stripQuotes(rawPass) !== password) warn('Nilai password yang dibaca Node BERBEDA dengan isi file .env (kemungkinan escape, #, atau karakter khusus). Gunakan tanda kutip.');
  }
  if (rawUser !== null && stripQuotes(rawUser) !== identity.username) {
    warn('Nilai username yang dibaca Node berbeda dengan isi file .env.');
  }

  const legacy = legacyTopicVars();
  if (legacy.length) {
    console.log(`  Info: ${legacy.join(', ')} masih ada di .env dan sekarang DIABAIKAN (topik otomatis dari username).`);
  }
  if (!suspicious) console.log('  Format .env terlihat wajar.');
}

// ---------- Connect test ----------
function connectOnce(version) {
  return new Promise((resolve) => {
    const client = mqtt.connect(url, {
      clientId: 'expira-check-' + Math.random().toString(16).slice(2, 8),
      username: identity.username || undefined,
      password: password || undefined,
      connectTimeout: 10000,
      keepalive: 15,
      protocolVersion: version,
      reconnectPeriod: 0,
    });
    let done = false;
    let lastCode;
    let lastError;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (!result.ok) client.end(true);
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, timeout: true }), 13000);
    client.on('connect', (packet) => finish({ ok: true, code: packet && packet.reasonCode, client }));
    client.on('connack', (packet) => {
      if (packet && typeof packet.reasonCode === 'number' && packet.reasonCode >= 128) {
        lastCode = packet.reasonCode;
        finish({ ok: false, code: lastCode });
      }
    });
    client.on('error', (err) => {
      lastError = err.message;
      // beri kesempatan paket CONNACK tiba agar kode alasan spesifik terbaca
      setTimeout(() => finish({ ok: false, code: lastCode, error: lastError }), 400);
    });
  });
}

function subscribeOnce(client, topic) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, detail: 'timeout tanpa jawaban broker' }), 8000);
    client.subscribe(topic, { qos: 0 }, (err, granted) => {
      clearTimeout(timer);
      if (err) return resolve({ ok: false, detail: err.message });
      const g = (granted || [])[0];
      const code = g ? g.qos : 128;
      resolve({ ok: !(typeof code === 'number' && code >= 128), detail: 'granted=' + JSON.stringify(granted) });
    });
  });
}

function publishOnce(client, topic) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, detail: 'timeout: tidak ada PUBACK (mungkin dibuang broker)' }), 8000);
    client.publish(topic, JSON.stringify({ test: 'expira-mqtt-check', at: new Date().toISOString() }), { qos: 1 }, (err) => {
      clearTimeout(timer);
      if (err) return resolve({ ok: false, detail: err.message });
      resolve({ ok: true, detail: 'PUBACK diterima' });
    });
  });
}

const AUTH_CHECKLIST = [
  'Username dan password di .env harus sama persis dengan akun di dashboard broker (EMQX). Username bersifat case-sensitive.',
  'Reset password akun di dashboard broker, lalu copy-paste ulang ke .env. Jangan mengetik manual.',
  'Pastikan akun berstatus aktif (tidak disabled/banned) dan berada di cluster broker MQTT yang sama.',
  'Jika akun baru memang belum dibuat, buat dulu di dashboard EMQX, lalu uji dengan "npm run mqtt-check".',
  'Untuk memastikan broker & jaringan normal, uji juga akun lain yang Anda tahu masih aktif.',
];

(async () => {
  console.log('===== Identitas MQTT =====');
  console.log('Broker   :', url);
  console.log('Akun     :', identity.username || '(anonim)');
  console.log('Prefix   :', identity.base, '(otomatis dari username)');
  console.log('Topik    :');
  console.log('  scan   :', topics.scan);
  console.log('  status :', topics.status);
  console.log('  notify :', topics.notify);
  console.log('  cmd    :', topics.cmd);
  console.log('  state  :', topics.state);

  checkEnv();

  let authFailed = false;
  let lastVersion = 5;

  for (const version of [5, 4]) {
    lastVersion = version;
    console.log(`\n===== CONNECT MQTT v${version} =====`);
    const res = await connectOnce(version);
    if (res.timeout) { console.log('Timeout: broker tidak menjawab. Cek jaringan/port.'); continue; }
    if (!res.ok) {
      if (res.code !== undefined) {
        console.log('DITOLAK:', reasonText(version, res.code));
        if (isAuthReason(version, res.code)) authFailed = true;
      } else {
        console.log('DITOLAK:', res.error || 'broker menolak tanpa kode alasan');
        if (isAuthMessage(res.error)) authFailed = true;
      }
      continue;
    }
    console.log('CONNECT OK' + (res.code !== undefined ? ' (' + reasonText(version, res.code) + ')' : ''));
    console.log('Login diterima. Topik TIDAK memengaruhi tahap ini.');

    for (const [label, topic] of [['scan', topics.scan], ['status', topics.status], ['state', topics.state]]) {
      const sub = await subscribeOnce(res.client, topic);
      console.log(`SUB ${label.padEnd(6)} ${topic} -> ${sub.ok ? 'DIIZINKAN' : 'DITOLAK'} (${sub.detail})`);
    }
    const pubNotify = await publishOnce(res.client, topics.notify);
    console.log(`PUB notify ${topics.notify} -> ${pubNotify.ok ? 'DIIZINKAN' : 'DITOLAK'} (${pubNotify.detail})`);
    const pubCmd = await publishOnce(res.client, topics.cmd);
    console.log(`PUB cmd    ${topics.cmd} -> ${pubCmd.ok ? 'DIIZINKAN' : 'DITOLAK'} (${pubCmd.detail})`);
    res.client.end(true);
  }

  if (authFailed) {
    console.log('\n===== KESIMPULAN =====');
    console.log('Broker menolak LOGIN (bukan topik). Kombinasi username+password di .env tidak cocok dengan akun di broker.');
    console.log('Kemungkinan: akun belum dibuat, password salah/typo, akun disabled, atau password mengandung spasi/karakter yang terpotong.');
    AUTH_CHECKLIST.forEach((h, i) => console.log(`${i + 1}. ${h}`));
    console.log('\nSetelah akun diperbaiki, jalankan lagi: npm run mqtt-check');
  }

  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
