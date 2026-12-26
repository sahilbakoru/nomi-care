// In-memory pub/sub.
// Two kinds of subscribers:
//   1. SSE clients (browser) via subscribe(topic, res)  -> written as "data: <json>\n\n"
//   2. In-process listeners via onEvent(topic, fn)      -> used by the batch runner (real calls)
//
// Topics used by Nomi Care:
//   call:<callId>   -> transcript / tool / answer / red_flag / escalation / end
//   batch:<batchId> -> batch_started / batch_row / batch_progress / batch_done

const sseClients = new Map(); // topic -> Set<res>
const listeners = new Map(); // topic -> Set<fn>

const PING_INTERVAL_MS = 15000;

export function subscribe(topic, res) {
  if (!sseClients.has(topic)) sseClients.set(topic, new Set());
  sseClients.get(topic).add(res);

  const ping = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      /* client already gone, cleanup runs on close */
    }
  }, PING_INTERVAL_MS);

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearInterval(ping);
    const set = sseClients.get(topic);
    if (!set) return;
    set.delete(res);
    if (set.size === 0) sseClients.delete(topic);
  };

  res.on('close', cleanup);
  res.on('error', cleanup);
  return cleanup;
}

export function emit(topic, event) {
  for (const fn of [...(listeners.get(topic) || [])]) {
    try {
      fn(event);
    } catch (err) {
      console.error('[eventBus] listener error:', err.message);
    }
  }

  const set = sseClients.get(topic);
  if (!set || set.size === 0) return;

  const line = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of [...set]) {
    try {
      res.write(line);
    } catch {
      set.delete(res);
    }
  }
}

export function onEvent(topic, handler) {
  if (!listeners.has(topic)) listeners.set(topic, new Set());
  listeners.get(topic).add(handler);
  return () => {
    const set = listeners.get(topic);
    if (!set) return;
    set.delete(handler);
    if (set.size === 0) listeners.delete(topic);
  };
}

// Resolves with the first event matching `predicate`, or null on timeout.
export function waitForEvent(topic, predicate = () => true, timeoutMs = 180000) {
  return new Promise((resolve) => {
    let off = null;
    const timer = setTimeout(() => {
      if (off) off();
      resolve(null);
    }, timeoutMs);

    off = onEvent(topic, (event) => {
      let matches = false;
      try {
        matches = predicate(event);
      } catch {
        matches = false;
      }
      if (!matches) return;
      clearTimeout(timer);
      off();
      resolve(event);
    });
  });
}

export function subscriberCount(topic) {
  return (sseClients.get(topic)?.size || 0) + (listeners.get(topic)?.size || 0);
}
