const { thresholdDays, daysToExpiry, productMatchesAlarm, isTriggered } = require('../utils/expiry');
const { getMqttIdentity } = require('../config/mqttTopics');

async function evaluateAlarms(prisma, io = null, mqttClient = null) {
  const alarms = await prisma.alarm.findMany({ where: { isActive: true }, include: { category: true, subCategory: true, product: true } });
  if (alarms.length === 0) return [];
  const products = await prisma.product.findMany({ include: { category: true, subCategory: true } });
  const triggered = [];
  const topicNotify = getMqttIdentity().topics.notify;

  for (const p of products) {
    for (const a of alarms) {
      if (!productMatchesAlarm(p, a) || !isTriggered(p, a)) continue;
      const sisa = daysToExpiry(p.expiryDate);
      const label = a.scope === 'ALL' ? 'Semua Produk'
        : a.scope === 'CATEGORY' ? `Kategori ${a.category?.name || ''}`
        : a.scope === 'SUBCATEGORY' ? `Sub ${a.subCategory?.name || ''}`
        : `Produk ${a.product?.name || ''}`;
      triggered.push({ product: p, alarm: a, sisaHari: sisa });

      // cegah spam: jika sudah ada notif unread produk+alarm yg sama hari ini, skip insert
      const today = new Date(); today.setHours(0, 0, 0, 0);
      const exists = await prisma.notification.findFirst({
        where: { productId: p.id, alarmId: a.id, isRead: false, createdAt: { gte: today } },
      });
      if (!exists) {
        const notif = await prisma.notification.create({
          data: {
            productId: p.id, alarmId: a.id, channel: 'WEB',
            title: `⚠️ ${p.name} kadaluarsa ${sisa <= 0 ? 'hari ini/sudah lewat' : sisa + ' hari lagi'}`,
            message: `${p.name} (${p.brand || '-'}) batch ${p.batch} exp ${p.expiryDate.toISOString().slice(0,10)} | Alarm: ${label} ${a.value} ${a.unit} | Qty ${p.quantity}`,
          },
        });
        if (io) io.emit('notify:new', { id: notif.id, title: notif.title, message: notif.message, productId: p.id });
        if (mqttClient && mqttClient.connected) {
          mqttClient.publish(topicNotify, JSON.stringify({ product: p.name, gtin: p.gtin, batch: p.batch, sisaHari: sisa, alarm: label }), { qos: 0, retain: false });
        }
      }
    }
  }
  return triggered;
}

module.exports = { evaluateAlarms };
