// YouTube → Claude Transcriber — Background Service Worker

// Each tab opened by a transcription gets its own record in session storage,
// which (unlike a variable) survives the service worker being shut down.
const tabKey = (tabId) => `ytcTab:${tabId}`;
// A video tab opened from a thumbnail, waiting to be transcribed
const autoKey = (tabId) => `ytcAuto:${tabId}`;

// Resolves once every tab requested so far has its record saved
let opening = Promise.resolve();

async function openTab(url, key, value) {
  const tab = await chrome.tabs.create({ url });
  await chrome.storage.session.set({ [key(tab.id)]: value });
}

function queueTab(url, key, value) {
  opening = opening
    .then(() => openTab(url, key, value))
    .catch((err) => console.error('[YTC] Could not open tab:', err));
}

// Open options page when extension icon is clicked
chrome.action.onClicked.addListener(() => {
  chrome.runtime.openOptionsPage();
});

// Keyboard shortcut handler
chrome.commands.onCommand.addListener((command) => {
  if (command === 'transcribe') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs[0]?.url?.includes('youtube.com/watch')) {
        chrome.tabs.sendMessage(tabs[0].id, { action: 'triggerTranscribe' });
      }
    });
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === 'openClaude') {
    queueTab('https://claude.ai/new', tabKey, { prompt: msg.prompt });
  }
  if (msg.action === 'openAndTranscribe') {
    const url = `https://www.youtube.com/watch?v=${encodeURIComponent(msg.videoId)}`;
    queueTab(url, autoKey, msg.videoId);
  }
  if (msg.action === 'takeAutoTranscribe') {
    const key = autoKey(sender.tab?.id);
    opening
      .then(() => chrome.storage.session.get(key))
      .then(async (data) => {
        await chrome.storage.session.remove(key); // one-shot: a reload must not repeat it
        sendResponse({ videoId: data[key] || null });
      });
    return true; // respond asynchronously
  }
  if (msg.action === 'getTabState') {
    const key = tabKey(sender.tab?.id);
    opening
      .then(() => chrome.storage.session.get(key))
      .then((data) => sendResponse({ isYtcTab: !!data[key], prompt: data[key]?.prompt || null }));
    return true; // respond asynchronously
  }
  if (msg.action === 'promptDelivered') {
    chrome.storage.session.set({ [tabKey(sender.tab?.id)]: { prompt: null } });
  }
  return false;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove([tabKey(tabId), autoKey(tabId)]);
});
