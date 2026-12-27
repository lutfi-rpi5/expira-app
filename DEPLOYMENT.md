# EXPIRA — Panduan Deploy Production

Dokumentasi ini menjelaskan instalasi tools, deploy awal, update fitur dari laptop development, troubleshooting, dan pemeliharaan server production EXPIRA.

## 1. Informasi Server

| Item | Nilai |
| --- | --- |
| Domain | `https://tokoraihan.cloud` |
| IP VPS | `103.27.207.181` |
| OS | Ubuntu 24.04 LTS |
| Paket VPS | Nebula 2 Core / 2 GB RAM / 40 GB SSD |
| User aplikasi | `deploy` |
| Lokasi aplikasi | `/home/deploy/expira` |
| Service | `expira.service` (systemd) |
| Port aplikasi | `127.0.0.1:3005` |
| Database | MySQL 8, database `expira`, user `expira` |
| Web server | Nginx reverse proxy + Let's Encrypt |
| Node.js | Node.js 22 LTS |
| Deploy script | `/home/deploy/deploy-expira.sh` |
| Backup script | `/home/deploy/backup-expira.sh` (cron 02:15 WIB) |
| File kredensial awal | `/root/expira-credentials.txt` (mode 600) |

Kredensial asli **tidak disimpan di repository Git**. Semua nilai rahasia berada di `/home/deploy/expira/.env` di VPS dan file `/root/expira-credentials.txt`.

## 2. DNS

Domain `tokoraihan.cloud` menggunakan nameserver Jagoan Hosting (`ns1.jagoanhosting.com`, `ns2.jagoanhosting.com`).

Di panel DNS Jagoan Hosting:

1. Hapus record `A`/`AAAA`/`CNAME` lama untuk `tokoraihan.cloud` jika ada.
2. Tambahkan record:
   - Type: `A`
   - Name: `@` (root domain)
   - Value: `103.27.207.181`
   - TTL: default
3. Tunggu propagasi, cek dari laptop:

```powershell
nslookup tokoraihan.cloud 1.1.1.1
```

Hasil harus menunjukkan `103.27.207.181` sebelum menjalankan Certbot.

## 3. Instalasi Tools di VPS (ringkasan perintah)

Login awal sebagai root, lalu jalankan:

```bash
apt-get update -y && apt-get -y upgrade
apt-get install -y ca-certificates curl gnupg git nginx mysql-server certbot python3-certbot-nginx ufw fail2ban openssl rsync cron

timedatectl set-timezone Asia/Jakarta

# Swap 2 GB untuk VPS 2 GB RAM
fallocate -l 2G /swapfile
chmod 600 /swapfile
mkswap /swapfile
swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab

# Node.js 22 LTS
curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/nodesource_setup.sh
bash /tmp/nodesource_setup.sh
apt-get install -y nodejs

# User deploy
adduser --disabled-password --gecos "" deploy
usermod -aG sudo,adm,systemd-journal deploy
```

## 4. Firewall

```bash
ufw allow OpenSSH
ufw allow 'Nginx Full'
ufw --force enable
systemctl enable --now fail2ban
```

Port `3005` dan `3306` tidak dibuka ke publik. MySQL hanya listen di `127.0.0.1`.

## 5. Database MySQL

```bash
systemctl enable --now mysql
mysql --protocol=socket -uroot
```

Di dalam MySQL:

```sql
CREATE DATABASE expira CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'expira'@'localhost' IDENTIFIED BY 'PASSWORD_DB_KUAT';
GRANT ALL PRIVILEGES ON expira.* TO 'expira'@'localhost';
FLUSH PRIVILEGES;
EXIT;
```

Gunakan password acak panjang (misalnya hasil `openssl rand -hex 16`). Password yang sama ditulis di `.env` VPS.

## 6. Deploy Aplikasi

### 6.1 Clone repository

```bash
su - deploy
git clone https://github.com/lutfi-rpi5/expira-app.git /home/deploy/expira
cd /home/deploy/expira
```

