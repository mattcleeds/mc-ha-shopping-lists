/**
 * MC Shopping Lists - Standalone Offline-First PWA Bootstrap
 * Connects directly to the same-origin Home Assistant instance (e.g. Nabu Casa)
 * via Home Assistant OAuth2 (IndieAuth) or Long-Lived Access Token and bridges
 * WebSocket calls & live subscriptions into <mc-shopping-lists-panel>.
 */

import "./mc-shopping-lists-panel.js";

const APP_VERSION = "1.1.0";
const AUTH_STORAGE_KEY = "mc_shopping_lists_pwa_auth_v1";
const OAUTH_STATE_KEY = "mc_shopping_lists_oauth_state_v1";
const WS_CALL_TIMEOUT_MS = 6000;
const WS_PING_INTERVAL_MS = 25000;
const WS_PONG_TIMEOUT_MS = 8000;

function isStandaloneMode() {
  return (
    window.matchMedia?.("(display-mode: standalone)")?.matches ||
    window.navigator.standalone === true
  );
}

function getClientId() {
  return `${window.location.origin}/`;
}

function getRedirectUri() {
  return `${window.location.origin}${window.location.pathname}`;
}

function loadAuth() {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    if (parsed.mode === "oauth" && parsed.refresh_token) return parsed;
    if (parsed.mode === "token" && parsed.access_token) return parsed;
    return null;
  } catch (_) {
    return null;
  }
}

function saveAuth(auth) {
  try {
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(auth));
  } catch (_) {
    // Ignore storage quota errors
  }
}

function clearAuth() {
  try {
    localStorage.removeItem(AUTH_STORAGE_KEY);
  } catch (_) {
    // Ignore
  }
}

