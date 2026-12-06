// YouTube → Claude Transcriber — Content Script (ISOLATED world)
// Handles UI + communicates with MAIN world page script for transcript extraction

const ICON_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
  <polyline points="14 2 14 8 20 8"/>
  <line x1="16" y1="13" x2="8" y2="13"/>
  <line x1="16" y1="17" x2="8" y2="17"/>
  <polyline points="10 9 9 9 8 9"/>
</svg>`;

// ─── Page script communication ───

let requestCounter = 0;
const pendingRequests = new Map();

function requestFromPage(videoId) {
  return new Promise((resolve, reject) => {
    const requestId = 'ytc-' + (++requestCounter);
    const timeout = setTimeout(() => {
      pendingRequests.delete(requestId);
      reject(new Error('Page script timeout (30s)'));
    }, 30000);
    pendingRequests.set(requestId, { resolve, reject, timeout });
    window.dispatchEvent(new CustomEvent('ytc-request', {
      detail: {
        videoId,
        requestId,
        preferLang: settings.ytcDefaultLang || 'auto',
        includeTimestamps: settings.ytcIncludeTimestamps
      }
    }));
  });
}

window.addEventListener('ytc-response', (e) => {
  const { requestId, ...data } = e.detail;
  const pending = pendingRequests.get(requestId);
  if (!pending) return;
  pendingRequests.delete(requestId);
  clearTimeout(pending.timeout);
  pending.resolve(data);
});

// ─── Video Info ───

function getVideoId() {
  return new URLSearchParams(window.location.search).get('v');
}

function getVideoTitle() {
  const selectors = [
    'h1.ytd-watch-metadata yt-formatted-string',
    'h1.style-scope.ytd-watch-metadata',
    '#title h1 yt-formatted-string',
    'h1.title',
  ];
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el?.textContent?.trim()) return el.textContent.trim();
  }
  return document.title.replace(' - YouTube', '').trim();
}

// ─── Toast ───

function showToast(message, type = '') {
  let toast = document.querySelector('.ytc-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.className = 'ytc-toast';
    document.body.appendChild(toast);
  }
  toast.textContent = message;
  toast.className = `ytc-toast ${type ? `ytc-${type}` : ''}`;
  requestAnimationFrame(() => toast.classList.add('ytc-visible'));
  clearTimeout(toast._timeout);
  toast._timeout = setTimeout(() => toast.classList.remove('ytc-visible'), 4000);
}

// ─── Core Action ───

async function transcribeAndSend(videoId = null, { attempts = 1 } = {}) {
  const isWidget = !videoId;
  const vid = videoId || getVideoId();
  if (!vid) {
    const msg = 'No video ID found. Navigate to a YouTube video first.';
    isWidget ? setWidgetStatus(msg, 'error') : showToast(msg, 'error');
    return;
  }

  const statusFn = isWidget
    ? (msg, type) => setWidgetStatus(msg, type)
    : (msg, type) => showToast(msg, type);

  try {
    // Ask page script to get transcript (it runs in MAIN world with page context)
    let result;
    for (let attempt = 1; ; attempt++) {
      statusFn('Extracting transcript...', 'loading');
      result = await requestFromPage(vid);
      if (result.success || attempt >= attempts) break;
      await new Promise(r => setTimeout(r, 2000));
    }
    if (!result.success) {
      throw new Error(result.error || 'Failed to extract transcript');
    }

    const transcript = result.transcript;
    if (!transcript || transcript.trim().length === 0) {
      throw new Error('Empty transcript returned');
    }

    // The on-page title only describes the video in the address bar
    const title = vid === getVideoId() ? getVideoTitle() : (result.title || vid);
    const url = `https://www.youtube.com/watch?v=${vid}`;
    lastTranscript = transcript;
    lastTitle = title;
    lastUrl = url;
    const prompt = await buildPrompt(title, transcript, url);

    statusFn('Opening Claude...', 'success');
    chrome.runtime.sendMessage({ action: 'openClaude', prompt });
    if (isWidget) setTimeout(() => setWidgetStatus(''), 3000);

  } catch (err) {
    console.error('[YTC] Failed:', err);
    statusFn(err.message || 'Failed', 'error');
    if (isWidget) setTimeout(() => setWidgetStatus(''), 6000);
  }
}

const DEFAULT_MAIN_PROMPT = `Create an artefact so I can export this in markdown. You are an expert, genius transcriber, and your objective is to provide the most accurate representation of the transcript I provide you, in bullet point form, capturing all key information and details without omitting or paraphrasing any part of the content. You are provided the title and transcript of a Youtube video in triple quotes. Reproduce this YouTube video transcript in text format for the deaf reader. I need the entire content summarised to capture the knowledge without watching the video. Format your output so each "section" of the video is represented. within each section are the bullet points that fully explain the section. DO NOT use terms that would represent the person in the video talking about a topic: eg "PERSON A talks about their experiences." INSTEAD use: "PERSON A talks about their experiences [here will be those experiences, explained]." If your message output stops before completing the entire transcript contents, you must finish the message letting me know and prompting me to continue the task. Finally, Rename this chat to match the video Title I give you. Use plain markdown formatting, and use hyphens and bullet points. Here's the transcript:

Title: "\${title}"
Transcript: "\${transcript}"
URL: "\${url}"`;

