/**
 * warroom_bridge.js - Content Script Bridge for War Room Pages (GitHub Pages & localhost)
 * Receives live draft messages from background.js and posts them safely into the War Room page.
 */

(() => {
  chrome.runtime.onMessage.addListener((payload) => {
    if (!payload || !payload.type) return;
    window.postMessage(
      {
        source: "CAPYBARA_ESPN_EXT",
        payload,
      },
      "*"
    );
  });
})();
