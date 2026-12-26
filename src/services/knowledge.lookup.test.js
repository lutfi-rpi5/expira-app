const test = require('node:test');
const assert = require('node:assert/strict');
const { lookupKnowledge } = require('./knowledge');

function fakePrisma(rows) {
  return {
    productKnowledge: {
      findMany: async ({ where }) => rows.filter((row) => where.gtin.in.includes(row.gtin)),
    },
  };
}

function knowledgeRow(gtin, name) {
  return {
    gtin,
    name,
    brand: 'Promina',
    source: 'off',
    confidence: 70,
    verified: false,
    needsReview: false,
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  };
}

test('lookupKnowledge prefers an exact GTIN match', async () => {
  const prisma = fakePrisma([
    knowledgeRow('0896865427386', 'Produk lain'),
    knowledgeRow('0089686542738', 'Promina ayam kampung tomat wortel'),
  ]);
  const result = await lookupKnowledge(prisma, '0896865427386');
  assert.equal(result.found, true);
  assert.equal(result.gtin, '0896865427386');
  assert.equal(result.recovered, false);
});

test('lookupKnowledge falls back to the UPC-A canonical GTIN', async () => {
  const prisma = fakePrisma([
    knowledgeRow('0089686542738', 'Promina ayam kampung tomat wortel'),
  ]);
  const result = await lookupKnowledge(prisma, '0896865427386');
  assert.equal(result.found, true);
  assert.equal(result.gtin, '0089686542738');
  assert.equal(result.scannedGtin, '0896865427386');
  assert.equal(result.recovered, true);
  assert.equal(result.name, 'Promina ayam kampung tomat wortel');
});

test('lookupKnowledge resolves a 12-digit UPC-A scan to 0 + code', async () => {
  const prisma = fakePrisma([
    knowledgeRow('0089686542738', 'Promina ayam kampung tomat wortel'),
  ]);
  const result = await lookupKnowledge(prisma, '089686542738');
  assert.equal(result.found, true);
  assert.equal(result.gtin, '0089686542738');
  assert.equal(result.scannedGtin, '0089686542738');
});

test('lookupKnowledge completes a missing EAN-13 check digit when unknown', async () => {
  const result = await lookupKnowledge(fakePrisma([]), '123456789013');
  assert.equal(result.found, false);
  assert.equal(result.gtin, '1234567890135');
  assert.deepEqual(result.candidates, ['1234567890135']);
});

test('lookupKnowledge still promotes an unknown 12-digit UPC-A to 0 + code', async () => {
  const result = await lookupKnowledge(fakePrisma([]), '089686542738');
  assert.equal(result.found, false);
  assert.equal(result.gtin, '0089686542738');
});

test('lookupKnowledge keeps an unknown 13-digit code unchanged', async () => {
  const result = await lookupKnowledge(fakePrisma([]), '0896865427386');
  assert.equal(result.found, false);
  assert.equal(result.gtin, '0896865427386');
  assert.equal(result.candidates[0], '0896865427386');
  assert.equal(result.candidates[1], '0089686542738');
});

test('lookupKnowledge recovers a truncated GTIN-14 to the consumer EAN-13', async () => {
  const prisma = fakePrisma([
    knowledgeRow('8998667100206', 'Paramex'),
  ]);
  const result = await lookupKnowledge(prisma, '0899866710020');
  assert.equal(result.found, true);
  assert.equal(result.gtin, '8998667100206');
  assert.equal(result.scannedGtin, '0899866710020');
  assert.equal(result.recovered, true);
  assert.equal(result.name, 'Paramex');
});

test('lookupKnowledge prefers an exact 13-digit match over GTIN-14 recovery', async () => {
  const prisma = fakePrisma([
    knowledgeRow('0899866710020', 'Produk exact'),
    knowledgeRow('8998667100206', 'Paramex'),
  ]);
  const result = await lookupKnowledge(prisma, '0899866710020');
  assert.equal(result.gtin, '0899866710020');
  assert.equal(result.recovered, false);
});

test('lookupKnowledge rejects input without a usable GTIN', async () => {
  const result = await lookupKnowledge(fakePrisma([]), '12345');
  assert.equal(result.found, false);
  assert.equal(result.gtin, null);
  assert.equal(result.error, 'GTIN tidak valid');
});
