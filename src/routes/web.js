const express = require('express');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const prisma = require('../config/prisma');
const { requireLogin } = require('../middleware/auth');
const { daysToExpiry, thresholdDays } = require('../utils/expiry');
const { evaluateAlarms } = require('../services/alarmCheck');
const { normalizeGtin } = require('../utils/gtin');
const {
  lookupKnowledge, learnKnowledge, knowledgeStats,
} = require('../services/knowledge');
const {
  getTelegramView, parseChatIds, rawChatIdTokens, encryptBotToken,
  sendTestTelegram, buildTestMessage, MAX_CHAT_IDS,
} = require('../services/telegram');
const {
  isValidTheme, saveBrandLogo, removeBrandLogoFile, MAX_LOGO_BYTES,
} = require('../services/branding');

const router = express.Router();
const brandingUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_LOGO_BYTES, files: 1 },
});

// Data perangkat yang dipakai halaman Setting. Nilai awal diambil dari cache
// MQTT; setelah halaman terbuka, perubahan realtime datang lewat Socket.io.
function getDeviceView() {
  const status = global.__mqttStatus ? global.__mqttStatus() : null;
  return {
    online: !!(status && status.connected && status.online),
    connected: !!(status && status.connected),
    state: status ? status.state : null,
    lastError: status ? status.lastError : null,
  };
}

// ---------- Auth pages ----------
router.get('/login', (req, res) => {
  if (req.session.user) return res.redirect('/dashboard');
  res.render('pages/login', { error: null });
});

router.post('/login', async (req, res) => {
  const { username, password } = req.body;
  const user = await prisma.user.findUnique({ where: { username: String(username || '').trim() } });
  if (!user || !(await bcrypt.compare(String(password || ''), user.passwordHash))) {
    return res.render('pages/login', { error: 'Username atau password salah.' });
  }
  req.session.user = { id: user.id, username: user.username, mustChangePassword: user.mustChangePassword };
  if (user.mustChangePassword) return res.redirect('/settings?force=1');
  res.redirect('/dashboard');
});

