/**
 * liveSync.js - Dual Live Sync Layer:
 *  1. Same-browser BroadcastChannel + window.postMessage (receives instant <0.5s picks from Chrome Extension)
 *  2. Zero-setup PeerJS WebRTC laptop -> phone mirroring via scannable QR code
 */

const CHANNEL_NAME = "capybara_espn_live_draft_v1";

export class LiveSyncManager {
  constructor({ onPickReceived, onDraftOrderReceived, onStateReceived, onStatusChange }) {
    this.onPickReceived = onPickReceived;
    this.onDraftOrderReceived = onDraftOrderReceived;
    this.onStateReceived = onStateReceived;
    this.onStatusChange = onStatusChange;

    this.channel = null;
    this.peer = null;
    this.hostConnections = new Set();
    this.clientConn = null;
    this.peerId = null;
    this.extensionConnected = false;

    this._initLocalChannels();
  }

  _initLocalChannels() {
    // 1. BroadcastChannel for side-by-side laptop tabs
    if (typeof BroadcastChannel !== "undefined") {
      this.channel = new BroadcastChannel(CHANNEL_NAME);
      this.channel.onmessage = (ev) => this._handleIncoming(ev.data, "broadcast");
    }

    // 2. window.postMessage for Chrome Extension content script bridge
    window.addEventListener("message", (ev) => {
      if (!ev.data || ev.data.source !== "CAPYBARA_ESPN_EXT") return;
      this.extensionConnected = true;
      this._emitStatus();
      this._handleIncoming(ev.data.payload, "extension");
    });
  }

  _handleIncoming(msg, origin) {
    if (!msg || !msg.type) return;
    if (msg.type === "EXT_HEARTBEAT") {
      this.extensionConnected = true;
      this._emitStatus();
    } else if (msg.type === "ESPN_PICK" && msg.playerName) {
      this.extensionConnected = true;
      this._emitStatus();
      this.onPickReceived?.(msg);
    } else if (msg.type === "ESPN_DRAFT_ORDER" && Array.isArray(msg.order)) {
      this.extensionConnected = true;
      this._emitStatus();
      this.onDraftOrderReceived?.(msg.order);
    } else if (msg.type === "FULL_STATE_SYNC" && origin !== "broadcast_self") {
      this.onStateReceived?.(msg.state);
    }
  }

  /**
   * Broadcasts full draft state snapshot to same-browser tabs AND any paired WebRTC phone clients.
   */
  broadcastState(stateSnapshot) {
    const payload = { type: "FULL_STATE_SYNC", state: stateSnapshot };
    if (this.channel) {
      try {
        this.channel.postMessage(payload);
      } catch {
        // ignore
      }
    }
    for (const conn of this.hostConnections) {
      if (conn.open) {
        try {
          conn.send(payload);
        } catch {
          // ignore
        }
      }
    }
  }

  /**
   * Starts a PeerJS WebRTC Host room on the laptop so a phone can scan the QR code and mirror live.
   */
  startPhoneHost(getCurrentState) {
    return new Promise((resolve, reject) => {
      if (typeof window.Peer === "undefined") {
        reject(new Error("PeerJS library not loaded (requires internet connection for phone pairing)."));
        return;
      }
      if (this.peer && this.peerId) {
        resolve(this.peerId);
        return;
      }
      const shortCode = "capy-" + Math.random().toString(36).slice(2, 8);
      const peer = new window.Peer(shortCode);
      this.peer = peer;

      peer.on("open", (id) => {
        this.peerId = id;
        this._emitStatus();
        resolve(id);
      });
      peer.on("connection", (conn) => {
        this.hostConnections.add(conn);
        conn.on("open", () => {
          this._emitStatus();
          // Immediately push full state to newly paired phone
          if (getCurrentState) {
            conn.send({ type: "FULL_STATE_SYNC", state: getCurrentState() });
          }
        });
        conn.on("close", () => {
          this.hostConnections.delete(conn);
          this._emitStatus();
        });
      });
      peer.on("error", (err) => {
        reject(err);
      });
    });
  }

  /**
   * Connects a phone browser to a laptop host room (triggered automatically via `?pair=PEER_ID` QR link).
   */
  connectToHost(hostPeerId) {
    return new Promise((resolve, reject) => {
      if (typeof window.Peer === "undefined") {
        reject(new Error("PeerJS library not loaded."));
        return;
      }
      const peer = new window.Peer();
      this.peer = peer;
      peer.on("open", () => {
        const conn = peer.connect(hostPeerId, { reliable: true });
        this.clientConn = conn;
        conn.on("open", () => {
          this._emitStatus();
          resolve(hostPeerId);
        });
        conn.on("data", (data) => this._handleIncoming(data, "webrtc"));
        conn.on("close", () => {
          this.clientConn = null;
          this._emitStatus();
        });
        conn.on("error", reject);
      });
      peer.on("error", reject);
    });
  }

  _emitStatus() {
    this.onStatusChange?.({
      extensionConnected: this.extensionConnected,
      phonePeersCount: this.hostConnections.size,
      isMirrorClient: Boolean(this.clientConn && this.clientConn.open),
      peerId: this.peerId,
    });
  }
}
