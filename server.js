const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static('public'));

const CLOTHING_TYPES = [
  { id: 'shirt',   name: 'T-Shirt', emoji: '👕' },
  { id: 'socks',   name: 'Socks',   emoji: '🧦' },
  { id: 'jeans',   name: 'Jeans',   emoji: '👖' },
  { id: 'hat',     name: 'Cap',     emoji: '🧢' },
  { id: 'dress',   name: 'Dress',   emoji: '👗' },
  { id: 'shoe',    name: 'Sneaker', emoji: '👟' },
  { id: 'scarf',   name: 'Scarf',   emoji: '🧣' },
  { id: 'coat',    name: 'Coat',    emoji: '🧥' },
  { id: 'gloves',  name: 'Gloves',  emoji: '🧤' },
  { id: 'shades',  name: 'Shades',  emoji: '🕶️' },
  { id: 'crown',   name: 'Crown',   emoji: '👑' },
  { id: 'shorts',  name: 'Shorts',  emoji: '🩳' },
  { id: 'tie',     name: 'Tie',     emoji: '👔' }
];

const rooms = new Map();

function generateCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  do {
    code = Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function dealRoom(room) {
  const K = room.numBaskets; // 4 or 6
  const totalTypes = 2 * K + 1; // 9 or 13 sets of 4
  const activeTypes = CLOTHING_TYPES.slice(0, totalTypes);

  let deck = [];
  let uidCounter = 0;
  for (const t of activeTypes) {
    for (let i = 0; i < 4; i++) {
      deck.push({ uid: `item_${uidCounter++}`, type: t.id });
    }
  }

  // Ensure no basket starts pre-solved
  let valid = false;
  while (!valid) {
    deck = shuffle(deck);
    valid = true;
    for (let i = 0; i < 2 * K; i++) {
      const slice = deck.slice(i * 4, i * 4 + 4);
      if (slice.every(c => c.type === slice[0].type)) {
        valid = false;
        break;
      }
    }
  }

  room.players.forEach((player, pIdx) => {
    player.openBasket = null;
    player.pendingSwap = false;
    player.swaps = 0;
    player.baskets = [];
    for (let b = 0; b < K; b++) {
      const offset = (pIdx * K + b) * 4;
      player.baskets.push({
        id: b,
        // In labeled mode, Player 1 gets types 0..K-1, Player 2 gets types K..2K-1
        labelType: activeTypes[pIdx * K + b].id,
        items: deck.slice(offset, offset + 4),
        completed: false
      });
    }
  });

  room.center = deck.slice(2 * K * 4);
  room.winner = null;
  room.started = true;
}

function isBasketComplete(basket, mode) {
  if (basket.items.length !== 4) return false;
  const first = basket.items[0].type;
  if (!basket.items.every(i => i.type === first)) return false;
  return mode === 'labeled' ? first === basket.labelType : true;
}

function serializeForPlayer(room, playerIdx) {
  const me = room.players[playerIdx];
  const opp = room.players[1 - playerIdx];

  return {
    code: room.code,
    mode: room.mode,
    numBaskets: room.numBaskets,
    started: room.started,
    winner: room.winner,
    playerIndex: playerIdx,
    center: room.center,
    you: {
      name: me.name,
      openBasket: me.openBasket,
      pendingSwap: me.pendingSwap,
      swaps: me.swaps,
      baskets: me.baskets.map((b, idx) => ({
        id: b.id,
        labelType: b.labelType,
        completed: b.completed,
        count: b.items.length,
        // Hide items unless this basket is currently open or completed
        items: (me.openBasket === idx || b.completed) ? b.items : null
      }))
    },
    opponent: opp ? {
      name: opp.name,
      openBasket: opp.openBasket,
      swaps: opp.swaps,
      completedCount: opp.baskets.filter(b => b.completed).length,
      baskets: opp.baskets.map(b => ({
        id: b.id,
        completed: b.completed,
        labelType: b.labelType
      }))
    } : null
  };
}

function broadcastRoom(room) {
  room.players.forEach((p, idx) => {
    io.to(p.socketId).emit('gameState', serializeForPlayer(room, idx));
  });
}

io.on('connection', (socket) => {
  socket.on('createRoom', ({ name, numBaskets = 6, mode = 'classic' }) => {
    const code = generateCode();
    const room = {
      code,
      numBaskets: numBaskets === 4 ? 4 : 6,
      mode: mode === 'labeled' ? 'labeled' : 'classic',
      started: false,
      winner: null,
      center: [],
      players: [{
        socketId: socket.id,
        name: (name || 'Player 1').slice(0, 16),
        baskets: [],
        openBasket: null,
        pendingSwap: false,
        swaps: 0
      }]
    };
    rooms.set(code, room);
    socket.data.roomCode = code;
    socket.data.playerIdx = 0;
    broadcastRoom(room);
  });

  socket.on('joinRoom', ({ code, name }) => {
    const cleanCode = (code || '').trim().toUpperCase();
    const room = rooms.get(cleanCode);
    if (!room) return socket.emit('errorMsg', 'Room not found.');
    if (room.players.length >= 2) return socket.emit('errorMsg', 'Room is already full.');

    room.players.push({
      socketId: socket.id,
      name: (name || 'Player 2').slice(0, 16),
      baskets: [],
      openBasket: null,
      pendingSwap: false,
      swaps: 0
    });
    socket.data.roomCode = cleanCode;
    socket.data.playerIdx = 1;

    dealRoom(room);
    broadcastRoom(room);
  });

  socket.on('openBasket', ({ basketIdx }) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.started || room.winner !== null) return;
    const player = room.players[socket.data.playerIdx];
    const basket = player.baskets[basketIdx];

    if (!basket || basket.completed || player.pendingSwap) return;
    player.openBasket = basketIdx;
    broadcastRoom(room);
  });

  socket.on('dropToCenter', ({ itemUid }) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.started || room.winner !== null) return;
    const player = room.players[socket.data.playerIdx];
    if (player.openBasket === null || player.pendingSwap) return;

    const basket = player.baskets[player.openBasket];
    const idx = basket.items.findIndex(i => i.uid === itemUid);
    if (idx === -1) return;

    const [removed] = basket.items.splice(idx, 1);
    room.center.push(removed);
    player.pendingSwap = true;
    broadcastRoom(room);
  });

  socket.on('pickFromCenter', ({ itemUid }) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.started || room.winner !== null) return;
    const player = room.players[socket.data.playerIdx];
    if (player.openBasket === null || !player.pendingSwap) return;

    const cIdx = room.center.findIndex(i => i.uid === itemUid);
    if (cIdx === -1) {
      return socket.emit('errorMsg', 'Too slow! Your opponent just grabbed that item.');
    }

    const [picked] = room.center.splice(cIdx, 1);
    const basket = player.baskets[player.openBasket];
    basket.items.push(picked);
    player.pendingSwap = false;
    player.swaps++;

    if (isBasketComplete(basket, room.mode)) {
      basket.completed = true;
      player.openBasket = null;
      if (player.baskets.every(b => b.completed)) {
        room.winner = socket.data.playerIdx;
      }
    }
    broadcastRoom(room);
  });

  socket.on('rematch', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.players.length < 2) return;
    dealRoom(room);
    broadcastRoom(room);
  });

  socket.on('disconnect', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    room.players.forEach((p) => {
      if (p.socketId !== socket.id) {
        io.to(p.socketId).emit('errorMsg', 'Opponent disconnected.');
      }
    });
    rooms.delete(room.code);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Oliver's Piles server running on http://localhost:${PORT}`));