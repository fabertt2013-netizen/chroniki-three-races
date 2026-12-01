const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: process.env.CORS_ORIGIN || '*', methods: ['GET', 'POST'] },
  maxHttpBufferSize: 16_384,
});
const rooms = new Map();
const PORT = Number(process.env.PORT) || 3000;
const clean = (v, n) => typeof v === 'string' ? v.trim().slice(0, n) : '';
const ack = (cb, value) => { if (typeof cb === 'function') cb(value); };
function passMatches(a, b) {
  if (!a && !b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
function expireReservations(room) {
  const now = Date.now();
  for (const [id, time] of room.reservations) if (time <= now) room.reservations.delete(id);
}
function ownerRooms(id) { return [...rooms.values()].filter(room => room.owner === id); }

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.get('/health', (_req, res) => res.json({ ok: true, rooms: rooms.size }));

io.on('connection', socket => {
  socket.data.lastAction = 0;
  const throttle = () => {
    const now = Date.now();
    if (now - socket.data.lastAction < 180) return false;
    socket.data.lastAction = now;
    return true;
  };

  socket.on('createRoom', (data, cb) => {
    if (!throttle()) return ack(cb, { error: 'Зачекайте мить і повторіть.' });
    const name = clean(data && data.name, 24);
    const peerId = clean(data && data.peerId, 80);
    const pass = clean(data && data.pass, 128);
    const maxPlayers = Math.max(2, Math.min(24, Number.parseInt(data && data.maxPlayers, 10) || 8));
    if (!name) return ack(cb, { error: 'Введіть назву сервера.' });
    if (!/^[\w-]+$/.test(peerId)) return ack(cb, { error: 'Некоректний ідентифікатор хоста.' });
    for (const room of rooms.values()) if (room.name.toLocaleLowerCase() === name.toLocaleLowerCase()) return ack(cb, { error: 'Сервер із такою назвою вже є.' });
    if (rooms.size >= 5000) return ack(cb, { error: 'Зараз забагато активних серверів.' });
    rooms.set(socket.id, { id: socket.id, owner: socket.id, name, nameLower: name.toLocaleLowerCase(), pass, peerId, maxPlayers, players: 1, reservations: new Map(), created: Date.now() });
    ack(cb, { ok: true, id: socket.id });
  });

  socket.on('searchRooms', (query, cb) => {
    if (!throttle()) return ack(cb, []);
    const q = clean(query, 40).toLocaleLowerCase();
    const list = [...rooms.values()].filter(room => room.nameLower.includes(q)).map(room => {
      expireReservations(room);
      return { id: room.id, name: room.name, hasPassword: !!room.pass, players: room.players + room.reservations.size, maxPlayers: room.maxPlayers };
    }).sort((a, b) => b.players - a.players || a.name.localeCompare(b.name)).slice(0, 50);
    ack(cb, list);
  });

  socket.on('joinRoom', (data, cb) => {
    if (!throttle()) return ack(cb, { error: 'Зачекайте мить і повторіть.' });
    const room = rooms.get(clean(data && data.roomId, 80));
    if (!room) return ack(cb, { error: 'Сервер не знайдено.' });
    expireReservations(room);
    if (!passMatches(room.pass, clean(data && data.password, 128))) return ack(cb, { error: 'Невірний пароль.' });
    if (room.players + room.reservations.size >= room.maxPlayers) return ack(cb, { error: 'На сервері вже немає вільних місць.' });
    room.reservations.set(socket.id, Date.now() + 20_000);
    ack(cb, { peerId: room.peerId, name: room.name, maxPlayers: room.maxPlayers });
  });

  socket.on('updateCount', (count, cb) => {
    if (!throttle()) return ack(cb, { error: 'rate limited' });
    const room = rooms.get(socket.id);
    if (!room) return ack(cb, { error: 'room missing' });
    expireReservations(room);
    room.players = Math.max(1, Math.min(room.maxPlayers, Number.parseInt(count, 10) || 1));
    ack(cb, { ok: true });
  });

  socket.on('disconnect', () => {
    rooms.delete(socket.id);
    for (const room of rooms.values()) room.reservations.delete(socket.id);
  });
});

server.listen(PORT, '0.0.0.0', () => console.log(`Хроніки Трьох Рас: сервер слухає порт ${PORT}`));