Repository bersifat public sehingga VPS tidak membutuhkan Deploy Key/PAT untuk `git pull`.

### 6.2 Buat `.env` production

```bash
cd /home/deploy/expira
nano .env
chmod 600 .env
```

Isi `.env`:

```env
DATABASE_URL="mysql://expira:PASSWORD_DB_KUAT@127.0.0.1:3306/expira"
PORT=3005
BASE_URL="https://tokoraihan.cloud"
SESSION_SECRET="GANTI_DENGAN_HASIL_OPENSSL_RAND_HEX_32"
MQTT_HOST="broker.avisha.id"
MQTT_PORT_TCP=1883
MQTT_PORT_SSL=8883
MQTT_PORT_WS=8083
MQTT_PORT_WSS=8084
MQTT_URL="mqtt://broker.avisha.id"
MQTT_USERNAME="ISI_USERNAME_MQTT"
MQTT_PASSWORD="ISI_PASSWORD_MQTT"
MQTT_TOPIC_BASE=""
MQTT_TOPIC_BASE_PUB=""
```

Generate secret:

```bash
openssl rand -hex 32
```

Gunakan `127.0.0.1` (bukan `localhost`) di `DATABASE_URL` agar tidak terkena masalah resolusi IPv6 di Linux.

### 6.3 Install dependency dan inisialisasi database

Jalankan sebagai user `deploy`:

```bash
cd /home/deploy/expira
npm ci --no-audit --no-fund
npx prisma generate --schema=src/prisma/schema.prisma
npx prisma migrate deploy --schema=src/prisma/schema.prisma
npm run seed
```

`npm run seed` membuat setting awal, kategori default, dan akun `admin`. Setelah seed, ganti password admin awal:

```bash
cd /home/deploy/expira
node - <<'EOF'
const bcrypt = require('bcryptjs');
const prisma = require('./src/config/prisma');
(async () => {
  const hash = await bcrypt.hash(process.env.NEW_ADMIN_PASS, 12);
  await prisma.user.update({ where: { username: 'admin' }, data: { passwordHash: hash, mustChangePassword: true } });
  await prisma.$disconnect();
})();
EOF
```

Jalankan dengan `NEW_ADMIN_PASS='PASSWORD_BARU' node -e ...` atau file script yang diletakkan di dalam direktori aplikasi agar `require('bcryptjs')` menemukan `node_modules`.

Catatan:
- `prisma generate` wajib dijalankan di VPS Linux karena engine Prisma berbeda dengan Windows.
- `prisma migrate deploy` hanya menerapkan migration yang belum ada; aman dijalankan berulang.
- `npm run seed` hanya untuk inisialisasi database baru.

### 6.4 Service systemd

Buat `/etc/systemd/system/expira.service`:

```ini
[Unit]
Description=EXPIRA Web Application (Node.js)
After=network-online.target mysql.service
Wants=network-online.target
Requires=mysql.service

[Service]
Type=simple
User=deploy
Group=deploy
WorkingDirectory=/home/deploy/expira
ExecStart=/usr/bin/node /home/deploy/expira/index.js
Restart=always
RestartSec=5
KillSignal=SIGTERM
TimeoutStopSec=15
SyslogIdentifier=expira
StandardOutput=journal
StandardError=journal
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

Aktifkan:

```bash
systemctl daemon-reload
systemctl enable --now expira
systemctl status expira --no-pager
```

Service sudah `enabled` sehingga otomatis jalan lagi setelah VPS reboot/maintenance provider.

### 6.5 Nginx reverse proxy

Buat `/etc/nginx/sites-available/expira`:

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name tokoraihan.cloud;

    client_max_body_size 55m;

    location / {
        proxy_pass http://127.0.0.1:3005;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 60s;
    }
}
```

`client_max_body_size 55m` diperlukan untuk fitur import CSV yang mengizinkan body hingga 50 MB.

Aktifkan:

```bash
ln -sf /etc/nginx/sites-available/expira /etc/nginx/sites-enabled/expira
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl enable --now nginx
systemctl reload nginx
```

