const mqtt = require('mqtt');
const { getMqttIdentity, legacyTopicVars } = require('../config/mqttTopics');
const { SCAN_ROOM } = require('../config/realtime');

let client = null;
let deviceOnline = false;
let deviceState = null;
let lastScan = null;
let lastError = null;
let subscribedTopics = [];
let authHintShown = false;

const AUTH_HINTS = [
  'Cek ulang akun di dashboard broker (EMQX): username harus sama persis (huruf besar/kecil), akun aktif, dan password baru saja di-reset.',
  'Saat membuat/mengubah password di dashboard, pastikan tidak ada spasi ikut ter-copy di awal/akhir.',
  'Password di .env sebaiknya dibungkus tanda kutip. Karakter # tanpa kutip akan memotong password.',
  'Jika akun baru belum bisa connect, uji dulu dengan MQTTX / npm run mqtt-check memakai akun itu.',
];

function fmtGranted(granted) {
  try { return JSON.stringify(granted); } catch { return String(granted); }
}

function isAuthError(message) {
  const m = String(message || '').toLowerCase();
  return m.includes('not authorized') || m.includes('bad user name') || m.includes('bad username') || m.includes('not authorised');
}

function explainAuthError() {
  if (authHintShown) return;
  authHintShown = true;
  console.error('[MQTT] Login broker DITOLAK. Ini masalah username/password, BUKAN topik.');
  AUTH_HINTS.forEach((h, i) => console.error(`[MQTT]   ${i + 1}. ${h}`));
  console.error('[MQTT] Jalankan "npm run mqtt-check" untuk diagnosa rinci (tanpa perlu database).');
}

function subscribeOne(topic, qos = 0) {
  if (!client || !client.connected) return;
  client.subscribe(topic, { qos }, (err, granted) => {
    if (err) {
      lastError = `subscribe ${topic}: ${err.message}`;
      console.error('[MQTT] subscribe err', topic, '-', err.message);
      console.error('[MQTT] Topik ditolak broker (ACL). Kalau prefix mengikuti username tapi tetap ditolak, minta admin broker memberi hak SUB/PUB pada prefix tersebut.');
    } else {
      console.log('[MQTT] subscribed:', topic, 'granted=' + fmtGranted(granted));
      if (!subscribedTopics.includes(topic)) subscribedTopics.push(topic);
    }
  });
}

// Jumlah socket yang sedang membuka halaman Add Product.
// Scan dari alat hanya disimpan/diteruskan bila halaman itu terbuka.
function scanRoomSize(io) {
  const room = io?.sockets?.adapter?.rooms?.get(SCAN_ROOM);
  return room ? room.size : 0;
}

function snapshot() {
  const connected = !!client?.connected;
  return {
    // Status perangkat hanya bermakna selama koneksi web ke broker hidup.
    online: connected && deviceOnline,
    connected,
    lastScan,
    state: deviceState,
  };
}

