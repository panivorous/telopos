import { connect } from './ws.js';
import { render } from './charts.js';
import { calibrationStale, scalingText } from './geometry.js';

const chartEl = document.getElementById('chart');
const welcomeEl = document.getElementById('welcome');
const offlineEl = document.getElementById('offline');
let state = null;

function deviceSize() {
  const dpr = window.devicePixelRatio || 1;
  return { width: Math.round(window.innerWidth * dpr), height: Math.round(window.innerHeight * dpr), dpr };
}

const client = connect('projector', (s) => {
  state = s;
  reportDisplay();
  draw();
}, (online) => {
  offlineEl.hidden = online;
  if (online) reportDisplay(true);
});

function reportDisplay(force = false) {
  const d = deviceSize();
  if (force || !state || state.display.width !== d.width || state.display.height !== d.height || state.display.dpr !== d.dpr) {
    client.patch({ display: d });
  }
}

function draw() {
  if (!state) return;
  const { width, height, dpr } = deviceSize();
  const svg = qrWanted() ? null : render(state, width, height);
  if (svg === null) {
    chartEl.innerHTML = '';
    welcomeEl.hidden = false;
    drawWelcome();
    return;
  }
  welcomeEl.hidden = true;
  chartEl.innerHTML = svg;
  const el = chartEl.firstElementChild;
  // Geometry is in device pixels; size the SVG in CSS pixels so that one
  // SVG unit is one device pixel.
  el.style.width = `${width / dpr}px`;
  el.style.height = `${height / dpr}px`;
}

function drawWelcome() {
  document.getElementById('url').textContent = state.controllerURL;
  document.getElementById('status').textContent = state.controllers > 0
    ? 'Phone connected'
    : 'Waiting for a phone';
  const warnings = [];
  if (calibrationStale(state)) warnings.push(`Display scaling changed from ${scalingText(state.setup.dpr)} to ${scalingText(state.display.dpr)} since calibration: check the card match again.`);
  if (window.innerWidth < screen.width - 2 || window.innerHeight < screen.height - 2) warnings.push('Not full screen: press F11 or start the browser in kiosk mode.');
  document.getElementById('warnings').innerHTML = warnings.map((w) => `<li>${w}</li>`).join('');
  // Refresh the QR code in case the server address changed.
  const qr = document.getElementById('qr');
  if (qr.dataset.url !== state.controllerURL) {
    qr.dataset.url = state.controllerURL;
    qr.src = `/qr.svg?u=${encodeURIComponent(state.controllerURL)}`;
  }
}

// Zoom or a move to another monitor changes devicePixelRatio; watch for it
// even when the window size in CSS pixels stays the same.
function watchDPR() {
  const mq = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
  mq.addEventListener('change', () => { reportDisplay(); draw(); watchDPR(); }, { once: true });
}
watchDPR();

let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { reportDisplay(); draw(); }, 100);
});
// The QR code also shows whenever no phone has been connected for a few
// seconds (long enough to ride over a phone reloading the page), and Q
// shows it on demand, for another phone to join.
const NO_CONTROLLER_GRACE_MS = 5000;
// No phone since the page loaded: the code shows at once. The grace only
// applies to a phone that was connected and dropped.
let lostAt = -Infinity;
function qrWanted() {
  if (state.controllers > 0) { lostAt = null; return false; }
  if (lostAt === null) { lostAt = Date.now(); setTimeout(draw, NO_CONTROLLER_GRACE_MS + 50); }
  return Date.now() - lostAt >= NO_CONTROLLER_GRACE_MS;
}
document.addEventListener('keydown', (e) => {
  if ((e.key === 'q' || e.key === 'Q') && !e.ctrlKey && !e.metaKey && !e.altKey && state) client.patch({ view: 'welcome' });
});

document.addEventListener('dblclick', () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen().catch(() => {});
});
