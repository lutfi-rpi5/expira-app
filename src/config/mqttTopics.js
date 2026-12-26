// Satu sumber kebenaran untuk identitas & topik MQTT.
// Prefix topik OTOMATIS mengikuti MQTT_USERNAME, jadi ganti akun cukup di satu tempat.
// Bisa dioverride dengan MQTT_TOPIC_BASE bila broker memakai prefix lain.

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
  return {
    username,
    base,
    topics: {
      scan: `${base}/${SUFFIX.scan}`,
      status: `${base}/${SUFFIX.status}`,
      notify: `${base}/${SUFFIX.notify}`,
      cmd: `${base}/${SUFFIX.cmd}`,
      state: `${base}/${SUFFIX.state}`,
    },
  };
}

// Variabel topik lama tidak dipakai lagi; beri tahu sekali agar tidak bingung.
function legacyTopicVars() {
  return ['MQTT_TOPIC_SCAN', 'MQTT_TOPIC_STATUS', 'MQTT_TOPIC_NOTIFY']
    .filter((key) => String(process.env[key] || '').trim());
}

module.exports = { getMqttIdentity, legacyTopicVars, SUFFIX };
