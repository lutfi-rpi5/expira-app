require('dotenv').config();
const express = require('express');
const http = require('http');
const path = require('path');
const cors = require('cors');
const session = require('express-session');
const { Server } = require('socket.io');

const prisma = require('./src/config/prisma');
const webRoutes = require('./src/routes/web');
const apiRoutes = require('./src/routes/api');
const { initMqtt } = require('./src/services/mqtt');
const { evaluateAlarms } = require('./src/services/alarmCheck');
const { getMqttIdentity } = require('./src/config/mqttTopics');
const { SCAN_ROOM } = require('./src/config/realtime');
const { getBranding } = require('./src/services/branding');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
global.__io = io;

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'src/views'));

// Middleware sesi dipakai bersama oleh Express dan Socket.io. Dengan begitu
// socket tahu user yang login, dan server bisa menolak koneksi anonim.
const sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret) {
  throw new Error('SESSION_SECRET wajib diisi di .env');
}
const sessionMiddleware = session({
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 1000 * 60 * 60 * 12 },
});

app.use(cors());
app.use(express.urlencoded({ extended: true }));
app.use(express.json({ limit: '2mb' }));
app.use(express.text({ type: ['text/csv', 'text/plain', 'application/csv'], limit: '50mb' }));
app.use(express.static(path.join(__dirname, 'src/public')));
app.use(sessionMiddleware);

// Branding (nama tampilan, logo, aksen tema) tersedia untuk semua view.
app.use(async (req, res, next) => {
  try {
    const setting = await prisma.setting.findUnique({ where: { id: 1 } });
    res.locals.branding = getBranding(setting);
  } catch {
    res.locals.branding = getBranding(null);
  }
  next();
});

// MQTT (ESP32 via broker MQTT)
const mqttSvc = initMqtt(prisma, io);
global.__mqtt = mqttSvc;
global.__mqttStatus = mqttSvc.getStatus;

// Socket.io memakai sesi Express yang sama.
io.engine.use(sessionMiddleware);
io.use((socket, next) => {
  const user = socket.request.session?.user;
  if (!user) return next(new Error('Unauthorized'));
  socket.data.user = user;
  next();
});

io.on('connection', (socket) => {
  socket.emit('device:status', mqttSvc.getStatus());
  if (mqttSvc.getStatus().state) socket.emit('device:state', mqttSvc.getStatus().state);

  // Halaman Add Product meminta izin menerima scan. Hanya selama room ini
  // punya anggota, service MQTT mau menyimpan/meneruskan scan.
  socket.on('scan:arm', () => {
    socket.join(SCAN_ROOM);
    socket.emit('scan:gate', { armed: true });
    console.log(`[SCAN] Add Product aktif (${socket.data.user?.username || 'user'}), scan akan diterima.`);
  });

  socket.on('scan:disarm', () => {
    socket.leave(SCAN_ROOM);
    socket.emit('scan:gate', { armed: false });
    console.log('[SCAN] Add Product ditutup, scan dari alat akan dibuang.');
  });
});

// Routes
app.use('/', webRoutes);
app.use('/api', apiRoutes);

app.use((req, res) => res.status(404).send('404 - Halaman tidak ditemukan'));

const PORT = process.env.PORT || 3005;
server.listen(PORT, () => {
  console.log(`Expira jalan di http://localhost:${PORT}`);
  const mqttIdentity = getMqttIdentity();
  console.log(`MQTT: ${process.env.MQTT_URL} | prefix=${mqttIdentity.base} | publish=${mqttIdentity.pubBase} | scan=${mqttIdentity.topics.scan}`);
});

// cek alarm tiap 5 menit + saat start (delay 10 dtk agar DB siap)
setTimeout(() => evaluateAlarms(prisma, io, mqttSvc.client).then((r) => console.log(`[alarm] initial check: ${r.length} triggered`)).catch((e) => console.error(e.message)), 10000);
setInterval(() => evaluateAlarms(prisma, io, mqttSvc.client).catch(() => {}), 5 * 60 * 1000);
