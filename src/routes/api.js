const express = require('express');
const prisma = require('../config/prisma');
const { daysToExpiry } = require('../utils/expiry');
const { evaluateAlarms } = require('../services/alarmCheck');
const { requireLogin } = require('../middleware/auth');
const {
  importKnowledge, lookupKnowledge, knowledgeStats, streamKnowledgeCsv,
} = require('../services/knowledge');

const router = express.Router();

function guard(req, res, next) {
  if (req.session?.user) return next();
  return res.status(401).json({ error: 'Unauthorized' });
}

// ---------- Product knowledge (GTIN -> name/brand) ----------
router.get('/knowledge/stats', guard, async (req, res) => {
  res.json(await knowledgeStats(prisma));
});

router.get('/knowledge/export.csv', guard, async (req, res, next) => {
  try {
    await streamKnowledgeCsv(prisma, res, req.query.full === '1');
  } catch (e) {
    if (!res.headersSent) next(e);
    else res.end();
  }
});

router.post('/knowledge/import', guard, async (req, res) => {
  try {
    const text = typeof req.body === 'string' ? req.body : req.body?.csv;
    if (!text || !String(text).trim()) {
      return res.status(400).json({ error: 'File CSV kosong.' });
    }
    const mode = String(req.query.mode || req.body?.mode || 'insert-only');
    const result = await importKnowledge(prisma, String(text), mode);
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.get('/knowledge/:gtin', guard, async (req, res) => {
  const result = await lookupKnowledge(prisma, req.params.gtin);
  if (!result.gtin) return res.status(400).json({ found: false, error: result.error });
  res.json(result);
});

// live searching inventory
router.get('/products', guard, async (req, res) => {
  const q = (req.query.q || '').trim();
  const category = req.query.category || '';
  const where = {};
  if (q) where.OR = [
    { name: { contains: q } }, { gtin: { contains: q } },
    { batch: { contains: q } }, { brand: { contains: q } },
  ];
  if (category) where.categoryId = parseInt(category);
  const rows = await prisma.product.findMany({ where, include: { category: true, subCategory: true }, orderBy: { expiryDate: 'asc' }, take: 200 });
  res.json(rows.map((p) => ({ ...p, sisaHari: daysToExpiry(p.expiryDate) })));
});

router.get('/categories', guard, async (req, res) => {
  const rows = await prisma.category.findMany({ include: { children: true }, orderBy: { name: 'asc' } });
  res.json(rows);
});

router.delete('/products/:id', guard, async (req, res) => {
  await prisma.product.delete({ where: { id: parseInt(req.params.id) } }).catch(() => {});
  res.json({ ok: true });
});

router.get('/device/status', guard, async (req, res) => {
  res.json(global.__mqttStatus ? global.__mqttStatus() : { online: false });
});

// Kirim konfigurasi ke ESP32 lewat topic cmd. Alat menyimpan ke NVS lalu
// mengirim state terbaru sebagai konfirmasi.
router.post('/device/config', guard, async (req, res) => {
  const mode = String(req.body.mode || '').trim().toLowerCase();
  const ean13Only = req.body.ean13Only === true || req.body.ean13Only === 'true' || req.body.ean13Only === 'on';
  const readMs = Number.parseInt(req.body.readMs, 10);
  const gapMs = Number.parseInt(req.body.gapMs, 10);

  const validModes = ['continuous', 'hold', 'latch'];
  if (!validModes.includes(mode)) {
    return res.status(400).json({ error: 'Mode scan harus continuous, hold, atau latch.' });
  }
  if (!Number.isFinite(readMs) || readMs < 300 || readMs > 5000) {
    return res.status(400).json({ error: 'Batas tunggu scan harus 300–5000 ms.' });
  }
  if (!Number.isFinite(gapMs) || gapMs < 50 || gapMs > 2000) {
    return res.status(400).json({ error: 'Jeda antar trigger harus 50–2000 ms.' });
  }

  const status = global.__mqttStatus ? global.__mqttStatus() : null;
  if (!status || !status.connected) {
    return res.status(503).json({ error: 'Web belum terhubung ke broker MQTT.' });
  }
  if (!status.online) {
    return res.status(409).json({ error: 'ESP32 sedang offline. Nyalakan alat lalu coba lagi.' });
  }
  if (!global.__mqtt || typeof global.__mqtt.publishCommand !== 'function') {
    return res.status(503).json({ error: 'Service MQTT belum siap.' });
  }

  const command = { type: 'set_config', mode, ean13Only, readMs, gapMs, source: 'web', ts: Date.now() };
  if (status.state && status.state.device) command.device = status.state.device;

  try {
    await global.__mqtt.publishCommand(command);
    res.json({ ok: true, command });
  } catch (e) {
    res.status(502).json({ error: 'Gagal mengirim perintah: ' + e.message });
  }
});

router.get('/notifications/unread', guard, async (req, res) => {
  const count = await prisma.notification.count({ where: { isRead: false } });
  const rows = await prisma.notification.findMany({ orderBy: { createdAt: 'desc' }, take: 5 });
  res.json({ count, rows });
});

// trigger evaluasi manual + cron
router.post('/cron/check', guard, async (req, res) => {
  const out = await evaluateAlarms(prisma, global.__io, global.__mqtt?.client);
  res.json({ ok: true, triggered: out.length });
});

router.get('/dashboard/per-kat', guard, async (req, res) => {
  const now = new Date(); now.setHours(0, 0, 0, 0);
  const limit = new Date(now); limit.setDate(limit.getDate() + 30);
  const rows = await prisma.product.findMany({ where: { expiryDate: { lte: limit } }, include: { category: true } });
  const agg = {};
  rows.forEach((p) => { agg[p.category?.name || '-'] = (agg[p.category?.name || '-'] || 0) + 1; });
  res.json(agg);
});

module.exports = router;
