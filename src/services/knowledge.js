const { normalizeGtin, gtinCandidates } = require('../utils/gtin');

const IMPORT_MODES = new Set(['insert-only', 'update-unverified', 'overwrite-all']);
const MAX_NAME = 200;
const MAX_BRAND = 100;

function cleanText(value) {
  return String(value == null ? '' : value).replace(/\u0000/g, '').replace(/\s+/g, ' ').trim();
}

function parseBool(value) {
  const s = String(value == null ? '' : value).trim().toLowerCase();
  return ['1', 'true', 'yes', 'y', 'ya', 'verified', 'on'].includes(s);
}

/** Minimal RFC-4180-ish CSV parser (quotes, escaped quotes, CRLF). */
function parseCsv(text) {
  const src = String(text == null ? '' : text).replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\r') {
      // handled by the following \n; a bare \r also ends a row
      if (src[i + 1] !== '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      }
    } else {
      field += ch;
    }
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
}

function headerIndex(header, names) {
  for (let i = 0; i < header.length; i += 1) {
    const h = String(header[i] || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (names.includes(h)) return i;
  }
  return -1;
}

/**
 * Parse an import CSV into validated rows.  Header is required for safety;
 * accepted aliases: gtin/code/barcode, name/nama/produk, brand/merek.
 */
function parseKnowledgeCsv(text) {
  const rawRows = parseCsv(text);
  if (!rawRows.length) {
    return { rows: [], invalid: 0, duplicates: 0, total: 0, errors: ['CSV kosong'] };
  }

  const header = rawRows[0].map((h) => cleanText(h));
  const idx = {
    gtin: headerIndex(header, ['gtin', 'barcode', 'code', 'ean', 'ean13']),
    name: headerIndex(header, ['name', 'nama', 'namaproduk', 'produk', 'productname']),
    brand: headerIndex(header, ['brand', 'merek', 'merk']),
    source: headerIndex(header, ['source', 'sumber']),
    confidence: headerIndex(header, ['confidence', 'skor', 'score']),
    verified: headerIndex(header, ['verified', 'terverifikasi']),
    needsReview: headerIndex(header, ['needsreview', 'review', 'perlureview']),
  };

  let dataRows = rawRows.slice(1);
  let start = 1;
  if (idx.gtin < 0 || idx.name < 0) {
    // Tolerate a headerless 3-column file: gtin,brand,name.
    const first = rawRows[0];
    if (first.length >= 3 && normalizeGtin(first[0]) && cleanText(first[2])) {
      idx.gtin = 0;
      idx.brand = 1;
      idx.name = 2;
      dataRows = rawRows;
      start = 0;
    } else {
      return {
        rows: [], invalid: rawRows.length, duplicates: 0, total: rawRows.length,
        errors: ['Header wajib berisi kolom gtin dan name'],
      };
    }
  }

  const byGtin = new Map();
  const errors = [];
  let invalid = 0;
  let duplicates = 0;

  for (let i = 0; i < dataRows.length; i += 1) {
    const r = dataRows[i];
    const rawGtin = r[idx.gtin];
    const gtin = normalizeGtin(rawGtin);
    if (!gtin) {
      invalid += 1;
      if (errors.length < 20) errors.push(`Baris ${start + i + 1}: GTIN tidak valid (${cleanText(rawGtin) || 'kosong'})`);
      continue;
    }
    const name = cleanText(r[idx.name]).slice(0, MAX_NAME);
    if (!name) {
      invalid += 1;
      if (errors.length < 20) errors.push(`Baris ${start + i + 1}: nama kosong`);
      continue;
    }
    const brand = idx.brand >= 0 ? cleanText(r[idx.brand]).slice(0, MAX_BRAND) : '';
    const source = (idx.source >= 0 ? cleanText(r[idx.source]) : 'import').slice(0, 50) || 'import';
    let confidence = idx.confidence >= 0 ? parseInt(r[idx.confidence], 10) : 0;
    if (!Number.isFinite(confidence)) confidence = 0;
    confidence = Math.max(0, Math.min(100, confidence));

    if (byGtin.has(gtin)) duplicates += 1;
    byGtin.set(gtin, {
      gtin,
      name,
      brand: brand || null,
      source,
      confidence,
      verified: idx.verified >= 0 ? parseBool(r[idx.verified]) : false,
      needsReview: idx.needsReview >= 0 ? parseBool(r[idx.needsReview]) : false,
    });
  }

  return {
    rows: [...byGtin.values()],
    invalid,
    duplicates,
    total: dataRows.length,
    errors,
  };
}

function chunked(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

const PLC = '`ProductKnowledge`';

/**
 * Bulk import. Chunked raw SQL keeps 90k-row seed imports fast while keeping
 * verified corrections protected in update-unverified mode.
 */
async function importKnowledge(prisma, text, mode = 'insert-only') {
  const selectedMode = IMPORT_MODES.has(mode) ? mode : 'insert-only';
  const parsed = parseKnowledgeCsv(text);
  if (!parsed.rows.length) {
    return {
      mode: selectedMode,
      total: parsed.total,
      processed: 0,
      inserted: 0,
      updated: 0,
      skipped: 0,
      invalid: parsed.invalid,
      duplicates: parsed.duplicates,
      errors: parsed.errors,
    };
  }

  const cols = '(`gtin`,`name`,`brand`,`source`,`confidence`,`verified`,`needsReview`,`createdAt`,`updatedAt`)';
  const placeholder = '(?,?,?,?,?,?,?,NOW(3),NOW(3))';
  let inserted = 0;
  let updated = 0;
  let skipped = 0;

  for (const chunk of chunked(parsed.rows, 400)) {
    const gtins = chunk.map((r) => r.gtin);
    const marks = gtins.map(() => '?').join(',');
    const existingRows = await prisma.$queryRawUnsafe(
      `SELECT \`gtin\`, \`verified\` FROM ${PLC} WHERE \`gtin\` IN (${marks})`,
      ...gtins,
    );
    const existing = new Map(existingRows.map((r) => [String(r.gtin), !!Number(r.verified)]));
    for (const r of chunk) {
      if (!existing.has(r.gtin)) inserted += 1;
      else if (selectedMode === 'insert-only') skipped += 1;
      else if (selectedMode === 'update-unverified' && existing.get(r.gtin)) skipped += 1;
      else updated += 1;
    }

    const params = [];
    for (const r of chunk) {
      params.push(r.gtin, r.name, r.brand, r.source, r.confidence,
        r.verified ? 1 : 0, r.needsReview ? 1 : 0);
    }

    let sql = `INSERT INTO ${PLC} ${cols} VALUES ${chunk.map(() => placeholder).join(',')}`;
    if (selectedMode === 'insert-only') {
      sql += ' ON DUPLICATE KEY UPDATE `gtin` = VALUES(`gtin`)';
    } else if (selectedMode === 'update-unverified') {
      sql += ` ON DUPLICATE KEY UPDATE
        \`name\` = IF(${PLC}.\`verified\` = 0, VALUES(\`name\`), ${PLC}.\`name\`),
        \`brand\` = IF(${PLC}.\`verified\` = 0, VALUES(\`brand\`), ${PLC}.\`brand\`),
        \`source\` = IF(${PLC}.\`verified\` = 0, VALUES(\`source\`), ${PLC}.\`source\`),
        \`confidence\` = IF(${PLC}.\`verified\` = 0, VALUES(\`confidence\`), ${PLC}.\`confidence\`),
        \`needsReview\` = IF(${PLC}.\`verified\` = 0, VALUES(\`needsReview\`), ${PLC}.\`needsReview\`),
        \`verified\` = IF(${PLC}.\`verified\` = 0, VALUES(\`verified\`), ${PLC}.\`verified\`),
        \`updatedAt\` = IF(${PLC}.\`verified\` = 0, NOW(3), ${PLC}.\`updatedAt\`)`;
    } else {
      sql += ` ON DUPLICATE KEY UPDATE
        \`name\` = VALUES(\`name\`), \`brand\` = VALUES(\`brand\`),
        \`source\` = VALUES(\`source\`), \`confidence\` = VALUES(\`confidence\`),
        \`verified\` = VALUES(\`verified\`), \`needsReview\` = VALUES(\`needsReview\`),
        \`updatedAt\` = NOW(3)`;
    }

    await prisma.$executeRawUnsafe(sql, ...params);
  }

  return {
    mode: selectedMode,
    total: parsed.total,
    processed: parsed.rows.length,
    inserted,
    updated,
    skipped,
    invalid: parsed.invalid,
    duplicates: parsed.duplicates,
    errors: parsed.errors,
  };
}

async function lookupKnowledge(prisma, rawGtin) {
  const primary = normalizeGtin(rawGtin);
  const candidates = gtinCandidates(rawGtin);
  if (!candidates.length) return { found: false, gtin: null, error: 'GTIN tidak valid' };

  const rows = await prisma.productKnowledge.findMany({
    where: { gtin: { in: candidates } },
  });
  const byGtin = new Map(rows.map((row) => [row.gtin, row]));
  const row = candidates.map((code) => byGtin.get(code)).find(Boolean);

  if (!row) {
    // 12-digit EAN-13 bodies without a check digit are completed here so a
    // new product is saved against its canonical GTIN, not the truncated code.
    const fallback = primary || candidates[0];
    return {
      found: false,
      gtin: fallback,
      scannedGtin: primary || null,
      recovered: !!primary && fallback !== primary,
      candidates,
    };
  }

  return {
    found: true,
    gtin: row.gtin,
    scannedGtin: primary || null,
    recovered: !!primary && row.gtin !== primary,
    candidates,
    name: row.name,
    brand: row.brand || '',
    source: row.source,
    confidence: row.confidence,
    verified: row.verified,
    needsReview: row.needsReview,
    updatedAt: row.updatedAt,
  };
}

/** Manual correction always wins and is marked verified. */
async function learnKnowledge(prisma, { gtin, name, brand }) {
  const normalized = normalizeGtin(gtin);
  const cleanName = cleanText(name).slice(0, MAX_NAME);
  if (!normalized || !cleanName) return null;
  const cleanBrand = cleanText(brand).slice(0, MAX_BRAND) || null;
  return prisma.productKnowledge.upsert({
    where: { gtin: normalized },
    update: {
      name: cleanName,
      brand: cleanBrand,
      source: 'manual',
      confidence: 100,
      verified: true,
      needsReview: false,
    },
    create: {
      gtin: normalized,
      name: cleanName,
      brand: cleanBrand,
      source: 'manual',
      confidence: 100,
      verified: true,
      needsReview: false,
    },
  });
}

async function knowledgeStats(prisma) {
  const [total, verified, needsReview] = await Promise.all([
    prisma.productKnowledge.count(),
    prisma.productKnowledge.count({ where: { verified: true } }),
    prisma.productKnowledge.count({ where: { needsReview: true } }),
  ]);
  return { total, verified, needsReview };
}

function csvCell(value) {
  const s = String(value == null ? '' : value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Stream the seed (gtin,brand,name) or the full audit CSV. */
async function streamKnowledgeCsv(prisma, res, full = false) {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="expira-product-knowledge-${stamp}${full ? '-full' : ''}.csv"`);
  res.write('\uFEFF');
  res.write(full
    ? 'gtin,brand,name,source,confidence,verified,needsReview,updatedAt\n'
    : 'gtin,brand,name\n');

  let lastId = 0;
  for (;;) {
    if (res.writableEnded) return;
    const rows = await prisma.productKnowledge.findMany({
      where: { id: { gt: lastId } },
      orderBy: { id: 'asc' },
      take: 5000,
      select: full
        ? {
          id: true, gtin: true, brand: true, name: true, source: true,
          confidence: true, verified: true, needsReview: true, updatedAt: true,
        }
        : { id: true, gtin: true, brand: true, name: true },
    });
    if (!rows.length) break;
    for (const r of rows) {
      if (full) {
        res.write(`${csvCell(r.gtin)},${csvCell(r.brand)},${csvCell(r.name)},${csvCell(r.source)},${r.confidence},${r.verified ? 1 : 0},${r.needsReview ? 1 : 0},${r.updatedAt.toISOString()}\n`);
      } else {
        res.write(`${csvCell(r.gtin)},${csvCell(r.brand)},${csvCell(r.name)}\n`);
      }
    }
    lastId = rows[rows.length - 1].id;
  }
  res.end();
}

module.exports = {
  IMPORT_MODES,
  parseKnowledgeCsv,
  importKnowledge,
  lookupKnowledge,
  learnKnowledge,
  knowledgeStats,
  streamKnowledgeCsv,
};
