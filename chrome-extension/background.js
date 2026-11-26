/**
 * background.js - MV3 Service Worker
 * Relays live draft picks, draft order, and heartbeats from the open ESPN Draft Room tab
 * to all open War Room tabs (GitHub Pages or localhost).
 */

const WAR_ROOM_URL_PATTERNS = [
  "https://*.github.io/*",
  "http://localhost:*/*",
  "http://127.0.0.1:*/*",
];

function relayToWarRoomTabs(payload) {
  chrome.tabs.query({ url: WAR_ROOM_URL_PATTERNS }, (tabs) => {
    if (chrome.runtime.lastError || !tabs) return;
    for (const tab of tabs) {
      if (!tab.id) continue;
      chrome.tabs.sendMessage(tab.id, payload, () => {
        // Ignore tabs without our bridge active
        void chrome.runtime.lastError;
      });
    }
  });
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) return;
  if (
    message.type === "ESPN_PICK" ||
    message.type === "ESPN_DRAFT_ORDER" ||
    message.type === "EXT_HEARTBEAT"
  ) {
    relayToWarRoomTabs(message);
    sendResponse({ ok: true });
  }
});