router.get('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

router.get('/', (req, res) => {
  if (!req.session.user) return res.redirect('/login');
  res.redirect('/dashboard');
});

// ---------- Dashboard ----------
router.get('/dashboard', requireLogin, async (req, res) => {
  const totalProduk = await prisma.product.count();
  const totalKategori = await prisma.category.count({ where: { parentId: null } });

  const now = new Date(); now.setHours(0, 0, 0, 0);
  const limit = new Date(now); limit.setDate(limit.getDate() + 30);

  const akanKadaluarsa = await prisma.product.findMany({
    where: { expiryDate: { lte: limit } },
    include: { category: true, subCategory: true },
    orderBy: { expiryDate: 'asc' },
    take: 100,
  });
  const kritis = akanKadaluarsa.map((p) => ({ ...p, sisaHari: daysToExpiry(p.expiryDate) }));
  const katSet = new Set(akanKadaluarsa.map((p) => p.categoryId));

  const unread = await prisma.notification.count({ where: { isRead: false } });
  const notifs = await prisma.notification.findMany({ orderBy: { createdAt: 'desc' }, take: 5, include: { product: true } });
  const scans = await prisma.iotScan.findMany({ orderBy: { createdAt: 'desc' }, take: 5 });

  // donat per kategori kritis
  const perKat = {};
  akanKadaluarsa.forEach((p) => { perKat[p.category?.name || '-'] = (perKat[p.category?.name || '-'] || 0) + 1; });

  res.render('pages/dashboard', {
    user: req.session.user,
    stats: { totalProduk, totalKategori, akanKadaluarsa: akanKadaluarsa.length, katKritis: katSet.size },
    kritis, unread, notifs, scans, perKat,
    forceMsg: req.query.force ? null : null,
  });
});

// ---------- Inventory ----------
router.get('/inventory', requireLogin, async (req, res) => {
  const categories = await prisma.category.findMany({ where: { parentId: null }, include: { children: true }, orderBy: { name: 'asc' } });
  res.render('pages/inventory', { user: req.session.user, categories });
});

// ---------- Add Product ----------
router.get('/add-product', requireLogin, async (req, res) => {
  const categories = await prisma.category.findMany({ where: { parentId: null }, include: { children: true }, orderBy: { name: 'asc' } });
  const setting = await prisma.setting.findUnique({ where: { id: 1 } });
  const knowledgeAutofill = setting ? setting.knowledgeAutofill !== false : true;
  let scanned = null;
  let knowledge = null;
  if (req.query.gtin) {
    // Resolve first so old firmware artifacts (UPC-A + extra check digit) are
    // rewritten to the canonical GTIN even when autofill is disabled.
    const found = await lookupKnowledge(prisma, req.query.gtin);
    const gtin = found.gtin || normalizeGtin(req.query.gtin) || String(req.query.gtin).trim();
    scanned = { gtin, batch: req.query.batch || '' };
    if (knowledgeAutofill && found.found) knowledge = found;
  }
  res.render('pages/add-product', {
    user: req.session.user,
    categories,
    scanned,
    knowledge,
    knowledgeAutofill,
    success: req.query.ok || null,
    error: null,
  });
});

router.post('/add-product', requireLogin, async (req, res) => {
  const categories = await prisma.category.findMany({ where: { parentId: null }, include: { children: true } });
  try {
    const { gtin, name, brand, categoryId, subCategoryId, batch, expiryDate, quantity, unit } = req.body;
    // Canonicalize through the knowledge resolver: a 12-digit UPC-A becomes
    // 0+code, while the old scanner artifact <upc-a><extra check> is mapped
    // back to the same canonical code when it is known.
    const resolved = await lookupKnowledge(prisma, gtin);
    const normalizedGtin = resolved.gtin;
    if (!normalizedGtin) throw new Error('GTIN tidak valid. Periksa kembali angka barcode.');
    if (!name || !categoryId || !batch || !expiryDate) throw new Error('GTIN, Nama, Kategori, Batch, Expiry wajib diisi.');

    // Product.name is 150 chars, ProductKnowledge.name is 200.  Keep the
    // longer form for learning, but never let a longer autofilled name make
    // the inventory insert fail.
    const productName = String(name).trim().slice(0, 150);
    const productBrand = brand ? String(brand).trim().slice(0, 100) : null;
    const productBatch = String(batch).trim().slice(0, 50);

    await prisma.product.upsert({
      where: { gtin_batch: { gtin: normalizedGtin, batch: productBatch } },
      update: {
        name: productName, brand: productBrand,
        categoryId: parseInt(categoryId), subCategoryId: subCategoryId ? parseInt(subCategoryId) : null,
        expiryDate: new Date(expiryDate), quantity: parseInt(quantity) || 0, unit: unit || 'pcs',
      },
      create: {
        gtin: normalizedGtin, name: productName, brand: productBrand,
        categoryId: parseInt(categoryId), subCategoryId: subCategoryId ? parseInt(subCategoryId) : null,
        batch: productBatch, expiryDate: new Date(expiryDate), quantity: parseInt(quantity) || 0, unit: unit || 'pcs',
      },
    });

    // Koreksi dari form Add Product menjadi sumber kebenaran berikutnya.
    const setting = await prisma.setting.findUnique({ where: { id: 1 } });
    if (!setting || setting.knowledgeLearn !== false) {
      await learnKnowledge(prisma, { gtin: normalizedGtin, name, brand });
    }

    // evaluasi alarm langsung + emit
    if (global.__io && global.__mqtt) {
      const { evaluateAlarms } = require('../services/alarmCheck');
      evaluateAlarms(prisma, global.__io, global.__mqtt.client).catch(() => {});
    }
    res.redirect('/add-product?ok=1');
  } catch (e) {
    res.render('pages/add-product', {
      user: req.session.user, categories, scanned: null, knowledge: null,
      knowledgeAutofill: true, success: null, error: e.message,
    });
  }
});

// ---------- Category ----------
router.get('/category', requireLogin, async (req, res) => {
  const categories = await prisma.category.findMany({ where: { parentId: null }, include: { children: { include: { _count: { select: { products: true, subProducts: true } } } }, _count: { select: { products: true } } }, orderBy: { name: 'asc' } });
  res.render('pages/category', { user: req.session.user, categories, error: null, success: req.query.ok || null });
});

router.post('/category', requireLogin, async (req, res) => {
  const { name, icon, color, parentId } = req.body;
  try {
    if (!name) throw new Error('Nama kategori wajib diisi.');
    const safeIcons = ['box', 'cookie', 'cup', 'bag', 'cart', 'pill', 'smile', 'home', 'tag'];
    await prisma.category.create({ data: { name: String(name).trim(), icon: safeIcons.includes(icon) ? icon : 'tag', color: color || '#047857', parentId: parentId ? parseInt(parentId) : null } });
    res.redirect('/category?ok=1');
  } catch (e) {
    const categories = await prisma.category.findMany({ where: { parentId: null }, include: { children: { include: { _count: { select: { products: true, subProducts: true } } } }, _count: { select: { products: true } } }, orderBy: { name: 'asc' } });
    res.render('pages/category', { user: req.session.user, categories, error: e.message, success: null });
  }
});

router.post('/category/:id/delete', requireLogin, async (req, res) => {
  try { await prisma.category.delete({ where: { id: parseInt(req.params.id) } }); } catch (e) { /* biarkan */ }
  res.redirect('/category');
});

// ---------- Alarms ----------
router.get('/alarms', requireLogin, async (req, res) => {
  const categories = await prisma.category.findMany({ where: { parentId: null }, include: { children: true }, orderBy: { name: 'asc' } });
  const products = await prisma.product.findMany({ orderBy: { name: 'asc' }, take: 200 });
  const alarms = await prisma.alarm.findMany({ orderBy: { createdAt: 'desc' }, include: { category: true, subCategory: true, product: true } });
  res.render('pages/alarms', { user: req.session.user, categories, products, alarms, success: req.query.ok || null });
});

router.post('/alarms', requireLogin, async (req, res) => {
  // target: "ALL" | "CATEGORY:<id>" | "SUB:<id>" | "PRODUCT:<id>"
  const { target, value, unit, editId } = req.body;
  const t = String(target || 'ALL');
  const scope = t.startsWith('CATEGORY:') ? 'CATEGORY' : t.startsWith('SUB:') ? 'SUBCATEGORY' : t.startsWith('PRODUCT:') ? 'PRODUCT' : 'ALL';
  const refId = t.includes(':') ? parseInt(t.split(':')[1]) : null;
  const validUnit = ['HARI', 'MINGGU', 'BULAN'].includes(unit) ? unit : 'BULAN';
  const data = {
    scope, value: Math.max(1, Math.min(3650, parseInt(value) || 1)), unit: validUnit,
    categoryId: scope === 'CATEGORY' && refId ? refId : null,
    subCategoryId: scope === 'SUBCATEGORY' && refId ? refId : null,
    productId: scope === 'PRODUCT' && refId ? refId : null,
    isActive: true, createdById: req.session.user.id,
  };
  if (editId) await prisma.alarm.update({ where: { id: parseInt(editId) }, data });
  else await prisma.alarm.create({ data });
  if (global.__io) evaluateAlarms(prisma, global.__io, global.__mqtt?.client).catch(() => {});
  res.redirect('/alarms?ok=1');
});

router.post('/alarms/:id/delete', requireLogin, async (req, res) => {
  await prisma.alarm.delete({ where: { id: parseInt(req.params.id) } }).catch(() => {});
  res.redirect('/alarms');
});

router.post('/alarms/:id/toggle', requireLogin, async (req, res) => {
  const a = await prisma.alarm.findUnique({ where: { id: parseInt(req.params.id) } });
  if (a) await prisma.alarm.update({ where: { id: a.id }, data: { isActive: !a.isActive } });
  res.redirect('/alarms');
});

// ---------- Notifications ----------
router.get('/notifications', requireLogin, async (req, res) => {
  const notifs = await prisma.notification.findMany({ orderBy: { createdAt: 'desc' }, take: 100, include: { product: true, alarm: true } });
  res.render('pages/notifications', { user: req.session.user, notifs });
});

router.post('/notifications/read-all', requireLogin, async (req, res) => {
  await prisma.notification.updateMany({ where: { isRead: false }, data: { isRead: true } });
  res.redirect('/notifications');
});

router.post('/notifications/:id/read', requireLogin, async (req, res) => {
  await prisma.notification.update({ where: { id: parseInt(req.params.id) }, data: { isRead: true } }).catch(() => {});
  res.redirect('/notifications');
});

// ---------- Settings (wajib ganti kredensial) ----------
router.get('/settings', requireLogin, async (req, res) => {
  const [setting, me, knowledge, telegram] = await Promise.all([
    prisma.setting.findUnique({ where: { id: 1 } }),
    prisma.user.findUnique({ where: { id: req.session.user.id } }),
    knowledgeStats(prisma),
    getTelegramView(prisma),
  ]);
  res.render('pages/settings', {
    user: req.session.user, setting, mustChange: me.mustChangePassword,
    force: req.query.force === '1', success: req.query.ok || null, error: null,
    telegramResult: req.query.telegram || null,
    brandingResult: req.query.branding || null,
    device: getDeviceView(), knowledge, telegram,
  });
});

router.post('/settings/account', requireLogin, async (req, res) => {
  const { username, password } = req.body;
  try {
    if (!username || String(username).length < 3) throw new Error('Username minimal 3 karakter.');
    const data = { username: String(username).trim(), mustChangePassword: false };
    if (password && String(password).length > 0) {
      if (String(password).length < 6) throw new Error('Password minimal 6 karakter.');
      data.passwordHash = await bcrypt.hash(String(password), 12);
    }
    const dupe = await prisma.user.findUnique({ where: { username: data.username } });
    if (dupe && dupe.id !== req.session.user.id) throw new Error('Username sudah dipakai.');
    await prisma.user.update({ where: { id: req.session.user.id }, data });
    req.session.user.username = data.username;
    req.session.user.mustChangePassword = false;
    res.redirect('/settings?ok=akun');
  } catch (e) {
    const setting = await prisma.setting.findUnique({ where: { id: 1 } });
    const telegram = await getTelegramView(prisma);
    res.render('pages/settings', { user: req.session.user, setting, mustChange: true, force: false, success: null, error: e.message, telegramResult: null, brandingResult: null, device: getDeviceView(), telegram });
  }
});

router.post('/settings/store', requireLogin, async (req, res) => {
  const { storeName, waToken, waNumber } = req.body;
  await prisma.setting.update({ where: { id: 1 }, data: { storeName, waToken: waToken || null, waNumber: waNumber || null } }).catch(() => {});
  res.redirect('/settings?ok=toko');
});

// ---------- Telegram (multi chat ID + tes kirim) ----------
router.post('/settings/telegram', requireLogin, async (req, res) => {
  try {
    const existing = await prisma.setting.findUnique({ where: { id: 1 } });
    const rawTokens = rawChatIdTokens(req.body.chatIds);
    const chatIds = parseChatIds(req.body.chatIds);
    const hasInvalid = rawTokens.some((token) => parseChatIds(token).length === 0);
    if (hasInvalid || chatIds.length > MAX_CHAT_IDS) {
      return res.redirect(302, '/settings?telegram=invalid');
    }

    const token = String(req.body.token || '').trim();
    if (token.length > 200) return res.redirect(302, '/settings?telegram=invalid');
    const enabled = req.body.enabled === 'on' || req.body.enabled === '1' || req.body.enabled === 'true';
    const clearToken = req.body.clearToken === 'on' || req.body.clearToken === '1' || req.body.clearToken === 'true';

    let botToken = existing ? existing.telegramBotToken : null;
    if (token) {
      try {
        botToken = encryptBotToken(token);
      } catch {
        return res.redirect(302, '/settings?telegram=invalid');
      }
    } else if (clearToken) {
      botToken = null;
    } else if (botToken && !String(botToken).startsWith('v1.')) {
      // Migrasi token plaintext lama ke bentuk terenkripsi saat disimpan ulang.
      try { botToken = encryptBotToken(botToken); } catch { /* biarkan apa adanya */ }
    }

    const data = {
      telegramEnabled: enabled,
      telegramBotToken: botToken,
      telegramChatIds: chatIds,
      telegramChatId: null,
      telegramLastError: null,
    };
    await prisma.setting.upsert({
      where: { id: 1 },
      update: data,
      create: { id: 1, storeName: 'Warung Sembako Expira', ...data },
    });
    res.redirect(302, '/settings?ok=telegram');
  } catch (e) {
    console.error('[telegram] simpan pengaturan gagal:', e.message);
    res.redirect(302, '/settings?telegram=fail');
  }
});

router.post('/settings/telegram/test', requireLogin, async (req, res) => {
  try {
    const setting = await prisma.setting.findUnique({ where: { id: 1 } });
    if (!setting) return res.redirect(302, '/settings?telegram=fail');
    const result = await sendTestTelegram(prisma, buildTestMessage({ storeName: setting.storeName }));
    return res.redirect(302, `/settings?telegram=${result.failed > 0 ? 'partial' : 'ok'}`);
  } catch (e) {
    console.error('[telegram] tes gagal:', e.message);
    return res.redirect(302, '/settings?telegram=fail');
  }
});

// ---------- Branding: logo, nama tampilan, aksen tema ----------
router.post('/settings/branding', requireLogin, (req, res, next) => {
  brandingUpload.single('logo')(req, res, (err) => {
    if (err) {
      console.error('[branding] upload logo gagal:', err.message);
      return res.redirect(302, '/settings?branding=invalid');
    }
    next();
  });
}, async (req, res) => {
  try {
    const existing = await prisma.setting.findUnique({ where: { id: 1 } });
    const displayName = String(req.body.displayName || '').trim().slice(0, 60);
    const themeAccent = String(req.body.themeAccent || '').trim().toLowerCase();
    if (!isValidTheme(themeAccent)) {
      return res.redirect(302, '/settings?branding=invalid');
    }
    const removeLogo = req.body.removeLogo === '1' || req.body.removeLogo === 'on' || req.body.removeLogo === 'true';

    let logoPath = existing ? existing.logoPath : null;
    let logoUpdatedAt = existing ? existing.logoUpdatedAt : null;

    if (req.file && req.file.buffer && req.file.buffer.length > 0) {
      const saved = await saveBrandLogo(req.file.buffer);
      if (existing && existing.logoPath) removeBrandLogoFile(existing.logoPath);
      logoPath = saved;
      logoUpdatedAt = new Date();
    } else if (removeLogo) {
      if (existing && existing.logoPath) removeBrandLogoFile(existing.logoPath);
      logoPath = null;
      logoUpdatedAt = null;
    }

    const data = {
      displayName: displayName || null,
      themeAccent,
      logoPath,
      logoUpdatedAt,
    };
    await prisma.setting.upsert({
      where: { id: 1 },
      update: data,
      create: { id: 1, storeName: 'Warung Sembako Expira', ...data },
    });
    return res.redirect(302, '/settings?ok=branding');
  } catch (e) {
    console.error('[branding] simpan gagal:', e.message);
    return res.redirect(302, '/settings?branding=invalid');
  }
});

router.post('/settings/knowledge', requireLogin, async (req, res) => {
  const knowledgeAutofill = req.body.knowledgeAutofill === '1' || req.body.knowledgeAutofill === 'on';
  const knowledgeLearn = req.body.knowledgeLearn === '1' || req.body.knowledgeLearn === 'on';
  await prisma.setting.upsert({
    where: { id: 1 },
    update: { knowledgeAutofill, knowledgeLearn },
    create: {
      id: 1, storeName: 'Warung Sembako Expira', knowledgeAutofill, knowledgeLearn,
    },
  }).catch(() => {});
  res.redirect('/settings?ok=knowledge');
});

module.exports = router;
