const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeGtin, gtinCandidates, checkDigitOk, checkDigitFor,
} = require('./gtin');

test('normalizeGtin keeps EAN-8 and promotes UPC-A to EAN-13', () => {
  assert.equal(normalizeGtin('96385074'), '96385074');
  assert.equal(normalizeGtin('089686542738'), '0089686542738');
});

test('gtinCandidates keeps the scanned 13-digit code as primary', () => {
  const candidates = gtinCandidates('0896865427386');
  assert.equal(candidates[0], '0896865427386');
  assert.equal(candidates[1], '0089686542738');
});

test('gtinCandidates recovers a truncated GTIN-14 prefix', () => {
  // 0899866710020 = first 13 digits of GTIN-14 08998667100206.
  // Drop the packaging indicator 0, then rebuild EAN-13 8998667100206.
  assert.deepEqual(gtinCandidates('0899866710020'), [
    '0899866710020',
    '8998667100206',
  ]);
});

test('normalizeGtin maps a full GTIN-14 to the consumer EAN-13', () => {
  assert.equal(normalizeGtin('08998667100206'), '8998667100206');
});

test('gtinCandidates recovers a UPC-A artifact to 0 + first 12 digits', () => {
  // 0896865427386 = 089686542738 (UPC-A) + EAN check digit 6.
  const candidates = gtinCandidates('0896865427386');
  assert.equal(candidates[1], '0089686542738');
  assert.ok(checkDigitOk(candidates[1]));
});

test('gtinCandidates completes a 12-digit EAN-13 body missing its check digit', () => {
  // 123456789013 is not a complete UPC-A, so the 12 digits are treated as an
  // EAN-13 body and the computed check digit (5) is appended.
  assert.equal(normalizeGtin('123456789013'), null);
  assert.deepEqual(gtinCandidates('123456789013'), ['1234567890135']);
  assert.equal(checkDigitFor('123456789013'), 5);
});

test('gtinCandidates leaves a complete UPC-A alone after the leading zero', () => {
  assert.deepEqual(gtinCandidates('089686542738'), ['0089686542738']);
});

test('invalid codes produce no candidates', () => {
  assert.deepEqual(gtinCandidates('1111111111111'), []);
  assert.deepEqual(gtinCandidates(''), []);
  assert.deepEqual(gtinCandidates('12345'), []);
});
