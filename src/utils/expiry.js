function thresholdDays(unit, value) {
  const v = parseInt(value, 10) || 0;
  if (unit === 'HARI') return v;
  if (unit === 'MINGGU') return v * 7;
  return v * 30; // BULAN
}

function daysToExpiry(expiryDate) {
  const now = new Date(); now.setHours(0,0,0,0);
  const exp = new Date(expiryDate); exp.setHours(0,0,0,0);
  return Math.ceil((exp - now) / 86400000);
}

function productMatchesAlarm(product, alarm) {
  if (!alarm.isActive) return false;
  if (alarm.scope === 'ALL') return true;
  if (alarm.scope === 'CATEGORY') return product.categoryId === alarm.categoryId;
  if (alarm.scope === 'SUBCATEGORY') return product.subCategoryId === alarm.subCategoryId;
  if (alarm.scope === 'PRODUCT') return product.id === alarm.productId;
  return false;
}

function isTriggered(product, alarm) {
  const sisa = daysToExpiry(product.expiryDate);
  return sisa <= thresholdDays(alarm.unit, alarm.value);
}

module.exports = { thresholdDays, daysToExpiry, productMatchesAlarm, isTriggered };