function initMqtt(prisma, io) {
  const url = process.env.MQTT_URL || `mqtt://${process.env.MQTT_HOST || 'localhost'}:${process.env.MQTT_PORT_TCP || 1883}`;
  const protocolVersion = parseInt(process.env.MQTT_PROTOCOL_VERSION || '5', 10) || 5;
  const identity = getMqttIdentity();
  const topics = identity.topics;

  const opts = {
    clientId: 'expira-web-' + Math.random().toString(16).slice(2, 8),
    username: identity.username || undefined,
    password: process.env.MQTT_PASSWORD || undefined,
    reconnectPeriod: 5000,
    connectTimeout: 10000,
    keepalive: 30,
    protocolVersion,
    resubscribe: true,
  };

  const ignored = legacyTopicVars();
  if (ignored.length) {
    console.warn(`[MQTT] ${ignored.join(', ')} diabaikan. Topik otomatis dari MQTT_USERNAME/MQTT_TOPIC_BASE.`);
  }
  console.log(`[MQTT] connecting to ${url} (mqtt v${protocolVersion}, user=${identity.username || '-'})`);
  console.log(`[MQTT] prefix topik: ${identity.base} | publish=${identity.pubBase} | scan=${topics.scan}`);
  client = mqtt.connect(url, opts);

  client.on('connect', (packet) => {
    console.log('[MQTT] connected', url, packet && packet.reasonCode !== undefined ? `(connack reason=${packet.reasonCode})` : '');
    authHintShown = false;
    lastError = null;
    subscribedTopics = [];
    subscribeOne(topics.scan);
    subscribeOne(topics.status, 1);
    subscribeOne(topics.state, 1);
    io.emit('device:status', { ...snapshot(), lastScan });
  });

  client.on('error', (e) => {
    lastError = e.message;
    console.error('[MQTT] error:', e.message);
    if (isAuthError(e.message)) explainAuthError();
  });

  client.on('offline', () => console.log('[MQTT] offline'));
  client.on('reconnect', () => console.log('[MQTT] reconnecting...'));
  client.on('close', () => {
    deviceOnline = false;
    io.emit('device:status', snapshot());
    console.log('[MQTT] connection closed');
  });
  client.on('disconnect', (packet) => console.log('[MQTT] broker sent DISCONNECT', packet ? JSON.stringify({ reason: packet.reasonCode, props: packet.properties }) : ''));

  client.on('message', async (messageTopic, payload) => {
    const text = payload.toString();
    try {
      if (messageTopic === topics.status) {
        const s = text.trim().toLowerCase().replace(/^"|"$/g, '');
        deviceOnline = (s === 'online' || s === '1' || s === 'true');
        io.emit('device:status', snapshot());
        return;
      }

      if (messageTopic === topics.state) {
        let data;
        try { data = JSON.parse(text); } catch { data = null; }
        if (!data || typeof data !== 'object') return;
        deviceState = { ...data, receivedAt: new Date().toISOString() };
        io.emit('device:state', deviceState);
        io.emit('device:status', snapshot());
        return;
      }

      if (messageTopic === topics.scan) {
        let data;
        try { data = JSON.parse(text); } catch { data = { gtin: text.trim() }; }

        // Firmware hanya mengirim scan valid. Flag valid=false tetap dihormati
        // agar scan yang tidak lolos validasi tidak pernah masuk database.
        if (data.valid === false) {
          console.log('[MQTT] scan invalid diabaikan:', data.gtin || text.slice(0, 40));
          return;
        }

        const gtin = String(data.gtin || data.barcode || '').trim();
        if (!gtin) return;

        // Scan juga berfungsi sebagai heartbeat: alat jelas sedang hidup.
        const wasOffline = !deviceOnline;
        deviceOnline = true;

        const listeners = scanRoomSize(io);
        if (listeners === 0) {
          console.log('[MQTT] scan dibuang (halaman Add Product tidak terbuka):', gtin);
          if (wasOffline) io.emit('device:status', snapshot());
          return;
        }

        const batch = data.batch ? String(data.batch).trim() : null;
        const accepted = {
          gtin,
          at: new Date().toISOString(),
          mode: data.mode || null,
          symbology: data.symbology || null,
          valid: true,
          listeners,
        };
        lastScan = accepted;

        await prisma.iotScan.create({
          data: {
            gtin,
            batch,
            rawPayload: { raw: text.slice(0, 1000), parsed: data },
            source: 'ESP32',
          },
        }).catch((err) => console.error('[MQTT] simpan scan gagal:', err.message));

        io.to(SCAN_ROOM).emit('scan:new', accepted);
        io.emit('device:status', snapshot());
        console.log('[MQTT] scan diterima:', gtin, `(${listeners} halaman aktif)`);
      }
    } catch (e) { console.error('[MQTT] handle err', e.message); }
  });

  return {
    get client() { return client; },
    getStatus: () => ({
      online: deviceOnline,
      connected: !!client?.connected,
      lastScan,
      state: deviceState,
      url,
      prefix: identity.base,
      topics,
      subscribedTopics,
      lastError,
    }),
    publishNotify: (msg) => {
      if (client && client.connected) client.publish(topics.notify, typeof msg === 'string' ? msg : JSON.stringify(msg), { qos: 0 }, (err) => {
        if (err) console.error('[MQTT] publish err', topics.notify, '-', err.message);
      });
    },
    publishCommand: (msg) => new Promise((resolve, reject) => {
      if (!client || !client.connected) {
        reject(new Error('Web belum terhubung ke broker MQTT.'));
        return;
      }
      const payload = typeof msg === 'string' ? msg : JSON.stringify(msg);
      client.publish(topics.cmd, payload, { qos: 1 }, (err) => {
        if (err) return reject(err);
        resolve();
      });
    }),
  };
}

module.exports = { initMqtt };
