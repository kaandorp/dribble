'use strict';
/* Opens a camera and calls back on every frame. Shared by the tracking test and the games. */
let video = null, stream = null;

/* iOS names cameras in the phone's language; English and Dutch are recognised. */
const lens = label => ({
  front: /front|voor|facetime/i.test(label),
  back: /back|rear|achter/i.test(label),
  combined: /dual|triple|dubbel|drie/i.test(label),
  ultra: /ultra/i.test(label),
  tele: /tele/i.test(label),
  virtual: /desk view|bureau/i.test(label)
});
const lensRank = label => {
  const l = lens(label);
  return (l.back ? 0 : 10) + (l.virtual ? 6 : l.combined ? 5 : l.tele ? 3 : l.ultra ? 1 : 0);
};

async function openStream(pick, rate) {
  const size = { width: { ideal: 1280 }, height: { ideal: 720 } };
  const attempts = rate === 60
    ? [{ ...size, frameRate: { min: 50, ideal: 60 } }, { ...size, frameRate: { ideal: 60 } }]
    : [{ ...size, frameRate: { ideal: 30, max: 30 } }, size];
  let last;
  for (const a of attempts) {
    try { return await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...a, ...pick } }); }
    catch (e) { last = e; if (e.name !== 'OverconstrainedError') throw e; }
  }
  throw last;
}
const stopStream = () => { stream?.getTracks().forEach(t => t.stop()); stream = null; };

/* Opens deviceId, or else the camera named knownLabel, or else the main back camera.
   Fills the select menu with all cameras and puts the picture at the start of holder. */
async function openCamera({ deviceId, knownLabel, rate, menu, holder, onFrame }) {
  if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error(), { name: 'NoCameraApi' });
  stopStream();
  stream = await openStream(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: 'environment' } }, rate);
  // Names are only given after permission, so the first pick may need correcting.
  const cams = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput')
    .sort((a, b) => lensRank(a.label) - lensRank(b.label));
  const current = () => stream.getVideoTracks()[0].getSettings().deviceId;
  if (!deviceId) {
    const known = cams.find(c => c.label && c.label === knownLabel);
    const back = cams.find(c => { const l = lens(c.label); return l.back && !l.combined && !l.virtual; });
    const want = known || back;
    if (want && want.deviceId !== current()) {
      stopStream();
      stream = await openStream({ deviceId: { exact: want.deviceId } }, rate);
    }
  }
  menu.replaceChildren(...cams.map((c, i) => {
    const l = lens(c.label), name = c.label || 'Camera ' + (i + 1);
    const option = new Option(l.combined ? name + ' (switches lenses)' : name, c.deviceId);
    option.dataset.label = c.label;
    return option;
  }));
  menu.value = current();
  await attach(holder, onFrame);
}

/* A fresh video element per stream: iOS 27 draws a second stream in a reused one at the wrong size. */
async function attach(holder, onFrame) {
  video?.remove();
  const v = video = document.createElement('video');
  v.muted = v.playsInline = v.autoplay = true;
  v.setAttribute('playsinline', '');
  v.srcObject = stream;
  holder.prepend(v);
  await v.play();
  if (v.requestVideoFrameCallback) {
    const tick = (now, meta) => { if (v !== video) return; v.requestVideoFrameCallback(tick); onFrame(now, meta); };
    v.requestVideoFrameCallback(tick);
  } else {
    let t = -1;
    const tick = now => { if (v !== video) return; requestAnimationFrame(tick); if (v.currentTime !== t) { t = v.currentTime; onFrame(now, {}); } };
    requestAnimationFrame(tick);
  }
}

function cameraErrorText(e) {
  return {
    NotAllowedError: 'The camera is blocked here. Allow it when asked and press Start again. In the Claude app it cannot work: open this page in Safari.',
    NotFoundError: 'No camera was found on this device.',
    NotReadableError: 'Another app is using the camera. Close it and press Start again.',
    OverconstrainedError: 'That camera cannot run at these settings. Press Start to go back to the main camera.',
    NoCameraApi: 'This browser gives no camera access here. The page has to be opened over https.'
  }[e.name] || 'The camera did not start (' + (e.message || e.name) + ').';
}

let wakeLock = null;
async function keepAwake() { try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {} }
/* After the phone was locked or the page was in the background. */
function resumeCamera(reopen) {
  if (document.hidden || !stream) return;
  keepAwake();
  if (stream.getVideoTracks()[0].readyState === 'ended') reopen();
  else video.play().catch(() => {});
}