Header `Upgrade` dan `Connection` diperlukan untuk Socket.IO (scan realtime).

### 6.6 HTTPS Let's Encrypt

Pastikan DNS `tokoraihan.cloud` sudah mengarah ke `103.27.207.181`, lalu:

```bash
certbot --nginx -d tokoraihan.cloud --redirect
certbot renew --dry-run
```

Verifikasi:

```bash
curl -I https://tokoraihan.cloud/login
```

### 6.7 Script deploy

Buat `/home/deploy/deploy-expira.sh`:

```bash
#!/usr/bin/env bash
set -euo pipefail
cd /home/deploy/expira
git pull --ff-only origin main
npm ci --no-audit --no-fund
npx prisma generate --schema=src/prisma/schema.prisma
npx prisma migrate deploy --schema=src/prisma/schema.prisma
sudo /usr/bin/systemctl restart expira
sleep 2
systemctl is-active --quiet expira || {
  echo "Service gagal start. Log terakhir:"
  journalctl -u expira -n 50 --no-pager
  exit 1
}
systemctl status expira --no-pager -l | head -15
```

Izin:

```bash
chown deploy:deploy /home/deploy/deploy-expira.sh
chmod 750 /home/deploy/deploy-expira.sh
```

Izinkan user `deploy` restart service tanpa password:

```bash
cat > /etc/sudoers.d/expira-deploy <<'EOF'
deploy ALL=(root) NOPASSWD: /usr/bin/systemctl restart expira
EOF
chmod 440 /etc/sudoers.d/expira-deploy
visudo -cf /etc/sudoers.d/expira-deploy
```

### 6.8 Backup harian

Buat `/home/deploy/.my.cnf` (mode 600, milik `deploy`):

```ini
[client]
user=expira
password=PASSWORD_DB_KUAT
host=127.0.0.1
```

Buat `/home/deploy/backup-expira.sh`:

```bash
#!/usr/bin/env bash
set -euo pipefail
cd /home/deploy
mkdir -p /home/deploy/backups
mysqldump --defaults-extra-file=/home/deploy/.my.cnf --no-tablespaces --single-transaction --routines --triggers expira | gzip > /home/deploy/backups/expira-$(date +%F-%H%M).sql.gz
find /home/deploy/backups -type f -name 'expira-*.sql.gz' -mtime +14 -delete
```

Cron `/etc/cron.d/expira-backup`:

```cron
15 2 * * * deploy /home/deploy/backup-expira.sh >> /home/deploy/backups/backup.log 2>&1
```

## 7. Akses SSH

SSH key untuk user `deploy` dan `root` sudah dipasang:

```powershell
ssh -i "$env:USERPROFILE\.ssh\expira_vps" deploy@103.27.207.181
```

Password root tetap tersedia; untuk keamanan jangka panjang gunakan SSH key dan nonaktifkan login password setelah yakin key berfungsi.

## 8. Update Website dari Laptop Development

### 8.1 Di laptop (edit & commit)

```powershell
cd "D:\project web\expira\app"
git add .
git commit -m "deskripsi perubahan"
git push origin main
```

### 8.2 Deploy ke VPS

Dari laptop:

```powershell
ssh -i "$env:USERPROFILE\.ssh\expira_vps" deploy@103.27.207.181 "bash /home/deploy/deploy-expira.sh"
```

Atau login ke VPS lalu:

```bash
sudo -iu deploy
bash /home/deploy/deploy-expira.sh
```

Script akan menjalankan: `git pull` → `npm ci` → `prisma generate` → `prisma migrate deploy` → `systemctl restart expira` → cek status service.

Catatan penting:
- Jangan jalankan `npm run dev` di VPS production.
- `.env` tidak ikut Git. Jika mengubah `.env` di VPS, cukup `sudo systemctl restart expira`.
- Jangan menjalankan aplikasi web yang sama di laptop development bersamaan dengan production jika memakai broker MQTT dan topik yang sama.
- Setelah update, cek `journalctl -u expira -n 50 --no-pager` dan buka `https://tokoraihan.cloud`.
- Expira memakai session in-memory, sehingga restart service membuat user harus login ulang.