function randomHex(byteLen = 16) {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function startOAuthLogin() {
  const state = randomHex(16);
  try {
    sessionStorage.setItem(OAUTH_STATE_KEY, state);
  } catch (_) {
    // Fallback if sessionStorage unavailable
  }
  const params = new URLSearchParams({
    client_id: getClientId(),
    redirect_uri: getRedirectUri(),
    response_type: "code",
    state,
  });
  window.location.assign(`${window.location.origin}/auth/authorize?${params.toString()}`);
}

async function handleOAuthCallbackIfPresent() {
  const params = new URLSearchParams(window.location.search);
  const code = params.get("code");
  const returnedState = params.get("state");
  if (!code) return { handled: false };

  // Strip code/state from URL bar immediately so it never lingers in history.
  window.history.replaceState({}, document.title, window.location.pathname);

  let expectedState = null;
  try {
    expectedState = sessionStorage.getItem(OAUTH_STATE_KEY);
    sessionStorage.removeItem(OAUTH_STATE_KEY);
  } catch (_) {
    // Ignore
  }

  if (expectedState && returnedState !== expectedState) {
    return {
      handled: true,
      error: "Sign-in state mismatch. Please try signing in again.",
    };
  }

  const clientId = getClientId();
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    client_id: clientId,
  });

  try {
    const resp = await fetch(`${window.location.origin}/auth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    if (!resp.ok) {
      return {
        handled: true,
        error: `Home Assistant sign-in failed (HTTP ${resp.status}). Please try again.`,
      };
    }
    const data = await resp.json();
    const expiresInSec = Number(data.expires_in) || 1800;
    saveAuth({
      mode: "oauth",
      client_id: clientId,
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: Date.now() + Math.max(60, expiresInSec - 60) * 1000,
    });
    return { handled: true, error: null };
  } catch (_) {
    return {
      handled: true,
      error: "Could not complete sign-in while offline. Please try again with signal.",
    };
  }
}

class AuthRevokedError extends Error {
  constructor(message) {
    super(message);
    this.name = "AuthRevokedError";
  }
}

async function getValidAccessToken() {
  const auth = loadAuth();
  if (!auth) {
    throw new AuthRevokedError("Not signed in");
  }
  if (auth.mode === "token") {
    return auth.access_token;
  }
  if (auth.access_token && auth.expires_at && Date.now() < auth.expires_at) {
    return auth.access_token;
  }

  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: auth.refresh_token,
    client_id: auth.client_id || getClientId(),
  });

  const resp = await fetch(`${window.location.origin}/auth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  if (resp.status === 400 || resp.status === 401 || resp.status === 403) {
    throw new AuthRevokedError("Session expired. Please sign in again.");
  }
  if (!resp.ok) {
    throw new Error(`Token refresh failed (HTTP ${resp.status})`);
  }

  const data = await resp.json();
  const expiresInSec = Number(data.expires_in) || 1800;
  const updated = {
    ...auth,
    access_token: data.access_token,
    expires_at: Date.now() + Math.max(60, expiresInSec - 60) * 1000,
  };
  saveAuth(updated);
  return updated.access_token;
}

async function revokeAndSignOut() {
  const auth = loadAuth();
  if (auth?.mode === "oauth" && auth.refresh_token) {
    try {
      const body = new URLSearchParams({
        action: "revoke",
        token: auth.refresh_token,
      });
      await fetch(`${window.location.origin}/auth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
    } catch (_) {
      // Best-effort revoke; still clear locally even if offline
    }
  }
  clearAuth();
}

/**
 * Lightweight, resilient Home Assistant WebSocket connection bridge matching
 * the `hass.callWS` / `hass.connection.subscribeMessage` contract.
 */
class StandaloneHABridge {
  constructor({ onAuthRevoked }) {
    this._onAuthRevoked = onAuthRevoked;
    this._ws = null;
    this._connected = false;
    this._connecting = false;
    this._closed = false;
    this._nextId = 1;
    this._pending = new Map(); // id -> { resolve, reject, timer }
    this._subs = new Map(); // subKey -> { message, callback, activeMsgId }
    this._eventListeners = new Map(); // event -> Set<fn>
    this._backoffMs = 1500;
    this._reconnectTimer = null;
    this._pingTimer = null;
    this._pongTimer = null;

    this._boundOnline = () => {
      this._backoffMs = 1500;
      this.connectNow();
    };
    this._boundOffline = () => {
      this._forceDisconnect();
    };
    this._boundVisibility = () => {
      if (document.visibilityState === "visible" && !this._connected) {
        this._backoffMs = 1500;
        this.connectNow();
      }
    };

    window.addEventListener("online", this._boundOnline);
    window.addEventListener("offline", this._boundOffline);
    document.addEventListener("visibilitychange", this._boundVisibility);

    this.connection = {
      connected: false,
      addEventListener: (event, fn) => {
        if (!this._eventListeners.has(event)) {
          this._eventListeners.set(event, new Set());
        }
        this._eventListeners.get(event).add(fn);
      },
      removeEventListener: (event, fn) => {
        this._eventListeners.get(event)?.delete(fn);
      },
      subscribeMessage: (callback, message) => this._subscribeMessage(callback, message),
    };

    this.hass = {
      connection: this.connection,
      callWS: (payload) => this._callWS(payload),
    };
  }

  _emit(event) {
    for (const fn of this._eventListeners.get(event) || []) {
      try {
        fn();
      } catch (_) {
        // Ignore listener errors
      }
    }
  }

  start() {
    this._closed = false;
    this.connectNow();
  }

  destroy() {
    this._closed = true;
    window.removeEventListener("online", this._boundOnline);
    window.removeEventListener("offline", this._boundOffline);
    document.removeEventListener("visibilitychange", this._boundVisibility);
    clearTimeout(this._reconnectTimer);
    this._clearHeartbeat();
    this._forceDisconnect();
  }

  connectNow() {
    if (this._closed || this._connected || this._connecting) return;
    if (navigator.onLine === false) {
      this._scheduleReconnect();
      return;
    }
    clearTimeout(this._reconnectTimer);
    this._connectInternal();
  }

  async _connectInternal() {
    this._connecting = true;
    let token;
    try {
      token = await getValidAccessToken();
    } catch (err) {
      this._connecting = false;
      if (err instanceof AuthRevokedError) {
        this._onAuthRevoked?.(err.message);
        return;
      }
      this._scheduleReconnect();
      return;
    }

    if (this._closed) {
      this._connecting = false;
      return;
    }

    const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${wsProto}//${window.location.host}/api/websocket`;

    let ws;
    try {
      ws = new WebSocket(wsUrl);
    } catch (_) {
      this._connecting = false;
      this._scheduleReconnect();
      return;
    }

    this._ws = ws;

    const authTimeout = setTimeout(() => {
      if (!this._connected && this._ws === ws) {
        try {
          ws.close();
        } catch (_) {
          // Ignore
        }
      }
    }, WS_CALL_TIMEOUT_MS);

    ws.onmessage = (evt) => {
      if (this._ws !== ws) return;
      let msg;
      try {
        msg = JSON.parse(evt.data);
      } catch (_) {
        return;
      }

      if (msg.type === "auth_required") {
        ws.send(JSON.stringify({ type: "auth", access_token: token }));
        return;
      }

      if (msg.type === "auth_invalid") {
        clearTimeout(authTimeout);
        this._connecting = false;
        ws.close();
        const auth = loadAuth();
        if (auth?.mode === "oauth") {
          // Force refresh on next retry in case access_token just expired
          saveAuth({ ...auth, expires_at: 0 });
          this._scheduleReconnect();
        } else {
          this._onAuthRevoked?.("Access token rejected by Home Assistant.");
        }
        return;
      }

      if (msg.type === "auth_ok") {
        clearTimeout(authTimeout);
        this._connecting = false;
        this._connected = true;
        this.connection.connected = true;
        this._backoffMs = 1500;
        this._startHeartbeat();
        this._resubscribeAll();
        this._emit("ready");
        return;
      }

      if (msg.type === "pong") {
        clearTimeout(this._pongTimer);
        return;
      }

      if (msg.type === "event") {
        for (const sub of this._subs.values()) {
          if (sub.activeMsgId === msg.id) {
            try {
              sub.callback(msg.event);
            } catch (_) {
              // Ignore callback errors
            }
          }
        }
        return;
      }

      if (msg.type === "result") {
        const pending = this._pending.get(msg.id);
        if (!pending) return;
        clearTimeout(pending.timer);
        this._pending.delete(msg.id);
        if (msg.success) {
          pending.resolve(msg.result);
        } else {
          const err = new Error(msg.error?.message || "WebSocket command failed");
          err.code = msg.error?.code || "unknown_error";
          pending.reject(err);
        }
      }
    };

    ws.onerror = () => {
      // onclose handles cleanup and reconnect
    };

    ws.onclose = () => {
      clearTimeout(authTimeout);
      if (this._ws !== ws) return;
      this._ws = null;
      this._connecting = false;
      const wasConnected = this._connected;
      this._connected = false;
      this.connection.connected = false;
      this._clearHeartbeat();
      this._rejectAllPending("Connection closed");
      for (const sub of this._subs.values()) {
        sub.activeMsgId = null;
      }
      if (wasConnected) {
        this._emit("disconnected");
      }
      if (!this._closed) {
        this._scheduleReconnect();
      }
    };
  }

  _forceDisconnect() {
    this._clearHeartbeat();
    const ws = this._ws;
    this._ws = null;
    this._connecting = false;
    const wasConnected = this._connected;
    this._connected = false;
    this.connection.connected = false;
    this._rejectAllPending("Offline");
    for (const sub of this._subs.values()) {
      sub.activeMsgId = null;
    }
    if (ws) {
      try {
        ws.close();
      } catch (_) {
        // Ignore
      }
    }
    if (wasConnected) {
      this._emit("disconnected");
    }
  }

  _startHeartbeat() {
    this._clearHeartbeat();
    this._pingTimer = setInterval(() => {
      if (!this._connected || !this._ws || this._ws.readyState !== WebSocket.OPEN) {
        return;
      }
      const id = this._nextId++;
      try {
        this._ws.send(JSON.stringify({ id, type: "ping" }));
      } catch (_) {
        this._forceDisconnect();
        return;
      }
      clearTimeout(this._pongTimer);
      this._pongTimer = setTimeout(() => {
        this._forceDisconnect();
        this._scheduleReconnect();
      }, WS_PONG_TIMEOUT_MS);
    }, WS_PING_INTERVAL_MS);
  }

  _clearHeartbeat() {
    clearInterval(this._pingTimer);
    clearTimeout(this._pongTimer);
    this._pingTimer = null;
    this._pongTimer = null;
  }

  _scheduleReconnect() {
    if (this._closed) return;
    clearTimeout(this._reconnectTimer);
    const delay = this._backoffMs;
    this._backoffMs = Math.min(this._backoffMs * 2, 15000);
    this._reconnectTimer = setTimeout(() => this.connectNow(), delay);
  }

  _rejectAllPending(reason) {
    for (const [id, entry] of this._pending.entries()) {
      clearTimeout(entry.timer);
      const err = new Error(reason);
      err.code = "connection_lost";
      entry.reject(err);
      this._pending.delete(id);
    }
  }

  _callWS(payload) {
    if (!this._connected || !this._ws || this._ws.readyState !== WebSocket.OPEN) {
      const err = new Error("Offline");
      err.code = "connection_lost";
      return Promise.reject(err);
    }

    const id = this._nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        const err = new Error("Request timed out");
        err.code = "timeout";
        reject(err);
        this._forceDisconnect();
        this._scheduleReconnect();
      }, WS_CALL_TIMEOUT_MS);

      this._pending.set(id, { resolve, reject, timer });
      try {
        this._ws.send(JSON.stringify({ ...payload, id }));
      } catch (sendErr) {
        clearTimeout(timer);
        this._pending.delete(id);
        sendErr.code = "connection_lost";
        reject(sendErr);
      }
    });
  }

  _sendSubscription(sub) {
    if (!this._connected || !this._ws || this._ws.readyState !== WebSocket.OPEN) {
      return;
    }
    const id = this._nextId++;
    sub.activeMsgId = id;
    try {
      this._ws.send(JSON.stringify({ ...sub.message, id }));
    } catch (_) {
      sub.activeMsgId = null;
    }
  }

  _resubscribeAll() {
    for (const sub of this._subs.values()) {
      this._sendSubscription(sub);
    }
  }

  async _subscribeMessage(callback, message) {
    const key = randomHex(8);
    const sub = { message, callback, activeMsgId: null };
    this._subs.set(key, sub);
    if (this._connected) {
      this._sendSubscription(sub);
    }
    return () => {
      const existing = this._subs.get(key);
      if (!existing) return;
      if (existing.activeMsgId && this._connected && this._ws?.readyState === WebSocket.OPEN) {
        try {
          const id = this._nextId++;
          this._ws.send(
            JSON.stringify({
              id,
              type: "unsubscribe_events",
              subscription: existing.activeMsgId,
            })
          );
        } catch (_) {
          // Ignore
        }
      }
      this._subs.delete(key);
    };
  }
}

