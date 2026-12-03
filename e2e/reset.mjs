// Browser check of every reset button: for each size slider, the green
// level and the distance, change the value by touch (or input), tap reset,
// and check that the control, its value label and the button come back to
// the default. Needs google-chrome and a built ./telopos:
//   go build -o telopos . && node e2e/reset.mjs [dark]
// It runs its own server on :8096 with a scratch calibration file.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const scheme = process.argv[2];
const S = fs.mkdtempSync(path.join(os.tmpdir(), 'telopos-e2e-'));
fs.writeFileSync(path.join(S, 'cal_probe.json'), JSON.stringify({ rectWidthPx: 1029, distanceMm: 5000, dpr: 2, brightnessNote: '' }));
let failed = 0;
const check = (name, r) => {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const ok = same(r.before, r.after) && r.before.reset.disabled && !r.moved.reset.disabled && r.after.reset.disabled && !same(r.before, r.moved) && r.after.reset.visible;
  if (!ok) failed++;
  console.log(ok ? 'ok  ' : 'FAIL', name, JSON.stringify(r));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const srv = spawn('./telopos', ['-addr', ':8096', '-calibration', `${S}/cal_probe.json`], { stdio: 'ignore' });
await sleep(700);
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--remote-debugging-port=9336', '--user-data-dir=' + S + '/chrome', 'about:blank'], { stdio: 'ignore' });
await sleep(2000);
async function tab(url) {
  const t = await (await fetch(`http://localhost:9336/json/new?${url}`, { method: 'PUT' })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  let id = 0; const pend = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (pend.has(m.id)) { pend.get(m.id)(m.result || m.error); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise((r) => { pend.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  return { send, ev: async (x) => (await send('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true })).result.value };
}
const proj = await tab('about:blank');
await proj.send('Emulation.setDeviceMetricsOverride', { width: 1728, height: 1080, deviceScaleFactor: 2, mobile: false });
await proj.send('Page.navigate', { url: 'http://localhost:8096/' }); await sleep(1500);
const p = await tab('about:blank');
await p.send('Emulation.setDeviceMetricsOverride', { width: 412, height: 760, deviceScaleFactor: 2, mobile: true });
await p.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
if (scheme === 'dark') await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
await p.send('Page.bringToFront');
await p.send('Page.navigate', { url: 'http://localhost:8096/c#/charts' }); await sleep(1500);
const touch = async (type, x, y) => p.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
const tap = async (sel) => { const r = await p.ev(`(() => { const b = document.querySelector('${sel}').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()`); await touch('touchStart', ...r); await sleep(50); await touch('touchEnd'); };
const read = (id) => p.ev(`(() => { const el = document.getElementById('${id}'); const r = el.querySelector('.reset');
  return { out: el.querySelector('output')?.textContent, val: el.querySelector('input')?.value, reset: r ? { disabled: r.disabled, visible: !!r.offsetParent } : null }; })()`);
for (const [view, id] of [['duochrome', 'd-size'], ['dial', 'g-size'], ['jcc', 'j-size']]) {
  await p.ev(`location.hash = '#/charts/${{ duochrome: 'duochrome', dial: 'dial', jcc: 'dots' }[view]}'`); await sleep(600);
  const before = await read(id);
  const [bx, by, bw, n] = await p.ev(`(() => { const i = document.querySelector('#${id} input'); const b = i.getBoundingClientRect(); return [b.x, b.y + b.height / 2, b.width, Number(i.max)]; })()`);
  const at = (v) => bx + 10 + (bw - 20) * v / Math.max(1, n);
  const v = Number(before.val);
  await touch('touchStart', at(v), by); for (let k = 1; k <= 5; k++) { await touch('touchMove', at(v) + (at(v > 0 ? v - 1 : v + 1) - at(v)) * k / 5, by); await sleep(30); }
  await touch('touchEnd'); await sleep(300);
  const moved = await read(id);
  await tap(`#${id} .reset`); await sleep(1500);
  const after = await read(id);
  check(view, { before, moved, after });
}
// Green level and distance: change, tap reset, check.
for (const [hash, id, setv] of [['#/settings/colour', 'd-green', 'i.value = Number(i.value) - 20; i.dispatchEvent(new Event("input", { bubbles: true })); i.dispatchEvent(new Event("change", { bubbles: true }));'],
  ['#/settings/calibrate', 'c-dist', 'i.value = "3"; i.dispatchEvent(new Event("input", { bubbles: true })); i.dispatchEvent(new Event("change", { bubbles: true })); i.blur();']]) {
  await p.ev(`location.hash = '${hash}'`); await sleep(600);
  const rd = () => p.ev(`(() => { const i = document.getElementById('${id}'); const r = i.closest('.with-reset').querySelector('.reset'); const lab = document.getElementById('${id}-val'); return { val: i.value, label: lab ? lab.textContent : null, reset: { disabled: r.disabled, visible: !!r.offsetParent } }; })()`);
  const before = await rd();
  await p.ev(`(() => { const i = document.getElementById('${id}'); ${setv} })()`); await sleep(500);
  const moved = await rd();
  await tap(`#${id} ~ .reset`); await sleep(1000);
  const after = await rd();
  check(id, { before, moved, after });
}
chrome.kill(); srv.kill(); try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {} process.exit(failed ? 1 : 0);