async function buildPrompt(title, transcript, url) {
  const data = await chrome.storage.local.get('ytcMainPrompt');
  const template = data.ytcMainPrompt || DEFAULT_MAIN_PROMPT;
  // One pass with a function: `$` sequences stay literal, and placeholders that
  // appear inside the inserted values are not expanded
  const values = { title, transcript, url };
  return template.replace(/\$\{(title|transcript|url)\}/g, (_, key) => values[key]);
}

// ─── Copy helpers ───

let lastTranscript = '';
let lastTitle = '';
let lastUrl = '';

const COPY_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;

async function fetchTranscriptOnly() {
  const vid = getVideoId();
  if (!vid) return;
  setWidgetStatus('Extracting...', 'loading');
  try {
    const result = await requestFromPage(vid);
    if (!result.success) throw new Error(result.error || 'Failed');
    lastTranscript = result.transcript;
    lastTitle = getVideoTitle();
    lastUrl = `https://www.youtube.com/watch?v=${vid}`;
  } catch (err) {
    setWidgetStatus(err.message, 'error');
    setTimeout(() => setWidgetStatus(''), 4000);
    throw err;
  }
}

async function copyTranscriptOnly() {
  try {
    if (!lastTranscript) await fetchTranscriptOnly();
    await navigator.clipboard.writeText(lastTranscript);
    setWidgetStatus('✓ Transcript copied!', 'success');
    setTimeout(() => setWidgetStatus(''), 3000);
  } catch (err) {
    setWidgetStatus(err.message || 'Failed', 'error');
    setTimeout(() => setWidgetStatus(''), 4000);
  }
}

async function copyWithPrompt() {
  try {
    if (!lastTranscript) await fetchTranscriptOnly();
    const prompt = await buildPrompt(lastTitle, lastTranscript, lastUrl);
    await navigator.clipboard.writeText(prompt);
    setWidgetStatus('✓ Prompt + transcript copied!', 'success');
    setTimeout(() => setWidgetStatus(''), 3000);
  } catch (err) {
    setWidgetStatus(err.message || 'Failed', 'error');
    setTimeout(() => setWidgetStatus(''), 4000);
  }
}

// ─── Settings cache ───

let settings = {
  ytcWidgetVisible: true,
  ytcWidgetPosition: 'below-title',
  ytcIncludeTimestamps: false,
  ytcDefaultLang: 'auto',
  ytcAutoSend: true,
};

function loadSettings() {
  return chrome.storage.local.get([
    'ytcWidgetVisible', 'ytcWidgetPosition', 'ytcIncludeTimestamps',
    'ytcDefaultLang', 'ytcAutoSend'
  ]).then(data => {
    settings.ytcWidgetVisible = data.ytcWidgetVisible !== false;
    settings.ytcWidgetPosition = data.ytcWidgetPosition || 'below-title';
    settings.ytcIncludeTimestamps = data.ytcIncludeTimestamps === true;
    settings.ytcDefaultLang = data.ytcDefaultLang || 'auto';
    settings.ytcAutoSend = data.ytcAutoSend !== false;
  });
}

// Reload settings when changed from options page
chrome.storage.onChanged.addListener((changes) => {
  for (const key of Object.keys(changes)) {
    if (key in settings) settings[key] = changes[key].newValue;
  }
  // Re-apply widget visibility/position
  if (changes.ytcWidgetVisible || changes.ytcWidgetPosition) {
    document.querySelector('.ytc-widget')?.remove();
    widgetEl = null;
    if (window.location.pathname === '/watch') createWidget();
  }
});

// ─── Widget ───

let widgetEl = null;

function setWidgetStatus(text, type = '') {
  const status = widgetEl?.querySelector('.ytc-status');
  if (!status) return;
  status.textContent = text;
  status.className = `ytc-status ${type ? `ytc-${type}` : ''}`;
}

