'use strict';

const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const DEFAULT_NAME = 'Expira';
const DEFAULT_ACCENT = 'emerald';
const LOGO_SIZE = 256;
const MAX_LOGO_BYTES = 10 * 1024 * 1024;

/**
 * Pilihan aksen tampilan. Nilai warna lengkap ada di custom.css
 * (html[data-accent="..."]); di sini hanya label + warna pratinjau.
 */
const THEMES = [
  { key: 'emerald', label: 'Hijau', preview: '#047857' },
  { key: 'teal', label: 'Toska', preview: '#0f766e' },
  { key: 'cyan', label: 'Sian', preview: '#0e7490' },
  { key: 'blue', label: 'Biru', preview: '#1d4ed8' },
  { key: 'indigo', label: 'Indigo', preview: '#4338ca' },
  { key: 'violet', label: 'Ungu', preview: '#6d28d9' },
  { key: 'fuchsia', label: 'Fuchsia', preview: '#a21caf' },
  { key: 'rose', label: 'Merah', preview: '#be123c' },
  { key: 'amber', label: 'Oranye', preview: '#b45309' },
  { key: 'slate', label: 'Abu', preview: '#334155' },
];

function getTheme(key) {
  return THEMES.find((theme) => theme.key === key) || THEMES[0];
}

function isValidTheme(key) {
  return THEMES.some((theme) => theme.key === key);
}

function getBranding(setting) {
  const rawName = String(setting?.displayName || '').trim();
  const name = rawName || DEFAULT_NAME;
  const accent = isValidTheme(setting?.themeAccent) ? setting.themeAccent : DEFAULT_ACCENT;
  const theme = getTheme(accent);
  const hasLogo = Boolean(setting?.logoPath && setting?.logoUpdatedAt);
  const logoUrl = hasLogo
    ? `${setting.logoPath}?v=${new Date(setting.logoUpdatedAt).getTime()}`
    : null;
  return {
    name,
    accent,
    theme,
    logoUrl,
    initial: (name.charAt(0) || 'E').toUpperCase(),
    themes: THEMES,
  };
}

function uploadDir() {
  return path.join(__dirname, '..', 'public', 'uploads');
}

/**
 * Simpan logo sebagai PNG 1:1 (256x256). Semua rasio/ukuran input dipotong
 * center (cover) sehingga selalu memenuhi kotak ikon yang sama.
 */
async function saveBrandLogo(buffer) {
  const dir = uploadDir();
  fs.mkdirSync(dir, { recursive: true });
  const filename = `brand-logo-${Date.now()}.png`;
  const outPath = path.join(dir, filename);
  await sharp(buffer, { density: 384, animated: false })
    .rotate()
    .resize(LOGO_SIZE, LOGO_SIZE, { fit: 'cover', position: 'center' })
    .png({ compressionLevel: 9 })
    .toFile(outPath);
  return `/uploads/${filename}`;
}

function removeBrandLogoFile(logoPath) {
  if (!logoPath || typeof logoPath !== 'string') return;
  const base = path.basename(logoPath);
  if (!/^brand-logo-\d+\.png$/.test(base)) return;
  try {
    fs.rmSync(path.join(uploadDir(), base), { force: true });
  } catch {
    /* abaikan kegagalan hapus file lama */
  }
}

module.exports = {
  DEFAULT_NAME,
  DEFAULT_ACCENT,
  LOGO_SIZE,
  MAX_LOGO_BYTES,
  THEMES,
  getTheme,
  isValidTheme,
  getBranding,
  saveBrandLogo,
  removeBrandLogoFile,
};
