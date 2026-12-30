'use strict';
const $ = id => document.getElementById(id);
const stage = $('stage'), view = $('view'), ctx = view.getContext('2d');
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/* ---------- Remembered on this device ----------
   The ball and camera are shared with the tracking test page. */
function remembered(key, defaults) {
  const data = { ...defaults };
  try { Object.assign(data, JSON.parse(localStorage.getItem(key))); } catch {}
  return { data, save() { try { localStorage.setItem(key, JSON.stringify(data)); } catch {} } };
}
const setup = remembered('dribble-tracking-test', { camera: '', rate: 60, mirror: true, tol: 0.06, ball: null });
const own = remembered('dribble-lane-runner', { speed: 'easy', voice: true, best: {} });

/* ---------- Steps: intro, pick, edges, ready, play, over ---------- */
let step = 'intro', stepAt = 0, manual = false;
function go(next) {
  step = next; stepAt = performance.now();
  document.body.dataset.step = next;
  for (const el of $('bar').children) el.hidden = !el.dataset.on.split(' ').includes(next) || (manual && 'cam' in el.dataset);
  $('hud').hidden = next !== 'play' && next !== 'over';
  if (next === 'pick') { showPick(); }
  if (next === 'edges') { edges = null; leftEdge = null; askEdge(); }
  if (next === 'ready') say('Ready?', startHint());
  if (next === 'play') { newGame(); say(''); }
  if (next === 'over') endGame();
}
function say(big, small = '') { $('big').textContent = big; $('small').textContent = small; }
const startHint = () => manual ? 'Tap or press space to start. Steer with your finger, mouse or arrow keys' : 'Hold the ball in the middle to start, or tap the screen';
function showPick() {
  $('toEdges').disabled = !setup.data.ball;
  if (setup.data.ball) say('Is the ring on the ball?', 'Press Next. If not, tap the ball in the picture');
  else say('Tap the ball in the picture');
}

/* ---------- Steering ----------
   at: 0 is the left edge of the play area, 1 the right edge.
   The edges are where the player held the ball, so this also works if the picture is mirrored the other way. */
const LANES = 3, STICKY = 0.05;   // how far past a line the ball must be before the lane changes
const steer = { at: 0.5, lane: 1, seenAt: 0, seenSince: 0 };
function setSteer(at) {
  steer.at = clamp(at, -0.1, 1.1);
  const line = 1 / LANES;
  if (steer.at < steer.lane * line - STICKY || steer.at > (steer.lane + 1) * line + STICKY) {
    steer.lane = clamp(Math.floor(steer.at * LANES), 0, LANES - 1);
    if (step === 'play' && !game.waiting) game.switches++;
  }
}

/* ---------- Edges of the play area ----------
   Someone puts the ball on each edge and confirms with the button. */
const LOST_MS = 1500;
let edges = null, leftEdge = null;
const ballInView = now => !!shown.pos && now - shown.seenAt < 300;
function askEdge(problem) {
  const side = leftEdge === null ? 'left' : 'right';
  say('Put the ball on the ' + side + ' edge', problem || 'Then press the button');
  $('confirmEdge').textContent = 'This is the ' + side + ' edge';
}
function confirmEdge() {
  if (!ballInView(performance.now())) return;
  const x = shown.pos.x;
  if (leftEdge === null) { leftEdge = x; sound('star'); askEdge(); return; }
  if (Math.abs(x - leftEdge) < 0.2 * W) { askEdge('That is too close to the left edge. Move the ball further'); return; }
  edges = { left: leftEdge, right: x, w: W, h: H };
  sound('star'); go('ready');
}

