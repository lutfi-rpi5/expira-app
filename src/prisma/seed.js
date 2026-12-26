const bcrypt = require('bcryptjs');
const prisma = require('../config/prisma');

async function main() {
  console.log('Seeding Expira...');

  // Setting singleton
  await prisma.setting.upsert({
    where: { id: 1 },
    update: {},
    create: { id: 1, storeName: 'Warung Sembako Expira' },
  });

  // Admin user
  const hash = await bcrypt.hash('admin123', 12);
  const admin = await prisma.user.upsert({
    where: { username: 'admin' },
    update: {},
    create: { username: 'admin', passwordHash: hash, mustChangePassword: true },
  });
  console.log('Admin:', admin.username, '/ admin123 (wajib diganti di Settings)');

  // Kategori default warung sembako
  const cats = [
    { name: 'Makanan Berat', icon: 'box', color: '#b45309', subs: ['Beras & Mie Instan', 'Minyak & Bumbu', 'Sarden & Kornet'] },
    { name: 'Makanan Ringan', icon: 'cookie', color: '#be5a38', subs: ['Biskuit', 'Wafer', 'Kerupuk'] },
    { name: 'Minuman', icon: 'cup', color: '#0284c7', subs: ['Teh', 'Kopi', 'Susu', 'Soda & Jus'] },
    { name: 'Snack', icon: 'bag', color: '#7c3aed', subs: ['Chiki', 'Coklat', 'Permen'] },
    { name: 'Sembako', icon: 'cart', color: '#047857', subs: ['Gula & Garam', 'Tepung', 'Telur'] },
    { name: 'Obat-obatan', icon: 'pill', color: '#e11d48', subs: ['Obat Ringan', 'Herbal & Vitamin'] },
    { name: 'Bayi & Anak', icon: 'smile', color: '#db2777', subs: ['Susu Bayi', 'Popok', 'Snack Anak'] },
    { name: 'Rumah Tangga', icon: 'home', color: '#475569', subs: ['Sabun & Deterjen', 'Tisu', 'Pasta Gigi'] },
  ];

  const catMap = {};
  for (const c of cats) {
    let parent = await prisma.category.findFirst({ where: { name: c.name, parentId: null } });
    if (!parent) parent = await prisma.category.create({ data: { name: c.name, icon: c.icon, color: c.color } });
    catMap[c.name] = { id: parent.id, subs: {} };
    for (const s of c.subs) {
      let sub = await prisma.category.findFirst({ where: { name: s, parentId: parent.id } });
      if (!sub) sub = await prisma.category.create({ data: { name: s, parentId: parent.id, icon: c.icon, color: c.color } });
      catMap[c.name].subs[s] = sub.id;
    }
  }

  // Aplikasi mulai dengan inventory kosong. Produk diisi lewat Add Product
  // atau scan ESP32; katalog nama/brand berasal dari ProductKnowledge.
  console.log('Inventory awal: 0 produk (katalog pengetahuan diimpor terpisah).');

  // Alarm default fleksibel
  const existing = await prisma.alarm.count();
  if (existing === 0) {
    await prisma.alarm.create({ data: { scope: 'ALL', value: 1, unit: 'BULAN', createdById: admin.id } });
    const minumanId = catMap['Minuman'].id;
    await prisma.alarm.create({ data: { scope: 'CATEGORY', categoryId: minumanId, value: 2, unit: 'MINGGU', createdById: admin.id } });
    const susuSub = catMap['Minuman'].subs['Susu'];
    await prisma.alarm.create({ data: { scope: 'SUBCATEGORY', subCategoryId: susuSub, value: 7, unit: 'HARI', createdById: admin.id } });
  }

  console.log('Seed selesai.');
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
