/* Small Supabase Realtime (Phoenix) client: one public broadcast channel per board room.
   Ephemeral messages only (ops, cursors, presence). Saved data goes through REST. */

import { SUPABASE_URL, SUPABASE_KEY } from '../auth.js?v=13';

export function createRoom({ roomKey, userId, onEvent, onStatus }) {
  let ws = null;
  let joined = false;
  let closed = false;
  let ref = 0;
  let joinRef = '1';
  let hbTimer = null;
  let retryTimer = null;
  let attempts = 0;
  let status = 'connecting';
  const queue = [];
  const topic = `realtime:wb_${roomKey}`;

  function setStatus(next) {
    if (status === next) return;
    status = next;
    try {
      if (onStatus) onStatus(next);
    } catch (err) {
      console.error(err);
    }
  }

  function sendRaw(msg) {
    try {
      if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
    } catch {
      /* socket is closing */
    }
  }

  function startHeartbeat() {
    clearInterval(hbTimer);
    hbTimer = setInterval(() => {
      sendRaw({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: String(++ref), join_ref: null });
    }, 20000);
  }

  function scheduleRetry() {
    if (closed || retryTimer) return;
    attempts += 1;
    setStatus('offline');
    const delay = Math.min(10000, 700 * attempts);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect();
    }, delay);
  }

  function connect() {
    if (closed) return;
    setStatus(attempts ? 'reconnecting' : 'connecting');
    const url = `${SUPABASE_URL.replace(/^https:/, 'wss:')}/realtime/v1/websocket?apikey=${encodeURIComponent(SUPABASE_KEY)}&vsn=1.0.0`;
    try {
      ws = new WebSocket(url);
    } catch {
      scheduleRetry();
      return;
    }
    ws.onopen = () => {
      joinRef = String(++ref);
      sendRaw({
        topic,
        event: 'phx_join',
        payload: { config: { broadcast: { ack: false, self: false }, presence: { key: userId } } },
        ref: joinRef,
        join_ref: joinRef,
      });
    };
    ws.onmessage = (e) => {
      let msg = null;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      if (!msg) return;
      if (msg.event === 'phx_reply' && msg.ref === joinRef && msg.topic === topic) {
        if (msg.payload && msg.payload.status === 'ok') {
          joined = true;
          attempts = 0;
          startHeartbeat();
          while (queue.length) {
            const item = queue.shift();
            sendRaw({
              topic,
              event: 'broadcast',
              payload: { type: 'broadcast', event: item.event, payload: item.payload },
              ref: String(++ref),
              join_ref: joinRef,
            });
          }
          setStatus('online');
        } else {
          joined = false;
          scheduleRetry();
        }
        return;
      }
      if (msg.event === 'broadcast') {
        const p = msg.payload || {};
        const name = p.event || '';
        const data = p.payload !== undefined ? p.payload : p;
        if (name) {
          try {
            if (onEvent) onEvent(name, data);
          } catch (err) {
            console.error('Realtime message failed', err);
          }
        }
        return;
      }
      if (msg.event === 'phx_error' || msg.event === 'phx_close') {
        joined = false;
        setStatus('reconnecting');
      }
    };
    ws.onclose = () => {
      joined = false;
      clearInterval(hbTimer);
      if (!closed) scheduleRetry();
    };
    ws.onerror = () => {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    };
  }

  function send(event, payload) {
    if (!joined || !ws || ws.readyState !== 1) {
      if (event !== 'cursor' && event !== 'live') {
        queue.push({ event, payload });
        if (queue.length > 40) queue.shift();
      }
      return false;
    }
    sendRaw({
      topic,
      event: 'broadcast',
      payload: { type: 'broadcast', event, payload },
      ref: String(++ref),
      join_ref: joinRef,
    });
    return true;
  }

  connect();

  return {
    send,
    close() {
      closed = true;
      clearInterval(hbTimer);
      clearTimeout(retryTimer);
      if (ws) {
        try {
          ws.onclose = null;
          ws.close();
        } catch {
          /* ignore */
        }
      }
    },
    get status() {
      return status;
    },
  };
}