/* ---------- Each camera frame ---------- */
const stats = { since: 0, frames: 0, hits: 0, work: 0, lag: 0, lagN: 0 };
let pendingTap = null;
function onFrame(now, meta) {
  if (!video.videoWidth) return;
  const t0 = performance.now();
  readFrame(video);
  if (edges && (edges.w !== W || edges.h !== H)) go('edges');   // the phone was turned
  if (pendingTap) { pickBall(pendingTap); pendingTap = null; }
  const ball = setup.data.ball;
  const hit = ball ? follow(ball, setup.data.tol, now) : false;
  smooth(hit, now);
  if (hit) {
    if (now - steer.seenAt > 300) steer.seenSince = now;
    steer.seenAt = now;
  }
  if (edges && shown.pos && now - shown.seenAt <= COAST_MS) setSteer((shown.pos.x - edges.left) / (edges.right - edges.left));
  const t1 = performance.now();
  stats.frames++; stats.hits += hit; stats.work += t1 - t0;
  if (meta.captureTime) { stats.lag += t1 - meta.captureTime; stats.lagN++; }
}
function pickBall(tap) {
  const found = learnBall(tap.x, tap.y);
  if (!found) { say('Tap right on the ball', 'That spot has the same colour as what is around it'); return; }
  setup.data.ball = found.ball; setup.data.tol = found.tol; setup.save();
  shown.pos = null; track.pos = found.at; track.at = performance.now(); track.vx = track.vy = 0;
  showPick();
}
let drawn = 0;
function showNumbers(now) {
  const s = stats, time = (now - s.since) / 1000;
  if (time < 1) return;
  $('numbers').textContent = 'Camera ' + Math.round(s.frames / time) + '/s · Screen ' + Math.round(drawn / time) + '/s · Tracking ' +
    (s.work / (s.frames || 1)).toFixed(1) + ' ms' + (s.lagN ? ' · Delay ' + Math.round(s.lag / s.lagN) + ' ms' : '') + ' · Ball seen ' + Math.round(100 * s.hits / (s.frames || 1)) + '%';
  Object.assign(s, { since: now, frames: 0, hits: 0, work: 0, lag: 0, lagN: 0 }); drawn = 0;
}

/* ---------- The game ----------
   Rows of barriers come towards the runner. Every row has one lane with a star that is always free,
   and usually another lane than last time, so standing still does not work. */
const SPEEDS = { easy: { v: 14, gap: 2.2 }, normal: { v: 18, gap: 1.6 }, fast: { v: 23, gap: 1.15 } };   // metres a second, seconds between rows
const FAR = 55;             // metres ahead where rows appear
const LATE_S = 0.12;        // a lane change this much too late still counts
const LIVES = 3;
let game = null;
function newGame() {
  game = { time: 0, dist: 0, next: 0, rows: [], free: steer.lane, stars: 0, lives: LIVES, hurtAt: -9, pop: null, switches: 0, flow: 0, waiting: false };
  showScore();
}
function addRow() {
  const g = game, last = g.free;
  if (Math.random() < 0.85) g.free = (last + 1 + Math.floor(Math.random() * (LANES - 1))) % LANES;
  const others = [0, 1, 2].filter(l => l !== g.free);
  const single = g.free === last ? others[Math.floor(Math.random() * others.length)] : last;
  g.rows.push({ d: FAR, blocked: Math.random() < 0.5 ? others : [single], star: g.free, free: g.free, called: false, judged: false });
}
function play(dt, now) {
  const g = game, lost = !manual && now - steer.seenAt > LOST_MS;
  if (lost && !g.waiting) { g.waiting = true; say('Where is the ball?', 'Bring it back into the play area'); }
  if (g.waiting && !lost && (manual || now - steer.seenSince > 600)) { g.waiting = false; say(''); for (const row of g.rows) row.called = false; }
  // Stop at once when the ball is gone, and get going again gently.
  g.flow = g.waiting ? 0 : Math.min(1, g.flow + dt / 1.2);
  dt *= g.flow;
  g.time += dt;
  const set = SPEEDS[own.data.speed], faster = 1 + Math.min(0.5, g.time / 120), v = set.v * faster;
  g.dist += v * dt;
  g.next -= dt;
  if (g.next <= 0) { addRow(); g.next += set.gap / faster; }
  // Call one row at a time: the next one, once the row before it has passed.
  const ahead = g.rows.find(r => !r.judged);
  if (ahead && !ahead.called && !g.waiting && ahead.d < v * set.gap / faster) { ahead.called = true; callLane(ahead.free); }
  for (const r of g.rows) {
    r.d -= v * dt;
    if (r.judged || r.d > 0) continue;
    if (r.star === steer.lane) { r.star = -1; g.stars++; g.pop = { lane: steer.lane, at: g.time }; sound('star'); showScore(); }
    if (!r.blocked.includes(steer.lane)) { r.safe = true; }
    if (r.d > -v * LATE_S) continue;
    r.judged = true;
    if (!r.safe) {
      g.lives--; g.hurtAt = g.time; sound('hit'); showScore();
      if (!g.lives) { go('over'); return; }
    }
  }
  while (g.rows.length && g.rows[0].d < -4) g.rows.shift();
}
function showScore() {
  $('stars').textContent = game.stars;
  $('hearts').innerHTML = '♥'.repeat(game.lives) + '<i>' + '♥'.repeat(LIVES - game.lives) + '</i>';
}
function endGame() {
  const s = own.data.speed, best = own.data.best[s] || 0, record = game.stars > best;
  if (record) { own.data.best[s] = game.stars; own.save(); }
  say(record ? 'New record: ' + game.stars + ' stars!' : game.stars + (game.stars === 1 ? ' star' : ' stars'),
    (record ? '' : 'Best: ' + best + '. ') + 'You switched lanes ' + game.switches + ' times. ' +
    (manual ? 'Tap or press space to play again' : 'Hold the ball in the middle to play again'));
}

