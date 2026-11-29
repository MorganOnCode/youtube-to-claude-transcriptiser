// YouTube → Claude Transcriber — Background Service Worker

// Each tab opened by a transcription gets its own record in session storage,
// which (unlike a variable) survives the service worker being shut down.
const tabKey = (tabId) => `ytcTab:${tabId}`;

// Resolves once every tab requested so far has its record saved
let opening = Promise.resolve();

async function openClaude(prompt) {
  const tab = await chrome.tabs.create({ url: 'https://claude.ai/new' });
  await chrome.storage.session.set({ [tabKey(tab.id)]: { prompt } });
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
    opening = opening
      .then(() => openClaude(msg.prompt))
      .catch((err) => console.error('[YTC] Could not open Claude:', err));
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
  chrome.storage.session.remove(tabKey(tabId));
});
