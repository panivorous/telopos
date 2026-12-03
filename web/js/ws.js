// Reconnecting WebSocket client for the session.
//
// A phone's connection can die silently: the screen locks, Wi-Fi power
// saving drops it, or the browser freezes the tab. The socket then still
// says OPEN and a tap goes into it with no answer until TCP gives up,
// which can take minutes. So the page keeps its own heartbeat: every
// message it sends (a patch, or a ping every few seconds while visible)
// must be answered within ANSWER_MS, else the socket is dropped and a new
// one opened at once, and the latest patch is sent again on it. Coming
// back to the page, or the network coming back, checks the connection
// straight away.

const ANSWER_MS = 1500;
const PING_MS = 5000;

// Only one controller at a time: the newest takes over, and the server
// closes the previous one with TAKEN_OVER. That page then stays
// disconnected until takeOver(). Each browser keeps an ID, so a phone that
// comes back after sleeping simply resumes.
export const TAKEN_OVER = 4001;

function clientID() {
  let id = null;
  try { id = localStorage.getItem('telopos.id'); } catch {}
  if (!id) {
    id = Math.random().toString(36).slice(2) + Date.now().toString(36);
    try { localStorage.setItem('telopos.id', id); } catch {}
  }
  return id;
}

export function connect(role, onState, onStatus = () => {}, onTakenOver = () => {}) {
  const id = clientID();
  let ws = null;
  let parked = false; // another controller took over
  let delay = 250;
  let pending = null; // the latest patch not yet answered by a state
  let build = null;
  let watchdog = null;
  let retry = null;

  function fresh() {
    clearTimeout(retry);
    if (parked) return;
    if (ws) { ws.onclose = ws.onmessage = ws.onerror = null; try { ws.close(); } catch {} }
    open();
  }

  function expectAnswer() {
    if (watchdog) return;
    watchdog = setTimeout(() => { watchdog = null; onStatus(false); fresh(); }, ANSWER_MS);
  }

  function send(m) {
    if (ws && ws.readyState === WebSocket.OPEN) { ws.send(m); expectAnswer(); return true; }
    return false;
  }

  function open() {
    clearTimeout(watchdog); watchdog = null;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const sock = new WebSocket(`${proto}//${location.host}/ws?role=${role}&id=${encodeURIComponent(id)}`);
    ws = sock;
    // A connection attempt that hangs (no network yet) is retried.
    setTimeout(() => { if (ws === sock && sock.readyState === WebSocket.CONNECTING) fresh(); }, 3000);
    sock.onopen = () => {
      delay = 250;
      onStatus(true);
      if (pending) send(pending);
    };
    sock.onmessage = (e) => {
      clearTimeout(watchdog); watchdog = null;
      const msg = JSON.parse(e.data);
      if (msg.type !== 'state') return;
      pending = null;
      // The server was restarted with new pages: load them.
      if (build && msg.state.build && msg.state.build !== build) { location.reload(); return; }
      build = build || msg.state.build;
      onState(msg.state);
    };
    sock.onclose = (e) => {
      if (ws !== sock) return;
      onStatus(false);
      clearTimeout(watchdog); watchdog = null;
      if (e.code === TAKEN_OVER) { parked = true; pending = null; onTakenOver(); return; }
      retry = setTimeout(open, delay);
      delay = Math.min(delay * 2, 2000);
    };
    sock.onerror = () => sock.close();
  }
  open();

  const check = () => {
    if (document.visibilityState !== 'visible' || parked) return;
    if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) { delay = 250; fresh(); return; }
    send('{"type":"ping"}');
  };
  setInterval(check, PING_MS);
  document.addEventListener('visibilitychange', check);
  window.addEventListener('online', check);
  window.addEventListener('pageshow', check);

  return {
    takeOver() { parked = false; delay = 250; fresh(); },
    patch(p) {
      if (parked) return;
      pending = JSON.stringify({ type: 'patch', patch: p });
      send(pending); // if not open, it goes out when the socket opens
    },
  };
}