/* Hands stay on the stick: the ball in the middle lane starts the game. */
const START_MS = 1200, REST_MS = 2500;
const middle = { since: null, part: 0 };
function waitForStart(now) {
  const there = !manual && steer.lane === 1 && now - steer.seenAt < 300 && now - stepAt > (step === 'over' ? REST_MS : 600);
  middle.since = there ? middle.since ?? now : null;
  middle.part = there ? clamp((now - middle.since) / START_MS, 0, 1) : 0;
  if (middle.part === 1) { middle.since = null; middle.part = 0; go('play'); }
}

/* ---------- Sound ---------- */
let audio = null;
function wakeSound() {
  // "playback" lets the voice be heard on an iPhone that is switched to silent.
  try { if (!audio && navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
  try { audio ??= new AudioContext(); audio.resume(); loadVoice(); } catch {}
}
/* Recorded words, not the browser's own speech: on iOS speechSynthesis can stop the camera (WebKit bug 218815). */
const WORDS = ['left', 'center', 'right'];
let words = null;
function loadVoice() {
  words ??= WORDS.map(async w => audio.decodeAudioData(await (await fetch('voice/' + w + '.mp3')).arrayBuffer()));
  words.forEach(w => w.catch(() => { words = null; }));   // try again at the next tap
}
let speaking = null;
async function callLane(lane) {
  if (!own.data.voice || !words || audio.state !== 'running') return;
  try {
    const buffer = await words[lane];
    speaking?.stop();
    speaking = audio.createBufferSource();
    speaking.buffer = buffer; speaking.connect(audio.destination); speaking.start();
  } catch {}
}
function sound(kind) {
  if (!audio || audio.state !== 'running') return;
  const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime, star = kind === 'star';
  o.type = star ? 'triangle' : 'sawtooth';
  o.frequency.setValueAtTime(star ? 880 : 180, t);
  o.frequency.exponentialRampToValueAtTime(star ? 1320 : 60, t + (star ? 0.08 : 0.3));
  g.gain.setValueAtTime(0.2, t); g.gain.exponentialRampToValueAtTime(0.001, t + (star ? 0.22 : 0.35));
  o.connect(g).connect(audio.destination); o.start(t); o.stop(t + 0.4);
}

/* ---------- Drawing ---------- */
let cw = 0, ch = 0, runnerX = 0, lastDraw = 0;
const FOCUS = 6;            // metres; smaller makes the track run away faster
const SKY = 0.27;           // height of the horizon, as a share of the screen
const ground = () => step === 'play' ? 0.86 : 0.7;   // where the runner stands: above the buttons when there are any
/* Screen place and size of a spot on the track: x in lanes from the middle, d in metres ahead. */
function spot(x, d) {
  const s = FOCUS / (d + FOCUS), sky = ch * SKY, lane = Math.min(cw * 0.23, ch * 0.42);
  return { x: cw / 2 + x * lane * s, y: sky + (ch * ground() - sky) * s, s: s * lane };
}
function frameLoop(now) {
  requestAnimationFrame(frameLoop);
  const dt = Math.min(0.05, (now - lastDraw) / 1000); lastDraw = now; drawn++;
  if (!$('numbers').hidden) showNumbers(now);
  if (step === 'play') play(dt, now);
  else if (step === 'edges') $('confirmEdge').disabled = !ballInView(now);
  else if (step === 'ready' || step === 'over') waitForStart(now);
  const dpr = Math.min(2, devicePixelRatio || 1);
  cw = stage.clientWidth; ch = stage.clientHeight;
  if (view.width !== Math.round(cw * dpr) || view.height !== Math.round(ch * dpr)) { view.width = Math.round(cw * dpr); view.height = Math.round(ch * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cw, ch);
  if (step === 'intro') return;
  if (step === 'pick' || step === 'edges') drawRing(now);
  else drawTrack(dt, now);
}

/* The ring over the camera picture, which is letterboxed inside the stage. */
function box() {
  const k = Math.min(cw / W, ch / H);
  return { k, x: (cw - W * k) / 2, y: (ch - H * k) / 2 };
}
const flip = x => setup.data.mirror ? W - x : x;
function drawRing(now) {
  if (!W || !shown.pos || now - shown.seenAt > 600) return;
  const b = box(), x = b.x + flip(shown.pos.x + 0.5) * b.k, y = b.y + (shown.pos.y + 0.5) * b.k, r = Math.max(ch * 0.05, track.r * b.k + 8);
  circle(x, y, r, null, '#fff', 8); circle(x, y, r, null, '#ff2f8e', 5);
}
function circle(x, y, r, fill, line, width) {
  ctx.beginPath(); ctx.arc(x, y, r, 0, 7);
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (line) { ctx.strokeStyle = line; ctx.lineWidth = width; ctx.stroke(); }
}
function arc(x, y, r, part) {
  ctx.strokeStyle = '#e4f222'; ctx.lineWidth = Math.max(8, ch * 0.016); ctx.lineCap = 'round';
  ctx.beginPath(); ctx.arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + part * 2 * Math.PI); ctx.stroke();
}
function quad(x0, x1, d0, d1, fill) {
  const a = spot(x0, d0), b = spot(x1, d0), c = spot(x1, d1), e = spot(x0, d1);
  ctx.fillStyle = fill; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineTo(c.x, c.y); ctx.lineTo(e.x, e.y); ctx.fill();
}
const NEAR = -3.2, HALF = LANES / 2;
function drawTrack(dt, now) {
  const dist = game ? game.dist : 0, sky = ch * SKY;
  ctx.fillStyle = '#0a2f66'; ctx.fillRect(0, 0, cw, sky + 1);
  ctx.fillStyle = '#c2246c'; ctx.fillRect(0, sky, cw, ch - sky);       // pink run-off around a blue pitch
  quad(-HALF, HALF, NEAR, 400, '#1450a3');
  for (let d = 12 - dist % 12 - 12; d < FAR + 12; d += 12) quad(-HALF, HALF, Math.max(NEAR, d), Math.max(NEAR, d + 6), '#195bb6');
  if (step !== 'over') quad(steer.lane - HALF, steer.lane + 1 - HALF, NEAR, 400, 'rgba(255,255,255,.1)');
  for (let l = 0; l <= LANES; l++) quad(l - HALF - 0.02, l - HALF + 0.02, NEAR, 400, '#fff');

  const rows = step === 'play' ? game.rows : [];
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i].d > 0) drawRow(rows[i]);
  runnerX += (steer.lane - 1 - runnerX) * (1 - Math.exp(-dt * 16));
  const hurt = game && step === 'play' && game.time - game.hurtAt < 1;
  ctx.globalAlpha = hurt && Math.floor(game.time * 10) % 2 ? 0.35 : 1;
  const feet = spot(runnerX, 0);
  drawRunner(feet.x, feet.y, feet.s * 0.7, step === 'play' ? dist : now / 400, steer.lane - 1 - runnerX);
  ctx.globalAlpha = 1;
  drawBall(now);
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i].d <= 0) drawRow(rows[i]);
  if (game?.pop && step === 'play') {
    const t = (game.time - game.pop.at) / 0.4;
    if (t < 1) { ctx.globalAlpha = 1 - t; const p = spot(game.pop.lane - 1, 0); star(p.x, p.y - p.s * (1.25 + 0.4 * t), p.s * (0.2 + 0.2 * t)); ctx.globalAlpha = 1; }
  }
}
function drawRow(r) {
  ctx.globalAlpha = r.d > 0 ? clamp((FAR - r.d) / 8, 0, 1) : clamp(1 + r.d / 2.5, 0, 1);
  for (const lane of r.blocked) {
    const p = spot(lane - 1, r.d), w = p.s * 0.84, h = p.s * 0.42, x = p.x - w / 2, y = p.y - h;
    ctx.fillStyle = 'rgba(6,26,56,.45)'; ctx.fillRect(x, p.y - h * 0.04, w, h * 0.14);
    ctx.fillStyle = '#fff'; ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#ff5a1f';
    for (let i = 0; i < 5; i += 2) ctx.fillRect(x + i * w / 5, y, w / 5, h);
    ctx.fillStyle = 'rgba(6,26,56,.3)'; ctx.fillRect(x, y + h * 0.82, w, h * 0.18);
  }
  if (r.star >= 0) { const p = spot(r.star - 1, r.d); star(p.x, p.y - p.s * 0.4, p.s * 0.22); }
  ctx.globalAlpha = 1;
}
function star(x, y, r) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) { const a = i * Math.PI / 5 - Math.PI / 2, q = i % 2 ? r * 0.48 : r; ctx.lineTo(x + q * Math.cos(a), y + q * Math.sin(a)); }
  ctx.closePath(); ctx.lineJoin = 'round'; ctx.lineWidth = r * 0.22; ctx.strokeStyle = '#7a4b00'; ctx.stroke(); ctx.fillStyle = '#ffd23f'; ctx.fill();
}
/* The real ball: moves freely across the lanes, so the player sees it follow at once. */
function drawBall(now) {
  const p = spot((steer.at - 0.5) * LANES, 0), y = p.y + p.s * 0.1, r = p.s * 0.13, seen = manual || now - steer.seenAt < 300;
  ctx.globalAlpha = seen ? 1 : 0.3;
  ctx.fillStyle = 'rgba(6,26,56,.4)'; ctx.beginPath(); ctx.ellipse(p.x, y + r * 0.9, r, r * 0.35, 0, 0, 7); ctx.fill();
  circle(p.x, y, r, '#e4f222', '#061a38', r * 0.18);
  if (middle.part) arc(p.x, y, r * 1.6, middle.part);
  ctx.globalAlpha = 1;
}
/* A stand-in player seen from behind, feet at x, y; u is one lane wide. Swap this for real characters later. */
function drawRunner(x, y, u, run, lean) {
  const swing = Math.sin(run * 1.1), bob = Math.abs(Math.cos(run * 1.1)) * u * 0.04;
  const line = (x0, y0, x1, y1, w, c) => { ctx.strokeStyle = c; ctx.lineWidth = w * u; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(x0 * u, y0 * u); ctx.lineTo(x1 * u, y1 * u); ctx.stroke(); };
  ctx.fillStyle = 'rgba(6,26,56,.4)'; ctx.beginPath(); ctx.ellipse(x, y, u * 0.26, u * 0.06, 0, 0, 7); ctx.fill();
  ctx.save(); ctx.translate(x, y - bob); ctx.rotate(clamp(lean, -1, 1) * 0.22);
  for (const side of [-1, 1]) {
    const lift = Math.max(0, swing * side) * 0.16;
    line(side * 0.08, -0.42, side * 0.09, -0.2 - lift, 0.1, '#f0c3a0');
    line(side * 0.09, -0.2 - lift, side * 0.09, -0.05 - lift, 0.1, '#ff2f8e');
    line(side * 0.09, -0.03 - lift, side * 0.1, -0.03 - lift, 0.11, '#fff');
  }
  line(0.2, -0.55, 0.3, -0.06, 0.035, '#ffd23f'); line(0.3, -0.05, 0.22, -0.03, 0.045, '#ffd23f');   // stick
  line(-0.15, -0.74, -0.24, -0.55 + swing * 0.05, 0.08, '#f0c3a0');
  line(0.15, -0.74, 0.2, -0.55 - swing * 0.03, 0.08, '#f0c3a0');
  ctx.fillStyle = '#0a2f66'; ctx.beginPath(); ctx.moveTo(-0.14 * u, -0.56 * u); ctx.lineTo(0.14 * u, -0.56 * u); ctx.lineTo(0.2 * u, -0.38 * u); ctx.lineTo(-0.2 * u, -0.38 * u); ctx.fill();
  line(-0.07, -0.73, 0.07, -0.73, 0.18, '#fff'); line(-0.07, -0.6, 0.07, -0.6, 0.16, '#fff');
  ctx.restore();
  ctx.save(); ctx.translate(x + clamp(lean, -1, 1) * u * 0.2, y - bob);
  circle(0, -0.96 * u, 0.15 * u, '#7a4526');
  line(0, -0.95, swing * 0.07, -0.74, 0.08, '#7a4526'); line(-0.03, -0.96, 0.03, -0.96, 0.05, '#ff2f8e');
  ctx.restore();
}

