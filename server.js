const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static('public'));

const MAX_PLAYERS = 8;

const BASE_ITEMS = [
  { id: 'shirt',  name: 'Shirt',  emoji: '👕' },
  { id: 'socks',  name: 'Socks',  emoji: '🧦' },
  { id: 'jeans',  name: 'Jeans',  emoji: '👖' },
  { id: 'hat',    name: 'Cap',    emoji: '🧢' },
  { id: 'dress',  name: 'Dress',  emoji: '👗' },
  { id: 'shoe',   name: 'Shoe',   emoji: '👟' },
  { id: 'scarf',  name: 'Scarf',  emoji: '🧣' },
  { id: 'coat',   name: 'Coat',   emoji: '🧥' },
  { id: 'gloves', name: 'Gloves', emoji: '🧤' },
  { id: 'shades', name: 'Shades', emoji: '🕶️' },
  { id: 'crown',  name: 'Crown',  emoji: '👑' },
  { id: 'shorts', name: 'Shorts', emoji: '🩳' },
  { id: 'tie',    name: 'Tie',    emoji: '👔' }
];

// 13 base items x 4 themes = 52 distinct sets (8 players x 6 baskets + 1 = 49 needed)
const ALL_SETS = [];
for (let theme = 0; theme < 4; theme++) {
  for (const item of BASE_ITEMS) {
    ALL_SETS.push(`${item.id}__${theme}`);
  }
}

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

function reindexPlayers(room) {
  room.players.forEach((p, idx) => {
    const s = io.sockets.sockets.get(p.socketId);
    if (s) s.data.playerIdx = idx;
  });
}

function dealRoom(room) {
  // Remove any players who disconnected before starting a new round
  room.players = room.players.filter(p => p.connected);
  reindexPlayers(room);

  const P = room.players.length;
  const K = room.numBaskets; // 4 or 6
  const totalTypes = P * K + 1;
  const activeTypes = ALL_SETS.slice(0, totalTypes);

  let deck = [];
  let uidCounter = 0;
  for (const typeId of activeTypes) {
    for (let i = 0; i < 4; i++) {
      deck.push({ uid: `item_${uidCounter++}`, type: typeId });
    }
  }

  // Ensure no basket starts pre-solved
  let valid = false;
  while (!valid) {
    deck = shuffle(deck);
    valid = true;
    for (let i = 0; i < P * K; i++) {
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
        labelType: activeTypes[pIdx * K + b],
        items: deck.slice(offset, offset + 4),
        completed: false
      });
    }
  });

  room.center = deck.slice(P * K * 4);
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

  return {
    code: room.code,
    mode: room.mode,
    numBaskets: room.numBaskets,
    maxPlayers: MAX_PLAYERS,
    started: room.started,
    winner: room.winner,
    playerIndex: playerIdx,
    hostIndex: room.hostIdx,
    center: room.center,
    you: {
      name: me.name,
      isHost: playerIdx === room.hostIdx,
      openBasket: me.openBasket,
      pendingSwap: me.pendingSwap,
      swaps: me.swaps,
      baskets: me.baskets.map((b, idx) => ({
        id: b.id,
        labelType: b.labelType,
        completed: b.completed,
        count: b.items.length,
        items: (me.openBasket === idx || b.completed) ? b.items : null
      }))
    },
    players: room.players.map((p, idx) => ({
      index: idx,
      name: p.name,
      isHost: idx === room.hostIdx,
      connected: p.connected,
      swaps: p.swaps,
      completedCount: p.baskets.filter(b => b.completed).length
    }))
  };
}

function broadcastRoom(room) {
  room.players.forEach((p, idx) => {
    if (p.connected) {
      io.to(p.socketId).emit('gameState', serializeForPlayer(room, idx));
    }
  });
}

function emitRoomNotice(room, msg, isError = false) {
  room.players.forEach((p) => {
    if (p.connected) {
      io.to(p.socketId).emit(isError ? 'errorMsg' : 'infoMsg', msg);
    }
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
      hostIdx: 0,
      center: [],
      players: [{
        socketId: socket.id,
        name: (name || 'Player 1').slice(0, 14),
        connected: true,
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
    if (room.started) return socket.emit('errorMsg', 'Game already in progress!');
    if (room.players.length >= MAX_PLAYERS) {
      return socket.emit('errorMsg', `Room is full (${MAX_PLAYERS}/${MAX_PLAYERS} players).`);
    }

    const idx = room.players.length;
    room.players.push({
      socketId: socket.id,
      name: (name || `Player ${idx + 1}`).slice(0, 14),
      connected: true,
      baskets: [],
      openBasket: null,
      pendingSwap: false,
      swaps: 0
    });
    socket.data.roomCode = cleanCode;
    socket.data.playerIdx = idx;

    broadcastRoom(room);
  });

  socket.on('startGame', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.started) return;
    if (socket.data.playerIdx !== room.hostIdx) return;
    if (room.players.filter(p => p.connected).length < 2) {
      return socket.emit('errorMsg', 'Need at least 2 players to start!');
    }
    dealRoom(room);
    broadcastRoom(room);
  });

  socket.on('openBasket', ({ basketIdx }) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.started || room.winner !== null) return;
    const player = room.players[socket.data.playerIdx];
    const basket = player?.baskets[basketIdx];

    if (!basket || basket.completed || player.pendingSwap) return;
    player.openBasket = basketIdx;
    broadcastRoom(room);
  });

  socket.on('dropToCenter', ({ itemUid }) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.started || room.winner !== null) return;
    const player = room.players[socket.data.playerIdx];
    if (!player || player.openBasket === null || player.pendingSwap) return;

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
    if (!player || player.openBasket === null || !player.pendingSwap) return;

    const cIdx = room.center.findIndex(i => i.uid === itemUid);
    if (cIdx === -1) {
      return socket.emit('errorMsg', 'Too slow! Someone else just grabbed that item.');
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
        room.winner = {
          playerIndex: socket.data.playerIdx,
          name: player.name,
          swaps: player.swaps
        };
      }
    }
    broadcastRoom(room);
  });

  socket.on('rematch', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || socket.data.playerIdx !== room.hostIdx) return;
    if (room.players.filter(p => p.connected).length < 2) {
      return socket.emit('errorMsg', 'Need at least 2 players for a rematch.');
    }
    dealRoom(room);
    broadcastRoom(room);
  });

  socket.on('backToLobby', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || socket.data.playerIdx !== room.hostIdx) return;
    room.players = room.players.filter(p => p.connected);
    room.hostIdx = 0;
    reindexPlayers(room);
    room.started = false;
    room.winner = null;
    room.center = [];
    broadcastRoom(room);
  });

  socket.on('disconnect', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const pIdx = socket.data.playerIdx;
    const leaver = room.players[pIdx];
    if (!leaver) return;

    if (!room.started) {
      // In waiting room: remove completely and shift host if needed
      room.players.splice(pIdx, 1);
      if (room.players.length === 0) {
        rooms.delete(room.code);
        return;
      }
      if (room.hostIdx >= room.players.length) room.hostIdx = 0;
      reindexPlayers(room);
      broadcastRoom(room);
    } else {
      // Mid-game: keep indices stable, mark offline
      leaver.connected = false;
      const aliveIdx = room.players.findIndex(p => p.connected);
      if (aliveIdx === -1) {
        rooms.delete(room.code);
        return;
      }
      if (pIdx === room.hostIdx) room.hostIdx = aliveIdx;
      emitRoomNotice(room, `${leaver.name} disconnected.`);
      broadcastRoom(room);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Oliver's Piles (2-8 players) running on http://localhost:${PORT}`));
