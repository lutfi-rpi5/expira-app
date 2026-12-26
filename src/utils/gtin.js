/**
 * GTIN normalization shared by API lookups and CSV import.
 *
 * Mirrors the Python seed builder:
 *   - EAN-8 stays 8 digits
 *   - UPC-A (12) becomes EAN-13 with a leading 0
 *   - GTIN-14 case codes are mapped to a valid 13-digit consumer GTIN
 *   - invalid check digits are rejected
 */
function checkDigitFor(body) {
  if (!/^\d+$/.test(body)) return null;
  let total = 0;
  for (let i = 0; i < body.length; i += 1) {
    const weight = (body.length - i) % 2 === 1 ? 3 : 1;
    total += Number(body[i]) * weight;
  }
  return (10 - (total % 10)) % 10;
}

function checkDigitOk(code) {
  if (!/^\d+$/.test(code) || ![8, 12, 13, 14].includes(code.length)) return false;
  return checkDigitFor(code.slice(0, -1)) === Number(code[code.length - 1]);
}

function asGtin13(code) {
  if (code.length === 13 && checkDigitOk(code)) return code;
  if (code.length === 12 && checkDigitOk(`0${code}`)) return `0${code}`;
  if (code.length === 14) {
    if (checkDigitOk(code.slice(-13))) return code.slice(-13);
    if (checkDigitOk(code.slice(0, 13))) return code.slice(0, 13);
  }
  return null;
}

function digitPayload(raw) {
  let s = String(raw == null ? '' : raw).normalize('NFKC').trim();
  if (!s) return '';
  const stripped = s.replace(/^[A-Za-z]+/, '');
  if (/^\d+$/.test(stripped)) s = stripped;
  return (s.match(/\d+/g) || []).join('');
}

function normalizeGtin(raw) {
  const digits = digitPayload(raw);
  if (!digits) return null;
  if (new Set(digits).size === 1) return null;
  if (digits.length === 4 || digits.length === 5) return null;
  if (digits.length < 8) return null;
  if (digits.length === 8) return checkDigitOk(digits) ? digits : null;

  let candidate = digits;
  if (digits.length > 14) {
    const tail = digits.slice(-13);
    const head = digits.slice(0, 13);
    if (checkDigitOk(tail)) return tail;
    if (checkDigitOk(head)) return head;
    return null;
  }

  let g = asGtin13(candidate);
  if (g) return g;

  if (candidate.length === 14) {
    for (const c of [candidate.slice(1), `0${candidate.slice(1)}`]) {
      const g = asGtin13(c);
      if (g) return g;
    }
  }
  if (candidate.length === 13 && (candidate[0] === '1' || candidate[0] === '7')) {
    for (const c of [candidate.slice(1), `0${candidate.slice(1)}`]) {
      const g = asGtin13(c);
      if (g) return g;
    }
  }
  return null;
}

/**
 * GTIN candidates for scanner recovery, primary (exact normalization) first.
 *
 * A 12-digit UPC-A is a complete barcode, so it becomes `0` + code.  Some
 * scanner firmware wrongly treats it as an EAN-13 body and appends a second
 * check digit, producing a valid but different 13-digit code (for example
 * 089686542738 -> 0896865427386).  When the first 12 digits of a 13-digit
 * code form a complete UPC-A, `0` + those 12 digits is the safe alternative.
 *
 * A 12-digit code that is not a complete UPC-A is treated as an EAN-13 body
 * missing its check digit, so the computed check digit is appended.
 *
 * A 13-digit code can be the first 13 digits of a 14-digit GTIN-14 whose final
 * check digit was dropped (for example 08998667100206 -> 0899866710020).  The
 * first digit is treated as a packaging indicator; dropping it leaves the
 * 12-digit body of the consumer EAN-13, so the EAN check digit is recomputed.
 */
function gtinCandidates(raw) {
  const out = [];
  const add = (code) => {
    if (code && checkDigitOk(code) && !out.includes(code)) out.push(code);
  };

  const primary = normalizeGtin(raw);
  if (primary) add(primary);

  const digits = digitPayload(raw);
  if (!digits || new Set(digits).size === 1) return out;
  if (digits.length === 13) {
    const upcA = digits.slice(0, 12);
    if (checkDigitOk(upcA)) add(`0${upcA}`);

    // Truncated GTIN-14: <packaging indicator><12-digit EAN body>, missing the
    // final GTIN-14 check digit.  Rebuild the consumer EAN-13 from the body.
    const body12 = digits.slice(1);
    const check13 = checkDigitFor(body12);
    if (check13 !== null) add(`${body12}${check13}`);
  } else if (digits.length === 12 && !checkDigitOk(digits)) {
    const check = checkDigitFor(digits);
    if (check !== null) add(`${digits}${check}`);
  }

  return out;
}

module.exports = {
  normalizeGtin, gtinCandidates, checkDigitOk, checkDigitFor,
};