/* ---------- Controls ---------- */
/* Should the sound setting ever get in the way of the camera, the camera wins. True if there was something to undo. */
function plainAudio() {
  if (navigator.audioSession?.type !== 'playback') return false;
  navigator.audioSession.type = 'auto';
  return true;
}
let starting = false;
async function startCamera(deviceId) {
  if (starting) return;
  starting = true;
  $('start').textContent = 'Starting the camera'; $('error').hidden = true;
  try {
    manual = false; edges = null;
    await openCamera({ deviceId, knownLabel: setup.data.camera, rate: setup.data.rate, menu: $('cam'), holder: stage, onFrame });
    stream.getVideoTracks()[0].onmute = () => { if (!document.hidden && plainAudio()) startCamera($('cam').value); };
    track.pos = shown.pos = null;
    $('intro').hidden = true;
    keepAwake(); go('pick');
  } catch (e) {
    stopStream();
    if (e.name !== 'NotAllowedError' && plainAudio()) { starting = false; return startCamera(deviceId); }
    if (e.name === 'OverconstrainedError') { setup.data.camera = ''; setup.save(); }
    $('error').textContent = cameraErrorText(e); $('error').hidden = false; $('intro').hidden = false; go('intro');
  } finally { starting = false; $('start').textContent = 'Start camera'; }
}
$('start').onclick = () => { wakeSound(); startCamera(); };
$('manual').onclick = () => { wakeSound(); manual = true; $('intro').hidden = true; keepAwake(); go('ready'); };
$('cam').onchange = e => { setup.data.camera = e.target.selectedOptions[0].dataset.label; setup.save(); startCamera(e.target.value); };
$('toEdges').onclick = $('redo').onclick = () => go('edges');
$('confirmEdge').onclick = confirmEdge;
$('toPick').onclick = () => { edges = null; go('pick'); };
$('showNumbers').onclick = e => { const on = $('numbers').hidden; $('numbers').hidden = !on; e.currentTarget.setAttribute('aria-pressed', on); };
const speedButtons = [...$('speeds').children];
const showSpeed = () => speedButtons.forEach(b => b.setAttribute('aria-pressed', b.dataset.speed === own.data.speed));
speedButtons.forEach(b => b.onclick = () => { own.data.speed = b.dataset.speed; own.save(); showSpeed(); b.blur(); });
showSpeed();
const showVoice = () => { $('voice').textContent = own.data.voice ? 'Voice on' : 'Voice off'; $('voice').setAttribute('aria-pressed', own.data.voice); };
$('voice').onclick = e => { own.data.voice = !own.data.voice; own.save(); showVoice(); callLane(1); e.currentTarget.blur(); };
showVoice();

