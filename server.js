const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static('public'));

// ---- WORDS by point value (edit freely) ----
const WORDS = {
  1: ['planet', 'window', 'garden', 'pirate', 'castle', 'basket', 'rocket', 'puzzle'],
  2: ['calendar', 'umbrella', 'tornado', 'suitcase', 'envelope', 'treasure', 'lantern', 'harvest'],
  3: ['silhouette', 'mischievous', 'labyrinth', 'ambassador', 'stalactite', 'catastrophe', 'hibernation'],
  4: ['entrepreneur', 'bourgeoisie', 'questionnaire', 'surveillance', 'chrysanthemum', 'onomatopoeia'],
  5: ['pneumonoultramicroscopicsilicovolcanoconiosis', 'pseudopseudohypoparathyroidism',
      'floccinaucinihilipilification', 'antidisestablishmentarianism', 'hippopotomonstrosesquippedaliophobia']
};
const TIMERS = [15, 30, 45, 60];
const rooms = {};

const rand = n => Math.floor(Math.random() * n);
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = rand(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
function makeCode() {
  const L = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let c; do { c = Array.from({ length: 4 }, () => L[rand(L.length)]).join(''); } while (rooms[c]);
  return c;
}
function dealCards(limit) {
  // 3 cards, each a random point value 1..limit
  return Array.from({ length: 3 }, () => {
    const pts = 1 + rand(limit);
    const pool = WORDS[pts];
    return { pts, word: pool[rand(pool.length)] };
  });
}
function publicState(r) {
  return {
    code: r.code, phase: r.phase, host: r.host, settings: r.settings, round: r.round,
    deadline: r.deadline,
    players: Object.values(r.players).map(p => ({ id: p.id, name: p.name, score: p.score, submitted: !!p.sentence, voted: p.voted })),
    entries: r.phase === 'vote' ? r.entries.map(e => ({ id: e.id, sentence: e.sentence })) : [],
    results: r.phase === 'results' || r.phase === 'final' ? r.results : [],
  };
}
function sync(r) {
  for (const id of Object.keys(r.players)) io.to(id).emit('state', { ...publicState(r), you: id, cards: r.players[id].cards });
}
function later(r, ms, fn) { clearTimeout(r.timer); r.deadline = Date.now() + ms; r.timer = setTimeout(fn, ms); }

function startRound(r) {
  r.round++;
  r.phase = 'play';
  r.results = [];
  for (const p of Object.values(r.players)) { p.cards = dealCards(r.settings.limit); p.sentence = null; p.card = null; p.voted = false; p.votes = 0; }
  later(r, r.settings.timer * 1000, () => startVote(r));
  sync(r);
}
function startVote(r) {
  const subs = Object.values(r.players).filter(p => p.sentence);
  if (subs.length < 2) return showResults(r); // nothing to vote on
  r.entries = shuffle(subs.map(p => ({ id: p.id, sentence: p.sentence })));
  r.phase = 'vote';
  later(r, 25000, () => showResults(r));
  sync(r);
}
function showResults(r) {
  r.phase = 'results';
  r.results = Object.values(r.players).filter(p => p.sentence).map(p => {
    const gained = p.votes * p.card.pts;
    p.score += gained;
    return { id: p.id, name: p.name, sentence: p.sentence, word: p.card.word, pts: p.card.pts, votes: p.votes, gained };
  }).sort((a, b) => b.gained - a.gained);
  const last = r.round >= r.settings.rounds;
  later(r, 10000, () => last ? endGame(r) : startRound(r));
  sync(r);
}
function endGame(r) {
  r.phase = 'final';
  clearTimeout(r.timer);
  r.deadline = 0;
  sync(r);
}

io.on('connection', socket => {
  let room = null;
  const join = (code, name) => {
    const r = rooms[(code || '').toUpperCase().trim()];
    if (!r) return socket.emit('err', 'No party with that code.');
    if (r.phase !== 'lobby') return socket.emit('err', 'That game already started.');
    if (Object.keys(r.players).length >= 12) return socket.emit('err', 'Party is full (12 max).');
    r.players[socket.id] = { id: socket.id, name: (name || 'Player').slice(0, 14), score: 0, cards: [] };
    room = r; socket.join(r.code); sync(r);
  };

  socket.on('create', name => {
    const code = makeCode();
    rooms[code] = { code, host: socket.id, phase: 'lobby', round: 0, players: {}, entries: [], results: [],
      settings: { rounds: 3, timer: 30, limit: 3 } };
    join(code, name);
  });
  socket.on('join', ({ code, name }) => join(code, name));

  socket.on('settings', s => {
    if (!room || room.host !== socket.id || room.phase !== 'lobby') return;
    const rounds = Math.min(10, Math.max(1, +s.rounds || 3));
    const limit = Math.min(5, Math.max(1, +s.limit || 3));
    const timer = TIMERS.includes(+s.timer) ? +s.timer : 30;
    room.settings = { rounds, timer, limit };
    sync(room);
  });
  socket.on('start', () => {
    if (!room || room.host !== socket.id || room.phase !== 'lobby') return;
    if (Object.keys(room.players).length < 2) return socket.emit('err', 'Need at least 2 players.');
    Object.values(room.players).forEach(p => p.score = 0);
    room.round = 0; startRound(room);
  });
  socket.on('submit', ({ cardIndex, sentence }) => {
    const r = room; if (!r || r.phase !== 'play') return;
    const p = r.players[socket.id], card = p && p.cards[cardIndex];
    sentence = String(sentence || '').trim().slice(0, 140);
    if (!card || !sentence) return;
    // block the exact word (whole-word or anywhere inside, case-insensitive)
    if (sentence.toLowerCase().includes(card.word.toLowerCase()))
      return socket.emit('err', `You can't use "${card.word}" itself. Use a similar word!`);
    p.sentence = sentence; p.card = card; sync(r);
    if (Object.values(r.players).every(x => x.sentence)) { clearTimeout(r.timer); startVote(r); }
  });
  socket.on('vote', entryId => {
    const r = room; if (!r || r.phase !== 'vote') return;
    const p = r.players[socket.id], e = r.players[entryId];
    if (!p || p.voted || !e || entryId === socket.id || !e.sentence) return;
    p.voted = true; e.votes++;
    const eligible = Object.values(r.players);
    if (eligible.every(x => x.voted)) { clearTimeout(r.timer); showResults(r); }
    else sync(r);
  });
  socket.on('again', () => {
    if (!room || room.host !== socket.id || room.phase !== 'final') return;
    room.phase = 'lobby'; room.round = 0; sync(room);
  });

  socket.on('disconnect', () => {
    const r = room; if (!r) return;
    delete r.players[socket.id];
    const ids = Object.keys(r.players);
    if (!ids.length) { clearTimeout(r.timer); delete rooms[r.code]; return; }
    if (r.host === socket.id) r.host = ids[0];
    sync(r);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('WordsChatter.io running on http://localhost:' + PORT));
