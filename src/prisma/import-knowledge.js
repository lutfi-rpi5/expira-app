#!/usr/bin/env node
/**
 * Import a product-knowledge CSV from the command line.
 *
 *   node src/prisma/import-knowledge.js "../docs/Database Produk/seed/product-knowledge.full.csv" insert-only
 *
 * Modes: insert-only | update-unverified | overwrite-all
 */
const fs = require('fs');
const path = require('path');
const prisma = require('../config/prisma');
const { importKnowledge } = require('../services/knowledge');

async function main() {
  const file = process.argv[2];
  const mode = process.argv[3] || 'insert-only';
  if (!file) {
    console.error('Usage: node src/prisma/import-knowledge.js <file.csv> [mode]');
    process.exit(2);
  }
  const abs = path.resolve(process.cwd(), file);
  if (!fs.existsSync(abs)) {
    console.error('File tidak ditemukan:', abs);
    process.exit(2);
  }
  const text = fs.readFileSync(abs, 'utf8');
  console.log(`Import ${abs} (${text.length} bytes, mode=${mode})...`);
  const out = await importKnowledge(prisma, text, mode);
  console.log(JSON.stringify(out, null, 2));
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
