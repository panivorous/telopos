// Records docs/walkthrough.webp: the projector (4:3) and the controller
// (9:16) side by side in one page, driven by real mouse input over the
// Chrome DevTools protocol, so the animation shows the real pages.
//   go build -o telopos . && node docs/walkthrough.mjs
// Needs google-chrome and ffmpeg. The stage page and the two pages must
// share an origin for the hit-testing helpers, so a small proxy serves the
// stage and forwards everything else, WebSocket included, to the server.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const SRV = 8097, STAGE = 8098, CDP = 9337;
// 0.25 mm per pixel at 5 m puts 0.63 to 2.0 on the last page of chart mode.
const RECT_START = 300, RECT_END = 342, LAST_PAGE = 7;
const CHART_MS = 3000; // every chart is on screen for the same time
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'telopos-walk-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.writeFileSync(`${tmp}/cal.json`, JSON.stringify({ rectWidthPx: RECT_START, distanceMm: 5000, dpr: 1, brightnessNote: '' }));
// A documentation address in the QR code rather than this machine's.
const srv = spawn('./telopos', ['-addr', `:${SRV}`, '-calibration', `${tmp}/cal.json`, '-url', 'http://192.0.2.10:8080/c'], { stdio: 'ignore' });

const STAGE_HTML = `<!doctype html><meta charset="utf-8"><style>
body { margin: 0; width: 1240px; height: 680px; background: #1f1f23; font: 500 22px/1 system-ui, sans-serif; color: #e6e1e5; overflow: hidden; }
.bezel { position: absolute; top: 28px; background: #000; padding: 10px; }
#pc { left: 40px; border-radius: 8px; }
#ph { left: 868px; border-radius: 8px; }
.view { position: relative; overflow: hidden; }
#pc .view { width: 768px; height: 576px; }
/* A square-cornered phone screen, so no corner of the page is clipped. */
#ph .view { width: 324px; height: 576px; background: #111; }
iframe { border: 0; transform-origin: 0 0; position: absolute; left: 0; top: 0; }
#proj { width: 1024px; height: 768px; transform: scale(0.75); }
#phone { width: 412px; height: 732px; transform: scale(${576 / 732}); visibility: hidden; }
#cam { position: absolute; inset: 0; display: grid; place-items: center; background: #2a2a2e; transition: opacity 0.3s; }
#cam img { width: 150px; height: 150px; transform: rotate(-6deg); filter: brightness(0.85); }
#cam .vf { position: absolute; width: 190px; height: 190px; border: 3px solid #fff; border-radius: 18px;
  -webkit-mask: conic-gradient(#000 0 0) top left / 40px 40px no-repeat, conic-gradient(#000 0 0) top right / 40px 40px no-repeat,
  conic-gradient(#000 0 0) bottom left / 40px 40px no-repeat, conic-gradient(#000 0 0) bottom right / 40px 40px no-repeat; }
#cap { position: absolute; left: 0; right: 0; bottom: 20px; text-align: center; transition: opacity 0.25s; }
#dot { position: absolute; width: 34px; height: 34px; margin: -17px 0 0 -17px; border-radius: 50%; background: rgba(120,120,120,0.45);
  border: 2px solid rgba(255,255,255,0.7); pointer-events: none; opacity: 0; transition: opacity 0.15s, transform 0.1s; }
#dot.down { transform: scale(0.8); background: rgba(90,90,90,0.65); }
</style>
<div class="bezel" id="pc"><div class="view"><iframe id="proj" src="/"></iframe></div></div>
<div class="bezel" id="ph"><div class="view"><iframe id="phone"></iframe><div id="cam"><img src="/qr.svg"><div class="vf"></div></div></div></div>
<div id="cap"></div><div id="dot"></div>
<script>
window.at = (sel) => {
  const f = document.getElementById('phone'), el = f.contentDocument.querySelector(sel);
  const r = el.getBoundingClientRect(), fr = f.getBoundingClientRect(), s = fr.width / f.offsetWidth;
  return { x: fr.left + (r.left + r.width / 2) * s, y: fr.top + (r.top + r.height / 2) * s, l: fr.left + r.left * s, w: r.width * s };
};
window.caption = (t) => { const c = document.getElementById('cap'); c.style.opacity = 0; setTimeout(() => { c.textContent = t; c.style.opacity = 1; }, 250); };
window.dot = (x, y, show, down) => { const d = document.getElementById('dot'); d.style.left = x + 'px'; d.style.top = y + 'px'; d.style.opacity = show ? 1 : 0; d.classList.toggle('down', !!down); };
// The phone appears in the frame where the projector switches to the
// calibration screen, as both follow the same session update.
window.scanned = () => {
  const p = document.getElementById('phone'), proj = document.getElementById('proj');
  p.src = '/c#/settings/calibrate';
  const wait = () => {
    if (!proj.contentDocument.body.innerHTML.includes('ID-1')) { requestAnimationFrame(wait); return; }
    p.style.visibility = 'visible';
    const c = document.getElementById('cam'); c.style.transition = 'none'; c.style.opacity = 0; c.style.pointerEvents = 'none';
  };
  wait();
};
</script>`;

