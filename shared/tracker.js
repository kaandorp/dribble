'use strict';
/* Follows a ball by its colour. Shared by the tracking test and the games.
   Per camera frame: readFrame(video), then follow(ball, tol, now), then smooth(hit, now).
   Draw and steer with shown.pos; track.pos is the raw position. Both are in the W x H small copy. */

/* ---------- Tracker ----------
   Works on a small copy of the frame. Colour is compared as each channel's share
   of the total light, so shadow and exposure changes matter much less. */
const LONG_SIDE = 480;
const grab = document.createElement('canvas');
const gctx = grab.getContext('2d', { willReadFrequently: true });
let W = 0, H = 0, frame = null, weight = null, seen = null, stack = null;

function readFrame(video) {
  const k = LONG_SIDE / Math.max(video.videoWidth, video.videoHeight);
  const w = Math.round(video.videoWidth * k), h = Math.round(video.videoHeight * k);
  if (w !== W || h !== H) {
    W = grab.width = w; H = grab.height = h;
    weight = new Float32Array(w * h); seen = new Uint8Array(w * h); stack = new Int32Array(w * h);
    track.pos = shown.pos = null;
  }
  gctx.drawImage(video, 0, 0, W, H);
  frame = gctx.getImageData(0, 0, W, H).data;
}

/* Groups of touching pixels whose colour lies within tol of the ball colour. */
function findBlobs(ball, tol) {
  const limit = tol * tol, dark = Math.max(60, ball.light * 0.2);
  for (let i = 0, p = 0; i < weight.length; i++, p += 4) {
    const s = frame[p] + frame[p + 1] + frame[p + 2];
    let w = 0;
    if (s > dark) {
      const dr = frame[p] / s - ball.r, dg = frame[p + 1] / s - ball.g, d = dr * dr + dg * dg;
      if (d < limit) w = 1 - d / limit;
    }
    weight[i] = w;
  }
  seen.fill(0);
  const blobs = [];
  for (let i = 0; i < weight.length; i++) {
    if (!weight[i] || seen[i]) continue;
    let top = 0, n = 0, m = 0, sx = 0, sy = 0;
    stack[top++] = i; seen[i] = 1;
    while (top) {
      const j = stack[--top], x = j % W, y = (j - x) / W, w = weight[j];
      n++; m += w; sx += w * x; sy += w * y;
      for (let yy = Math.max(0, y - 1); yy <= Math.min(H - 1, y + 1); yy++)
        for (let xx = Math.max(0, x - 1); xx <= Math.min(W - 1, x + 1); xx++) {
          const q = yy * W + xx;
          if (weight[q] && !seen[q]) { seen[q] = 1; stack[top++] = q; }
        }
    }
    if (n >= 4) blobs.push({ n, m, x: sx / m, y: sy / m });
  }
  return blobs;
}

const REACQUIRE_MS = 400;   // after this long unseen, look everywhere again
const track = { pos: null, vx: 0, vy: 0, at: 0, r: 0, n: 0 };

function follow(ball, tol, now) {
  const blobs = findBlobs(ball, tol);
  const dt = now - track.at, local = track.pos && dt < REACQUIRE_MS;
  const reach = W * (0.05 + 0.0025 * dt);
  const px = local ? track.pos.x + track.vx * Math.min(dt, 80) : 0;
  const py = local ? track.pos.y + track.vy * Math.min(dt, 80) : 0;
  let best = null, bestScore = 0;
  for (const b of blobs) {
    const sizeFit = Math.exp(-(Math.log(b.n / ball.area) ** 2) / 2);
    let score = Math.sqrt(b.m) * sizeFit;
    if (local) {
      const d = Math.hypot(b.x - px, b.y - py);
      if (d > 2 * reach) continue;
      score *= Math.exp(-((d / reach) ** 2) / 2);
    } else if (sizeFit < 0.1) continue;
    if (score > bestScore) { bestScore = score; best = b; }
  }
  if (!best) return false;
  // The stick can split the ball in two: join pieces that lie within one ball width.
  const width = 2 * Math.sqrt(ball.area / Math.PI);
  let m = 0, x = 0, y = 0, n = 0;
  for (const b of blobs) if (b === best || (b.n < 2 * ball.area && Math.hypot(b.x - best.x, b.y - best.y) < width)) {
    m += b.m; x += b.m * b.x; y += b.m * b.y; n += b.n;
  }
  x /= m; y /= m;
  if (local && dt > 0) {
    track.vx = 0.5 * track.vx + 0.5 * (x - track.pos.x) / dt;
    track.vy = 0.5 * track.vy + 0.5 * (y - track.pos.y) / dt;
  } else track.vx = track.vy = 0;
  track.pos = { x, y }; track.at = now; track.n = n; track.r = Math.sqrt(n / Math.PI);
  return true;
}

/* The position that is drawn. Heavy smoothing while the ball is slow, where shaking shows,
   and almost none while it is fast, where lag shows (the "one euro" filter). */