/* iPhones give web pages no full screen; there it works by opening the game from the Home Screen. */
const page = document.documentElement, askFull = page.requestFullscreen || page.webkitRequestFullscreen;
const isFull = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
function toggleFull(e) {
  e.currentTarget.blur();
  if (!askFull) $('fullHelp').showModal();
  else if (isFull()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
  else Promise.resolve(askFull.call(page)).catch(() => {});
}
for (const b of document.querySelectorAll('.full')) {
  b.onclick = toggleFull;
  if (navigator.standalone || matchMedia('(display-mode: standalone)').matches) b.remove();
}
for (const name of ['fullscreenchange', 'webkitfullscreenchange'])
  document.addEventListener(name, () => document.querySelectorAll('.full').forEach(b => { b.textContent = isFull() ? 'Leave full screen' : 'Full screen'; }));
$('stage').classList.toggle('mirror', setup.data.mirror);

const startNow = () => { if (step === 'ready' || (step === 'over' && performance.now() - stepAt > 800)) go('play'); };
stage.addEventListener('click', e => {
  if (e.target.closest('#bar button, #bar select')) return;
  if (step === 'pick' && W) {
    const b = box(), x = flip((e.clientX - b.x) / b.k), y = (e.clientY - b.y) / b.k;
    if (x >= 0 && y >= 0 && x < W && y < H) pendingTap = { x, y };
  } else startNow();
});
const point = e => { if (manual && step === 'play') setSteer(e.clientX / cw); };
stage.addEventListener('pointermove', point); stage.addEventListener('pointerdown', point);
addEventListener('keydown', e => {
  if (e.target.closest?.('button, select') || step === 'intro' || $('fullHelp').open) return;
  const way = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (way && manual) setSteer((clamp(steer.lane + way, 0, LANES - 1) + 0.5) / LANES);
  else if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); step === 'edges' ? confirmEdge() : startNow(); }
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) audio?.resume();
  resumeCamera(() => startCamera($('cam').value));
});
requestAnimationFrame(frameLoop);