// --------------------------------------------------------------------
// App Lifecycle & Auth Screen
// --------------------------------------------------------------------

const root = document.getElementById("app-root");
let activeBridge = null;

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderSignInScreen(errorMsg = "") {
  if (activeBridge) {
    activeBridge.destroy();
    activeBridge = null;
  }

  const standalone = isStandaloneMode();
  const installTip = standalone
    ? `Sign in once with your Home Assistant account. After that, this app opens instantly offline and syncs changes automatically when signal returns.`
    : `<strong>Tip for iPhone &amp; Android:</strong> Tap your browser's <strong>Share / Menu → Add to Home Screen</strong> first, then open <strong>Shopping Lists</strong> from your Home Screen and sign in once so iOS/Android saves your login inside the installed app.`;

  root.innerHTML = `
    <div class="auth-screen">
      <div class="auth-card">
        <img class="auth-icon" src="./icon-192.png" alt="MC Shopping Lists" />
        <h1 class="auth-title">MC Shopping Lists</h1>
        <p class="auth-desc">Offline-capable shopping lists synced with Home Assistant.</p>
        <div class="auth-tip">${installTip}</div>
        ${errorMsg ? `<div class="auth-error">${escapeHtml(errorMsg)}</div>` : ""}
        <button type="button" class="auth-btn" id="oauth-login-btn">
          Sign in with Home Assistant
        </button>
        <details class="token-details">
          <summary>Or connect with a Long-Lived Access Token</summary>
          <form class="token-form" id="token-login-form">
            <input
              type="password"
              id="llat-input"
              class="token-input"
              placeholder="Paste Long-Lived Access Token"
              autocomplete="off"
              required
            />
            <button type="submit" class="token-btn">Connect with Token</button>
          </form>
        </details>
      </div>
    </div>
  `;

  root.querySelector("#oauth-login-btn")?.addEventListener("click", () => {
    startOAuthLogin();
  });

  root.querySelector("#token-login-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const token = root.querySelector("#llat-input")?.value?.trim();
    if (!token) return;
    saveAuth({ mode: "token", access_token: token });
    mountShoppingApp();
  });
}