const SMOOTH = { rest: 1.5, perSpeed: 15, speed: 6 };   // cut-offs in Hz; perSpeed is per picture width a second
const COAST_MS = 80;        // through a shorter loss, keep rolling at the last speed
const shown = { pos: null, raw: null, vx: 0, vy: 0, at: 0, seenAt: 0, area: 0 };
function smooth(hit, now) {
  const step = (now - shown.at) / 1000;
  shown.at = now;
  if (!hit) {
    if (shown.pos && now - shown.seenAt <= COAST_MS) {
      shown.pos.x = Math.min(W - 1, Math.max(0, shown.pos.x + shown.vx * step));
      shown.pos.y = Math.min(H - 1, Math.max(0, shown.pos.y + shown.vy * step));
    }
    return;
  }
  let { x, y } = track.pos;
  const dt = Math.max(now - shown.seenAt, 4) / 1000;
  shown.seenAt = now;
  if (!shown.pos || dt > REACQUIRE_MS / 1000) { shown.pos = { x, y }; shown.vx = shown.vy = 0; shown.area = track.n; }
  else {
    // A half-hidden ball has its centre in the wrong place, so lean on where it was heading.
    const trust = Math.min(1, track.n / (0.6 * shown.area));
    x += (1 - trust) * (shown.raw.x + shown.vx * dt - x);
    y += (1 - trust) * (shown.raw.y + shown.vy * dt - y);
    shown.area += 0.1 * (track.n - shown.area);
    const blend = hz => 1 - Math.exp(-2 * Math.PI * hz * dt), a = blend(SMOOTH.speed);
    shown.vx += a * ((x - shown.raw.x) / dt - shown.vx);
    shown.vy += a * ((y - shown.raw.y) / dt - shown.vy);
    const k = blend(SMOOTH.rest + SMOOTH.perSpeed * Math.hypot(shown.vx, shown.vy) / Math.max(W, H));
    shown.pos.x += k * (x - shown.pos.x);
    shown.pos.y += k * (y - shown.pos.y);
  }
  shown.raw = { x, y };
}

/* Learn the ball from a tap. A finger is less precise than the ball is small, so take
   the spot near the tap that differs most from what surrounds it. */
function learnBall(tx, ty) {
  const share = (x, y) => {
    let r = 0, g = 0, b = 0, c = 0;
    for (let yy = Math.max(0, y - 1); yy <= Math.min(H - 1, y + 1); yy++)
      for (let xx = Math.max(0, x - 1); xx <= Math.min(W - 1, x + 1); xx++) {
        const p = (yy * W + xx) * 4; r += frame[p]; g += frame[p + 1]; b += frame[p + 2]; c++;
      }
    const s = r + g + b || 1;
    return { r: r / s, g: g / s, light: s / c, rgb: [r / c, g / c, b / c].map(Math.round), x, y };
  };
  const inside = (x, y) => x >= 0 && y >= 0 && x < W && y < H;
  const median = a => a.sort((p, q) => p - q)[a.length >> 1];
  const ring = [];
  for (let a = 0; a < 48; a++) for (const d of [24, 34]) {
    const x = Math.round(tx + d * Math.cos(a * Math.PI / 24)), y = Math.round(ty + d * Math.sin(a * Math.PI / 24));
    if (inside(x, y)) ring.push(share(x, y));
  }
  const back = { r: median(ring.map(c => c.r)), g: median(ring.map(c => c.g)) };
  let best = null, bestScore = 0;
  for (let y = Math.round(ty) - 10; y <= ty + 10; y++) for (let x = Math.round(tx) - 10; x <= tx + 10; x++) {
    const d = Math.hypot(x - tx, y - ty);
    if (d > 10 || !inside(x, y)) continue;
    const c = share(x, y);
    if (c.light < 90) continue;
    const score = Math.hypot(c.r - back.r, c.g - back.g) * (1 - d / 25);
    if (score > bestScore) { bestScore = score; best = c; }
  }
  if (!best || bestScore < 0.03) return null;
  // Loosest match that neither spills into the floor nor lights up the rest of the room.
  const at = tol => {
    const blobs = findBlobs(best, tol);
    const own = blobs.reduce((a, b) => {
      const d = Math.hypot(b.x - best.x, b.y - best.y); return d < 60 && (!a || d < a.d) ? { d, n: b.n } : a;
    }, null);
    return own && { n: own.n, rest: blobs.reduce((s, b) => s + b.n, 0) - own.n };
  };
  const base = at(0.04) || at(0.06);
  if (!base) return null;
  let tol = 0.04, area = base.n;
  for (let t = 0.1; t > 0.04; t -= 0.01) {
    const f = at(t);
    if (f && f.n < 2.5 * base.n && f.rest < 0.5 * f.n) { tol = t; area = f.n; break; }
  }
  return { ball: { r: best.r, g: best.g, light: best.light, rgb: best.rgb, area }, tol, at: { x: best.x, y: best.y } };
}