## 8A. Testing Development Tanpa Mengganggu Production

ESP32 tetap memakai topik production dan tidak perlu di-upload ulang. Web dev cukup diarahkan membaca topik production tetapi mempublikasikan `notify`/`cmd` ke prefix dev.

Di `.env` laptop development:

```env
MQTT_TOPIC_BASE=""
MQTT_TOPIC_BASE_PUB="lutfiianendiPertamina/dev-expira"
```

Hasil:
- Subscribe `scan`/`status`/`state` tetap ke topik production sehingga dev menerima data perangkat asli.
- Publish `notify`/`cmd` dari dev masuk ke `lutfiianendiPertamina/dev-expira/...` sehingga tidak memengaruhi perangkat production.
- Di VPS production, `MQTT_TOPIC_BASE_PUB` dibiarkan kosong sehingga publish memakai prefix yang sama dengan production.

## 9. Troubleshooting

### 9.1 Website tidak bisa dibuka / DNS masih ke halaman parking

**Gejala:** `nslookup tokoraihan.cloud` mengembalikan `103.163.138.39` (parking Jagoan Hosting), bukan `103.27.207.181`.

**Solusi:** ubah record `A` domain `tokoraihan.cloud` di panel DNS Jagoan Hosting ke `103.27.207.181`, tunggu propagasi, lalu tes:

```bash
nslookup tokoraihan.cloud 1.1.1.1
curl -I http://tokoraihan.cloud/login
```

Jika DNS sudah benar tetapi Certbot gagal, cek port 80 terbuka:

```bash
ufw status
curl -I http://tokoraihan.cloud/login
```

### 9.2 HTTP 502 Bad Gateway

**Gejala:** Nginx merespons `502 Bad Gateway`.

**Penyebab:** aplikasi Node mati, crash, atau port `3005` tidak listen.

**Perintah diagnosa:**

```bash
systemctl status expira --no-pager -l
journalctl -u expira -n 100 --no-pager
ss -tlnp | grep 3005
curl -s -o /dev/null -w "%{http_code}\n" -H 'Host: tokoraihan.cloud' http://127.0.0.1:3005/login
```

**Solusi:**

```bash
sudo systemctl restart expira
```

Jika masih gagal, baca error di journal (biasanya `.env`, database, atau Prisma).

### 9.3 Gagal start: `SESSION_SECRET wajib diisi di .env`

**Penyebab:** `.env` tidak ada atau `SESSION_SECRET` kosong.

**Solusi:**

```bash
cd /home/deploy/expira
grep -E 'SESSION_SECRET|DATABASE_URL' .env
```

Pastikan `.env` ada, milik `deploy:deploy`, mode `600`, lalu restart:

```bash
sudo chown deploy:deploy .env
sudo chmod 600 .env
sudo systemctl restart expira
```

### 9.4 Prisma error: `Environment variable not found: DATABASE_URL` atau engine error

**Solusi:** jalankan dari direktori aplikasi agar `.env` terbaca, lalu generate ulang engine Linux:

```bash
cd /home/deploy/expira
npx prisma generate --schema=src/prisma/schema.prisma
npx prisma migrate deploy --schema=src/prisma/schema.prisma
```

Jangan menyalin folder `node_modules` dari Windows ke VPS.

### 9.5 MySQL: `Access denied for user 'expira'@'localhost'`

**Solusi:** cocokkan password di `.env` dengan user MySQL, lalu reset grant:

```bash
mysql --protocol=socket -uroot
```

```sql
ALTER USER 'expira'@'localhost' IDENTIFIED BY 'PASSWORD_DB_BARU';
GRANT ALL PRIVILEGES ON expira.* TO 'expira'@'localhost';
FLUSH PRIVILEGES;
```

Update `DATABASE_URL` di `.env` dan `/home/deploy/.my.cnf`, lalu restart:

```bash
sudo systemctl restart expira
```