function mountShoppingApp() {
  if (activeBridge) {
    activeBridge.destroy();
  }

  root.innerHTML = "";
  const panelEl = document.createElement("mc-shopping-lists-panel");
  root.appendChild(panelEl);

  activeBridge = new StandaloneHABridge({
    onAuthRevoked: (reason) => {
      clearAuth();
      renderSignInScreen(reason);
    },
  });

  panelEl.narrow = false;
  panelEl.panel = {
    config: {
      title: "Shopping Lists",
      version: APP_VERSION,
      standalone: true,
      onReconnectNow: () => activeBridge?.connectNow(),
      onSignOut: async () => {
        await revokeAndSignOut();
        renderSignInScreen();
      },
    },
  };
  panelEl.hass = activeBridge.hass;
  activeBridge.start();
}

async function bootstrap() {
  // Register Service Worker so all assets stay cached for zero-signal launches.
  if ("serviceWorker" in navigator) {
    try {
      await navigator.serviceWorker.register("./sw.js", { scope: "./" });
    } catch (_) {
      // Service Worker unavailable (e.g. non-HTTPS local IP); app still works with localStorage cache
    }
  }

  const oauthResult = await handleOAuthCallbackIfPresent();
  if (oauthResult.handled && oauthResult.error) {
    renderSignInScreen(oauthResult.error);
    return;
  }

  if (loadAuth()) {
    mountShoppingApp();
  } else {
    renderSignInScreen();
  }
}

bootstrap();
