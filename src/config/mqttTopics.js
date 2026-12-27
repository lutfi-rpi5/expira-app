// Satu sumber kebenaran untuk identitas & topik MQTT.
// Prefix topik OTOMATIS mengikuti MQTT_USERNAME, jadi ganti akun cukup di satu tempat.
// Bisa dioverride dengan MQTT_TOPIC_BASE bila broker memakai prefix lain.
//
// MQTT_TOPIC_BASE_PUB memisahkan prefix untuk publish (notify/cmd) dari prefix
// subscribe (scan/status/state). Berguna untuk development: web dev tetap
// membaca data perangkat production, tetapi notifikasi/perintah dari dev tidak
// dikirim ke perangkat asli. Jika kosong, publish memakai prefix yang sama.

const SUFFIX = {
  scan: 'expira/scan/up',
  status: 'expira/scan/status',
  notify: 'expira/device/notify',
  cmd: 'expira/device/cmd',
  state: 'expira/device/state',
};

function cleanPrefix(value) {
  return String(value || '')
    .trim()
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\s+/g, '-');
}

function getMqttIdentity() {
  const username = String(process.env.MQTT_USERNAME || '').trim();
  const base = cleanPrefix(process.env.MQTT_TOPIC_BASE || username || 'expira');
  const pubBase = cleanPrefix(process.env.MQTT_TOPIC_BASE_PUB || base);
  return {
    username,
    base,
    pubBase,
    topics: {
      scan: `${base}/${SUFFIX.scan}`,
      status: `${base}/${SUFFIX.status}`,
      state: `${base}/${SUFFIX.state}`,
      notify: `${pubBase}/${SUFFIX.notify}`,
      cmd: `${pubBase}/${SUFFIX.cmd}`,
    },
  };
}

// Variabel topik lama tidak dipakai lagi; beri tahu sekali agar tidak bingung.
function legacyTopicVars() {
  return ['MQTT_TOPIC_SCAN', 'MQTT_TOPIC_STATUS', 'MQTT_TOPIC_NOTIFY']
    .filter((key) => String(process.env[key] || '').trim());
}

module.exports = { getMqttIdentity, legacyTopicVars, SUFFIX };