### 9.6 Service tidak jalan setelah VPS reboot

**Cek:**

```bash
systemctl is-enabled expira
systemctl is-active expira
journalctl -u expira -b -n 100 --no-pager
```

Jika `enabled` tetapi `inactive`, lihat error di journal. Aktifkan ulang:

```bash
systemctl enable --now expira
```

### 9.7 `EADDRINUSE` port 3005 sudah dipakai

**Cek proses pemakai port:**

```bash
ss -tlnp | grep 3005
```

**Solusi:** hentikan proses lama, lalu restart service:

```bash
sudo systemctl restart expira
```

### 9.8 Socket.IO / scan realtime tidak update

**Cek:** pastikan Nginx meneruskan header WebSocket (`Upgrade` dan `Connection`), lalu reload:

```bash
nginx -t && systemctl reload nginx
```

Cek koneksi MQTT di log:

```bash
journalctl -u expira -n 50 --no-pager | grep -i mqtt
```

Pastikan topik MQTT di `.env` sesuai prefix akun broker.

### 9.9 Import CSV 50 MB gagal `413 Request Entity Too Large`

**Penyebab:** `client_max_body_size` Nginx terlalu kecil.

**Solusi:** pastikan konfigurasi Nginx memakai `client_max_body_size 55m;`, lalu:

```bash
nginx -t && systemctl reload nginx
```

### 9.10 `npm ci` gagal / VPS kehabisan memori

**Solusi:** pastikan swap aktif:

```bash
free -h
swapon --show
```

Jika belum ada, buat swap 2 GB seperti bagian instalasi.

### 9.11 Script ganti password admin gagal `Cannot find module 'bcryptjs'`

**Penyebab:** script dijalankan dari `/tmp` sehingga Node mencari `node_modules` dari `/tmp`.

**Solusi:** letakkan script di dalam `/home/deploy/expira` atau jalankan dengan working directory aplikasi:

```bash
cd /home/deploy/expira
node .tmp-set-admin.js
rm -f .tmp-set-admin.js
```

### 9.12 `git push` ditolak: `receiving end does not support this repository's hash algorithm`

**Penyebab:** repo GitHub dibuat dengan SHA-256 sedangkan repo lokal SHA-1.

**Solusi:** buat ulang repo GitHub dengan format default SHA-1 (repo kosong), lalu push ulang:

```bash
git push -u origin main
```

### 9.13 Backup gagal: `Access denied; you need (at least one of) the PROCESS privilege(s)`

**Penyebab:** `mysqldump` MySQL 8 mencoba membaca tablespace, sedangkan user aplikasi tidak punya privilege `PROCESS`.

**Solusi:** tambahkan `--no-tablespaces` setelah `--defaults-extra-file` (opsi `--defaults-extra-file` wajib menjadi argumen pertama):

```bash
mysqldump --defaults-extra-file=/home/deploy/.my.cnf --no-tablespaces --single-transaction --routines --triggers expira | gzip > /home/deploy/backups/expira-$(date +%F-%H%M).sql.gz
```

Pastikan juga script diawali `cd /home/deploy` agar cron/deploy tidak gagal mengakses working directory `/root`.

### 9.14 Rollback cepat ke commit sebelumnya

```bash
cd /home/deploy/expira
git log --oneline -5
git reset --hard <commit_sebelumnya>
npm ci --no-audit --no-fund
npx prisma generate --schema=src/prisma/schema.prisma
sudo systemctl restart expira
```

Hati-hati: rollback database tidak otomatis; restore dari backup jika migration berubah.

## 10. Verifikasi Setelah Deploy/Reboot

```bash
systemctl is-active mysql nginx expira
ss -tlnp | grep -E ':80 |:443 |:3005 '
curl -I https://tokoraihan.cloud/login
journalctl -u expira -n 50 --no-pager
```

Di browser buka `https://tokoraihan.cloud`, login dengan akun admin, lalu segera ganti password awal. Password awal tersimpan di `/root/expira-credentials.txt` (mode 600).