const proxy = http.createServer((req, res) => {
  if (req.url === '/stage') { res.setHeader('content-type', 'text/html'); res.end(STAGE_HTML); return; }
  const up = http.request({ port: SRV, path: req.url, method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
  req.pipe(up);
});
proxy.on('upgrade', (req, sock, head) => {
  const up = net.connect(SRV, 'localhost', () => {
    up.write(`${req.method} ${req.url} HTTP/1.1\r\n` + Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n\r\n');
    up.write(head); up.pipe(sock); sock.pipe(up);
  });
  up.on('error', () => sock.destroy()); sock.on('error', () => up.destroy());
});
proxy.listen(STAGE);
await sleep(800);

// Chart mode on the page with 1.0, set before the phone appears.
await new Promise((resolve) => {
  const ws = new WebSocket(`ws://localhost:${SRV}/ws?role=controller&id=walkthrough-setup`);
  let sent = false;
  ws.onmessage = () => {
    if (sent) { ws.close(); resolve(); return; }
    sent = true;
    ws.send(JSON.stringify({ type: 'patch', patch: { view: 'welcome', acuity: { mode: 'chart', page: LAST_PAGE } } }));
  };
});
await sleep(500);

const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', `--remote-debugging-port=${CDP}`, `--user-data-dir=${tmp}/chrome`, '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
await sleep(2000);
const t = await (await fetch(`http://localhost:${CDP}/json/new?about:blank`, { method: 'PUT' })).json();
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const pend = new Map(), frames = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (pend.has(m.id)) { pend.get(m.id)(m.result || m.error); pend.delete(m.id); }
  if (m.method === 'Page.screencastFrame') {
    frames.push({ data: m.params.data, t: m.params.metadata.timestamp, arrived: Date.now() / 1000 });
    ws.send(JSON.stringify({ id: ++id, method: 'Page.screencastFrameAck', params: { sessionId: m.params.sessionId } }));
  }
};
const send = (method, params = {}) => new Promise((r) => { pend.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (x) => (await send('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true })).result.value;
await send('Emulation.setDeviceMetricsOverride', { width: 1240, height: 680, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: `http://localhost:${STAGE}/stage` });
await sleep(2500);

const mouse = (type, x, y) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
async function tap(sel, hold = 120) {
  const { x, y } = await ev(`at(${JSON.stringify(sel)})`);
  await ev(`dot(${x}, ${y}, true)`); await sleep(250);
  await ev(`dot(${x}, ${y}, true, true)`); await mouse('mousePressed', x, y); await sleep(hold);
  await mouse('mouseReleased', x, y); await ev(`dot(${x}, ${y}, true)`); await sleep(150);
  await ev(`dot(${x}, ${y}, false)`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
}
const rect = () => ev(`Number(document.getElementById('phone').contentDocument.getElementById('c-width').value)`);

await send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
await ev(`caption('The PC shows a QR code')`); await sleep(2200);
await ev(`caption('The phone scans it and becomes the controller')`); await sleep(1200);
await ev('scanned()'); await sleep(2800);

await ev(`caption('Match the rectangle to an ID-1 card')`); await sleep(800);
{
  const s = await ev(`(() => { const i = document.getElementById('phone').contentDocument.getElementById('c-width'); const r = at('#c-width'); return { ...r, min: +i.min, max: +i.max, v: +i.value }; })()`);
  // The thumb's centre runs from half a thumb in from each end.
  const xOf = (v) => s.l + 8 + (s.w - 16) * (v - s.min) / (s.max - s.min);
  const from = xOf(s.v), to = xOf(RECT_END);
  await ev(`dot(${from}, ${s.y}, true)`); await sleep(250);
  await ev(`dot(${from}, ${s.y}, true, true)`); await mouse('mousePressed', from, s.y);
  // Let go a few pixels short; the plus button does the rest.
  let x = from;
  for (let k = 1; k <= 20 && (await rect()) < RECT_END - 4; k++) {
    x = from + (to - from) * k / 20;
    await mouse('mouseMoved', x, s.y); await ev(`dot(${x}, ${s.y}, true, true)`); await sleep(45);
  }
  await mouse('mouseReleased', x, s.y); await ev(`dot(${x}, ${s.y}, false)`); await sleep(600);
}
for (let n = 0; n < 14; n++) {
  const v = await rect();
  if (v === RECT_END) break;
  await tap(v < RECT_END ? '[data-nudge="1"]' : '[data-nudge="-1"]'); await sleep(200);
}
await sleep(1200);

await ev(`caption('Charts')`); await tap('#w-charts'); await sleep(2000);
await ev(`caption('Landolt C, ISO 8596')`); await tap('#chart-list [data-chart="acuity"]'); await sleep(CHART_MS);
await ev(`caption('Duochrome')`); await tap('.navbar .dest[data-view="duochrome"]'); await sleep(CHART_MS);
await ev(`caption('Dots for the Jackson cross-cylinder')`); await tap('.navbar .dest[data-view="jcc"]'); await sleep(CHART_MS);
await ev(`caption('Astigmatic clock dial')`); await tap('.navbar .dest[data-view="dial"]'); await sleep(CHART_MS);
// The other charts also stay up while the next tap's finger comes down.
await sleep(400);
const end = Date.now() / 1000;
await send('Page.stopScreencast');
const finalRect = await rect();
chrome.kill(); srv.kill(); proxy.close();

// Screencast frames arrive only when the page repaints: each is held until
// the next one.
const dir = `${tmp}/frames`;
fs.mkdirSync(dir);
let list = '', total = 0;
frames.forEach((f, i) => {
  fs.writeFileSync(`${dir}/${i}.png`, Buffer.from(f.data, 'base64'));
  // The frame timestamps are on the browser's clock, so the last frame is
  // held until the end measured on ours, from when it arrived.
  const held = i + 1 < frames.length ? frames[i + 1].t - f.t : end - f.arrived;
  const dur = Math.max(0.01, held);
  total += dur;
  list += `file '${dir}/${i}.png'\nduration ${dur.toFixed(3)}\n`;
});
// The concat demuxer needs the last file listed twice for its duration to
// count, and the output is cut at the total so it isn't held any longer.
list += `file '${dir}/${frames.length - 1}.png'\n`;
fs.writeFileSync(`${tmp}/list.txt`, list);
const out = path.resolve('docs/walkthrough.webp');
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', `${tmp}/list.txt`,
  '-vf', 'fps=12,scale=992:-1:flags=lanczos', '-t', total.toFixed(3), '-c:v', 'libwebp_anim', '-lossless', '1', '-compression_level', '6', '-loop', '0', out]);
console.log(`${frames.length} frames, rectangle ${finalRect} px, ${(fs.statSync(out).size / 1e6).toFixed(2)} MB`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(0);