function createWidget() {
  if (!settings.ytcWidgetVisible) return;
  if (document.querySelector('.ytc-widget')) return;
  widgetEl = document.createElement('div');
  widgetEl.className = 'ytc-widget';
  if (settings.ytcWidgetPosition === 'floating') widgetEl.classList.add('ytc-floating');
  widgetEl.innerHTML = `
    <button class="ytc-btn" data-action="transcribe">${ICON_SVG}<span>Transcribe → Claude</span></button>
    <button class="ytc-btn ytc-btn-secondary" data-action="copy-transcript">${COPY_SVG}<span>Copy Transcript</span></button>
    <button class="ytc-btn ytc-btn-secondary" data-action="copy-prompt">${COPY_SVG}<span>Copy with Prompt</span></button>
    <span class="ytc-status"></span>
  `;
  widgetEl.querySelector('[data-action="transcribe"]').addEventListener('click', () => transcribeAndSend());
  widgetEl.querySelector('[data-action="copy-transcript"]').addEventListener('click', () => copyTranscriptOnly());
  widgetEl.querySelector('[data-action="copy-prompt"]').addEventListener('click', () => copyWithPrompt());

  if (settings.ytcWidgetPosition === 'floating') {
    document.body.appendChild(widgetEl);
  } else {
    placeWidget();
  }
}

// YouTube keeps hidden leftovers of older layouts in the page, and builds the
// visible one late, so only a target that is actually shown will do
const WIDGET_TARGETS = ['#above-the-fold #top-row', '#above-the-fold', 'ytd-watch-metadata', '#info-contents'];
const isShown = (el) => !!el && el.getClientRects().length > 0;

// Puts the widget below the title. Returns true once it is somewhere visible.
// The page observer below calls this again until it succeeds.
function placeWidget() {
  if (!widgetEl || settings.ytcWidgetPosition === 'floating') return true;
  if (widgetEl.isConnected && isShown(widgetEl)) return true;
  for (const sel of WIDGET_TARGETS) {
    for (const target of document.querySelectorAll(sel)) {
      if (!isShown(target)) continue;
      if (target.nextElementSibling !== widgetEl) target.insertAdjacentElement('afterend', widgetEl);
      return true;
    }
  }
  return false;
}

// ─── Thumbnails ───

// YouTube uses both an older and a newer thumbnail element
const THUMBNAIL_SELECTOR = 'ytd-thumbnail, yt-thumbnail-view-model';

function getThumbnailVideoId(thumb) {
  // The older element contains its link; the newer one sits inside it
  const link = thumb.querySelector('a#thumbnail, a.yt-simple-endpoint') || thumb.closest('a');
  const href = link?.getAttribute('href') || '';
  const match = href.match(/\/watch\?v=([^&]+)/) || href.match(/\/shorts\/([^?&]+)/);
  return match ? match[1] : null;
}

function addThumbnailButtons() {
  document.querySelectorAll(THUMBNAIL_SELECTOR).forEach(thumb => {
    if (thumb.parentElement?.closest(THUMBNAIL_SELECTOR)) return; // the outer one gets the button
    if (thumb.querySelector('.ytc-thumb-btn')) return;
    // The link may not be filled in yet; a later DOM change brings us back here
    if (!getThumbnailVideoId(thumb)) return;

    const btn = document.createElement('div');
    btn.className = 'ytc-thumb-btn';
    btn.innerHTML = ICON_SVG;
    btn.title = 'Transcribe with Claude';
    btn.addEventListener('click', (e) => {
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
      // Read the link now: YouTube can reuse a thumbnail element for another video
      const videoId = getThumbnailVideoId(thumb);
      if (!videoId) {
        showToast('No video found on this thumbnail', 'error');
      } else if (videoId === getVideoId()) {
        transcribeAndSend(videoId);
      } else {
        // Captions are only available on the video's own page
        showToast('Opening video to transcribe...', 'loading');
        chrome.runtime.sendMessage({ action: 'openAndTranscribe', videoId });
      }
    }, true);
    thumb.appendChild(btn);
  });
}

// If a thumbnail click opened this tab, transcribe its video once the page can supply it
function runPendingTranscribe() {
  chrome.runtime.sendMessage({ action: 'takeAutoTranscribe' }, (resp) => {
    if (resp?.videoId && resp.videoId === getVideoId()) {
      transcribeAndSend(resp.videoId, { attempts: 8 });
    }
  });
}

// ─── Init ───

function init() {
  if (window.location.pathname === '/watch') createWidget();
  addThumbnailButtons();
}

// Listen for keyboard shortcut trigger from background
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.action === 'triggerTranscribe') transcribeAndSend();
});

let lastNavUrl = location.href;
new MutationObserver(() => {
  if (location.href !== lastNavUrl) {
    lastNavUrl = location.href;
    document.querySelector('.ytc-widget')?.remove();
    widgetEl = null;
    lastTranscript = '';
    lastTitle = '';
    lastUrl = '';
    setTimeout(init, 800);
  }
  addThumbnailButtons();
  if (widgetEl && window.location.pathname === '/watch') placeWidget();
}).observe(document.body, { childList: true, subtree: true });

loadSettings().then(() => {
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', init) : init();
  runPendingTranscribe();
});
