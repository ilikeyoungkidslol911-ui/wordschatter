const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static('public'));

// ---- WORDS by difficulty / point value (edit freely) ----
const WORDS = {
  1: ['knight', 'planet', 'window', 'castle', 'pirate', 'rocket', 'garden', 'puzzle'],
  2: ['calendar', 'umbrella', 'tornado', 'treasure', 'lantern', 'harvest', 'envelope', 'suitcase'],
  3: ['silhouette', 'mischievous', 'labyrinth', 'ambassador', 'stalactite', 'hibernation', 'catastrophe'],
  4: ['entrepreneur', 'bourgeoisie', 'questionnaire', 'surveillance', 'quarantine', 'bureaucracy'],
  5: ['chrysanthemum', 'onomatopoeia', 'camaraderie', 'juxtaposition', 'serendipity', 'idiosyncrasy'],
  6: ['conscientious', 'ubiquitous', 'pseudonym', 'cacophony', 'quintessential', 'vicissitude'],
  7: ['ostentatious', 'sycophant', 'obfuscate', 'equivocate', 'recalcitrant', 'surreptitious'],
  8: ['perspicacious', 'magnanimous', 'obsequious', 'ephemeral', 'loquacious', 'indefatigable'],
  9: ['sesquipedalian', 'pusillanimous', 'grandiloquent', 'antediluvian', 'defenestration', 'sempiternal'],
  10: ['pneumonoultramicroscopicsilicovolcanoconiosis', 'pseudopseudohypoparathyroidism',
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
// the words on the phone: one per level, level i is worth i points
function makeLadder(n) {
  return Array.from({ length: n }, (_, i) => ({ pts: i + 1, word: WORDS[i + 1][rand(WORDS[i + 1].length)] }));
}
// 3 optional bonus cards, each worth 1..limit points
function dealCards(limit, exclude) {
  const out = [];
  while (out.length < 3) {
    const pts = 1 + rand(limit);
    const pool = WORDS[pts].filter(w => !exclude.includes(w) && !out.some(c => c.word === w));
    if (pool.length) out.push({ pts, word: pool[rand(pool.length)] });
  }
  return out;
}
function publicState(r) {
  return {
    code: r.code, phase: r.phase, host: r.host, settings: r.settings, round: r.round,
    deadline: r.deadline, finalNext: !!r.finalNext, words: r.words,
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
  r.finalNext = false;
  r.phase = 'play';
  r.results = [];
  r.words = makeLadder(r.settings.words);
  const used = r.words.map(w => w.word);
  for (const p of Object.values(r.players)) {
    p.cards = dealCards(r.settings.cards, used);
    p.sentence = null; p.pick = null; p.bonus = 0; p.voted = false; p.votes = 0;
  }
  later(r, r.settings.timer * 1000, () => startVote(r));
  sync(r);
}
function startVote(r) {
  const subs = Object.values(r.players).filter(p => p.sentence);
  if (subs.length < 2) return showResults(r);
  r.entries = shuffle(subs.map(p => ({ id: p.id, sentence: p.sentence })));
  r.phase = 'vote';
  later(r, 25000, () => showResults(r));
  sync(r);
}
function showResults(r) {
  r.phase = 'results';
  r.results = Object.values(r.players).filter(p => p.sentence).map(p => {
    const gained = p.votes * (p.pick.pts + p.bonus);
    p.score += gained;
    return { id: p.id, name: p.name, sentence: p.sentence, word: p.pick.word, pts: p.pick.pts, bonus: p.bonus, votes: p.votes, gained };
  }).sort((a, b) => b.gained - a.gained);
  const last = r.round >= r.settings.rounds;
  r.finalNext = last;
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
    rooms[code] = { code, host: socket.id, phase: 'lobby', round: 0, players: {}, entries: [], results: [], words: [],
      settings: { rounds: 3, timer: 30, words: 5, cards: 3 } };
    join(code, name);
  });
  socket.on('join', ({ code, name }) => join(code, name));

  socket.on('settings', s => {
    if (!room || room.host !== socket.id || room.phase !== 'lobby') return;
    room.settings = {
      rounds: Math.min(10, Math.max(1, +s.rounds || 3)),
      timer: TIMERS.includes(+s.timer) ? +s.timer : 30,
      words: Math.min(10, Math.max(1, +s.words || 5)),
      cards: Math.min(5, Math.max(1, +s.cards || 3)),
    };
    sync(room);
  });
  socket.on('start', () => {
    if (!room || room.host !== socket.id || room.phase !== 'lobby') return;
    if (Object.keys(room.players).length < 2) return socket.emit('err', 'Need at least 2 players.');
    Object.values(room.players).forEach(p => p.score = 0);
    room.round = 0; startRound(room);
  });
  socket.on('submit', ({ wordIndex, sentence }) => {
    const r = room; if (!r || r.phase !== 'play') return;
    const p = r.players[socket.id], pick = r.words[wordIndex];
    sentence = String(sentence || '').trim().slice(0, 140);
    if (!p || !pick || !sentence) return;
    // the picked word itself is blocked (a synonym is required)
    if (sentence.toLowerCase().includes(pick.word.toLowerCase()))
      return socket.emit('err', `You can't use "${pick.word}" itself. Use a synonym!`);
    // optional bonus: each card word used exactly adds its points
    p.bonus = p.cards.filter(c => new RegExp('\\b' + c.word + '\\b', 'i').test(sentence)).reduce((a, c) => a + c.pts, 0);
    p.sentence = sentence; p.pick = pick; sync(r);
    if (Object.values(r.players).every(x => x.sentence)) { clearTimeout(r.timer); startVote(r); }
  });
  socket.on('vote', entryId => {
    const r = room; if (!r || r.phase !== 'vote') return;
    const p = r.players[socket.id], e = r.players[entryId];
    if (!p || p.voted || !e || entryId === socket.id || !e.sentence) return;
    p.voted = true; e.votes++;
    if (Object.values(r.players).every(x => x.voted)) { clearTimeout(r.timer); showResults(r); }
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
