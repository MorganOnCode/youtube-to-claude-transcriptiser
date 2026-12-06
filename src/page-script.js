// YouTube → Claude Transcriber — Page Context Script (MAIN world)
// Runs at document_start so it can see the caption requests YouTube's own player
// makes. YouTube only serves captions to requests that carry a token the player
// generates, so the player's own response is the most reliable source.

const TIMEDTEXT = '/api/timedtext';
const LOG = '[YTC]';

// ─── Caption capture ───

const capturedBodies = new Map(); // track key → caption response body
const capturedUrls = new Map();   // video ID → last caption URL the player requested

function trackKey(url) {
  const p = new URL(url, location.origin).searchParams;
  return [p.get('v'), p.get('lang') || '', p.get('kind') || '', p.get('tlang') || ''].join('|');
}

function rememberUrl(url) {
  try {
    const u = new URL(url, location.origin);
    if (!u.pathname.endsWith(TIMEDTEXT)) return;
    const v = u.searchParams.get('v');
    if (v) capturedUrls.set(v, u.href);
  } catch (_) { /* not a URL */ }
}

function rememberBody(url, body) {
  try {
    rememberUrl(url);
    if (typeof body !== 'string' || !body.trim()) return;
    capturedBodies.set(trackKey(url), body);
    // Keep the map small: drop the oldest entries
    while (capturedBodies.size > 20) capturedBodies.delete(capturedBodies.keys().next().value);
  } catch (_) { /* ignore */ }
}

// Every hook is wrapped so a failure here can never break the page
try {
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (input) {
      const promise = origFetch.apply(this, arguments);
      try {
        const url = typeof input === 'string' ? input : (input?.url || String(input));
        if (url.includes(TIMEDTEXT)) {
          promise.then(r => (r.ok ? r.clone().text() : ''))
            .then(body => rememberBody(url, body))
            .catch(() => {});
        }
      } catch (_) { /* ignore */ }
      return promise;
    };
  }
} catch (_) { /* ignore */ }

try {
  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    try {
      const requested = String(url);
      if (requested.includes(TIMEDTEXT)) {
        this.addEventListener('load', () => {
          try {
            if (this.status !== 200) return;
            const type = this.responseType;
            let body = '';
            if (type === '' || type === 'text') body = this.responseText;
            else if (type === 'json') body = JSON.stringify(this.response);
            else if (type === 'arraybuffer') body = new TextDecoder().decode(this.response);
            rememberBody(this.responseURL || requested, body);
          } catch (_) { /* ignore */ }
        });
      }
    } catch (_) { /* ignore */ }
    return origOpen.apply(this, arguments);
  };
} catch (_) { /* ignore */ }

// Also note caption URLs from resource timing, in case the player kept its own
// reference to fetch from before this script ran
try {
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.name.includes(TIMEDTEXT)) rememberUrl(entry.name);
    }
  }).observe({ type: 'resource', buffered: true });
} catch (_) { /* ignore */ }

// ─── Request handling ───

window.addEventListener('ytc-request', async (e) => {
  const { videoId, requestId, preferLang, includeTimestamps } = e.detail;
  try {
    const result = await getTranscript(videoId, preferLang || 'auto', includeTimestamps !== false);
    window.dispatchEvent(new CustomEvent('ytc-response', {
      detail: { requestId, ...result }
    }));
  } catch (err) {
    window.dispatchEvent(new CustomEvent('ytc-response', {
      detail: { requestId, success: false, error: err.message || 'Unknown error occurred' }
    }));
  }
});

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function waitFor(fn, ms, step = 100) {
  for (let waited = 0; ; waited += step) {
    const value = fn();
    if (value) return value;
    if (waited >= ms) return null;
    await sleep(step);
  }
}

// Returns { tracks, title } for videoId, or null if nothing on the page belongs
// to that video. The page can hold data for other videos (the one playing, or the
// one first loaded before in-app navigation), so every source is checked.
function getVideoData(videoId) {
  let found = null;

  // Returns true once this player response supplies tracks for videoId
  const usePlayerResponse = (pr) => {
    if (pr?.videoDetails?.videoId !== videoId) return false;
    const tracks = pr.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    found = { tracks, title: pr.videoDetails.title || '' };
    return tracks.length > 0;
  };

  // Method 1: movie_player.getPlayerResponse()
  try {
    const player = document.querySelector('#movie_player');
    if (usePlayerResponse(player?.getPlayerResponse?.())) return found;
  } catch (_) { /* fallthrough */ }

  // Method 2: ytInitialPlayerResponse global
  try {
    if (usePlayerResponse(window.ytInitialPlayerResponse)) return found;
  } catch (_) { /* fallthrough */ }

  // Method 3: Parse from inline scripts
  const scripts = document.querySelectorAll('script');
  for (const script of scripts) {
    try {
      const match = (script.textContent || '').match(/"captionTracks":\s*(\[.*?\])/);
      if (!match) continue;
      const tracks = JSON.parse(match[1]).filter(t =>
        new URL(t.baseUrl, location.origin).searchParams.get('v') === videoId);
      if (tracks.length) return { tracks, title: found?.title || '' };
    } catch (_) { /* try the next script */ }
  }

  return found;
}

// ─── Parsing ───

function decodeXMLEntities(text) {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(parseInt(n, 10)))
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

// Accepts any of YouTube's caption formats and returns [{ start, text }]
function parseCaptions(body) {
  const text = (body || '').trim();
  if (!text) throw new Error('empty response');

  // json3
  if (text.startsWith('{')) {
    const events = JSON.parse(text).events || [];
    return events.filter(e => e.segs).map(e => ({
      start: (e.tStartMs || 0) / 1000,
      text: e.segs.map(s => s.utf8 || '').join('').replace(/\s+/g, ' ').trim()
    }));
  }

  const segments = [];
  let match;

  // srv3: <p t="ms" d="ms">text or <s>word</s> pieces</p>
  const p = /<p\b([^>]*)>([\s\S]*?)<\/p>/g;
  while ((match = p.exec(text)) !== null) {
    const t = match[1].match(/\bt="(\d+)"/);
    segments.push({
      start: t ? parseInt(t[1], 10) / 1000 : 0,
      text: decodeXMLEntities(match[2].replace(/<[^>]+>/g, ''))
    });
  }
  if (segments.length) return segments;

  // srv1: <text start="s" dur="s">text</text>
  const legacy = /<text\b([^>]*)>([\s\S]*?)<\/text>/g;
  while ((match = legacy.exec(text)) !== null) {
    const s = match[1].match(/\bstart="([^"]*)"/);
    segments.push({
      start: s ? parseFloat(s[1]) || 0 : 0,
      text: decodeXMLEntities(match[2].replace(/<[^>]+>/g, ''))
    });
  }
  if (segments.length) return segments;

  throw new Error('unrecognised caption format');
}

function formatTime(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function parseClock(text) {
  const parts = (text || '').trim().split(':').map(Number);
  if (!parts.length || parts.some(Number.isNaN)) return 0;
  return parts.reduce((total, n) => total * 60 + n, 0);
}

// ─── Strategies ───

// 1. Ask the player to load the track and read the response it receives
async function viaPlayer(videoId, track) {
  const key = trackKey(track.baseUrl);
  if (capturedBodies.has(key)) return parseCaptions(capturedBodies.get(key));

  const player = document.querySelector('#movie_player');
  if (!player) throw new Error('no player on the page');
  if (player.getVideoData?.()?.video_id && player.getVideoData().video_id !== videoId) {
    throw new Error('player is showing another video');
  }
  if (player.classList.contains('ad-showing')) throw new Error('an ad is playing');

  const button = document.querySelector('.ytp-subtitles-button');
  const isOn = () => button?.getAttribute('aria-pressed') === 'true';
  const wasOn = isOn();
  let previous = null;
  try { previous = player.getOption?.('captions', 'track') || null; } catch (_) { /* ignore */ }

  try {
    // Player API first: it lets us pick the exact track
    try {
      player.loadModule?.('captions');
      const list = await waitFor(() => {
        try {
          const tracks = player.getOption?.('captions', 'tracklist');
          return tracks?.length ? tracks : null;
        } catch (_) { return null; }
      }, 1000);
      const wanted = list?.find(t => track.vssId && t.vss_id === track.vssId) ||
                     list?.find(t => t.languageCode === track.languageCode && (t.kind || '') === (track.kind || '')) ||
                     { languageCode: track.languageCode };
      player.setOption?.('captions', 'track', wanted);
    } catch (_) { /* fall back to the button */ }

    if (await waitFor(() => capturedBodies.has(key), 3000)) {
      return parseCaptions(capturedBodies.get(key));
    }

    // Captions button: loads whichever track the player prefers
    if (button && !button.disabled) {
      if (isOn()) { button.click(); await sleep(150); } // off first, so the next click loads
      button.click();
      if (await waitFor(() => capturedBodies.has(key), 3000)) {
        return parseCaptions(capturedBodies.get(key));
      }
    }
    throw new Error(capturedUrls.has(videoId)
      ? 'the player\'s caption request returned nothing for this track'
      : 'player made no caption request');
  } finally {
    // Leave the viewer's captions the way they were
    try {
      if (!wasOn) {
        player.setOption?.('captions', 'track', {});
        if (isOn()) button.click();
      } else if (previous?.languageCode) {
        player.setOption?.('captions', 'track', previous);
      }
    } catch (_) { /* ignore */ }
  }
}

async function fetchCaptions(url) {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return parseCaptions(await resp.text());
}

// 2. Request the track ourselves, with the token from a request the player made
async function viaPlayerToken(videoId, track) {
  const seen = capturedUrls.get(videoId);
  if (!seen) throw new Error('no caption request seen to copy a token from');
  const url = new URL(track.baseUrl, location.origin);
  for (const [name, value] of new URL(seen).searchParams) {
    if (name !== 'tlang' && !url.searchParams.has(name)) url.searchParams.set(name, value);
  }
  url.searchParams.set('fmt', 'json3');
  return fetchCaptions(url.href);
}

// 3. Request the track with no token (works when YouTube does not ask for one)
async function viaDirectUrl(videoId, track) {
  const url = new URL(track.baseUrl, location.origin);
  url.searchParams.set('fmt', 'json3');
  return fetchCaptions(url.href);
}

function ytConfig(name) {
  try { return window.ytcfg?.get?.(name) ?? window.ytcfg?.data_?.[name]; } catch (_) { return undefined; }
}

// The transcript panel's request parameters, if the page data has them for this video
function findTranscriptParams(videoId) {
  const flexy = document.querySelector('ytd-watch-flexy');
  const sources = [flexy?.data, flexy?.polymerController?.data, window.ytInitialData];
  for (const source of sources) {
    if (!source) continue;
    try {
      const json = JSON.stringify(source);
      const re = /"getTranscriptEndpoint":\{"params":"([^"]+)"/g;
      let match;
      while ((match = re.exec(json)) !== null) {
        const params = match[1];
        try {
          if (atob(decodeURIComponent(params)).includes(videoId)) return params;
        } catch (_) { /* not base64 */ }
      }
    } catch (_) { /* not serialisable */ }
  }
  return null;
}

async function signedInHeader() {
  const cookie = document.cookie.match(/(?:^|;\s*)(?:SAPISID|__Secure-3PAPISID)=([^;]+)/);
  if (!cookie || !window.crypto?.subtle) return null;
  const time = Math.floor(Date.now() / 1000);
  const input = new TextEncoder().encode(`${time} ${cookie[1]} ${location.origin}`);
  const digest = await crypto.subtle.digest('SHA-1', input);
  const hex = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
  return `SAPISIDHASH ${time}_${hex}`;
}

function collectTranscriptSegments(node, out) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const item of node) collectTranscriptSegments(item, out); return; }
  const seg = node.transcriptSegmentRenderer;
  if (seg) {
    const text = seg.snippet?.runs?.map(r => r.text || '').join('') ?? seg.snippet?.simpleText ?? '';
    out.push({ start: (parseInt(seg.startMs, 10) || 0) / 1000, text: text.replace(/\s+/g, ' ').trim() });
    return;
  }
  for (const value of Object.values(node)) collectTranscriptSegments(value, out);
}

// Posts to one of YouTube's own page endpoints, the way the page does
async function innertubePost(path, body) {
  const context = ytConfig('INNERTUBE_CONTEXT');
  if (!context) throw new Error('no page config');
  const headers = { 'Content-Type': 'application/json' };
  const clientName = ytConfig('INNERTUBE_CONTEXT_CLIENT_NAME');
  const clientVersion = ytConfig('INNERTUBE_CONTEXT_CLIENT_VERSION') || context.client?.clientVersion;
  const visitor = ytConfig('VISITOR_DATA') || context.client?.visitorData;
  if (clientName != null) headers['X-Youtube-Client-Name'] = String(clientName);
  if (clientVersion) headers['X-Youtube-Client-Version'] = clientVersion;
  if (visitor) headers['X-Goog-Visitor-Id'] = visitor;
  const auth = await signedInHeader();
  if (auth) {
    headers['Authorization'] = auth;
    headers['X-Origin'] = location.origin;
    headers['X-Goog-AuthUser'] = String(ytConfig('SESSION_INDEX') ?? 0);
    const pageId = ytConfig('DELEGATED_SESSION_ID');
    if (pageId) headers['X-Goog-PageId'] = pageId;
  }

  const resp = await fetch(`/youtubei/v1/${path}?prettyPrint=false`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ context, ...body })
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

const MODERN_PANEL = 'PAmodern_transcript_view';

// The new transcript panel's request parameters: from the page data if it has
// them for this video, otherwise built the same way (a small protobuf message
// holding the video ID)
function modernPanelParams(videoId) {
  const flexy = document.querySelector('ytd-watch-flexy');
  const sources = [flexy?.data, flexy?.polymerController?.data, window.ytInitialData];
  for (const source of sources) {
    if (!source) continue;
    try {
      const json = JSON.stringify(source);
      const re = /"tag":"PAmodern_transcript_view"\},"globalConfiguration":\{"params":"([^"]+)"/g;
      let match;
      while ((match = re.exec(json)) !== null) {
        try {
          if (atob(decodeURIComponent(match[1])).includes(videoId)) return match[1];
        } catch (_) { /* not base64 */ }
      }
    } catch (_) { /* not serialisable */ }
  }
  return btoa(String.fromCharCode(0xaa, 0x09, videoId.length + 4, 0x0a, videoId.length) +
    videoId + String.fromCharCode(0x18, 0x02));
}

function collectModernSegments(node, out) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const item of node) collectModernSegments(item, out); return; }
  const seg = node.transcriptSegmentViewModel;
  if (seg) {
    const text = seg.simpleText ?? seg.text?.content ?? seg.snippet?.runs?.map(r => r.text || '').join('') ?? '';
    out.push({ start: parseClock(seg.timestamp), text: String(text).replace(/\s+/g, ' ').trim() });
    return;
  }
  for (const value of Object.values(node)) collectModernSegments(value, out);
}

// 4. The request behind YouTube's current "Show transcript" panel (since late 2026)
async function viaPanelApi(videoId) {
  const seen = new Set();
  const segments = [];
  let body = { panelId: MODERN_PANEL, params: modernPanelParams(videoId) };
  // Long transcripts may arrive in pages, each naming the next
  for (let page = 0; body && page < 50; page++) {
    const data = await innertubePost('get_panel', body);
    const before = segments.length;
    collectModernSegments(data, segments);
    collectTranscriptSegments(data, segments);
    let next = null;
    JSON.stringify(data?.content ?? data, (key, value) => {
      if (key === 'continuationItemRenderer' && !next) {
        const token = value?.continuationEndpoint?.continuationCommand?.token;
        if (token && !seen.has(token)) next = token;
      }
      return value;
    });
    if (!next || segments.length === before) break;
    seen.add(next);
    body = { continuation: next };
  }
  if (!segments.length) throw new Error('no transcript in the response');
  return segments;
}

// 5. The request behind YouTube's older transcript panel
async function viaTranscriptApi(videoId) {
  const params = findTranscriptParams(videoId) ||
    btoa(String.fromCharCode(10, videoId.length) + videoId);
  const segments = [];
  collectTranscriptSegments(await innertubePost('get_transcript', { params }), segments);
  if (!segments.length) throw new Error('no transcript in the response');
  return segments;
}

// 6. Open YouTube's transcript panel and read it off the page
async function viaTranscriptPanel(videoId) {
  if (new URLSearchParams(location.search).get('v') !== videoId) {
    throw new Error('not on this video\'s page');
  }
  const SEGMENTS = 'ytd-transcript-segment-renderer, transcript-segment-view-model';
  const PANEL = 'ytd-engagement-panel-section-list-renderer[target-id*="transcript"]';
  const read = () => {
    const out = [];
    document.querySelectorAll(SEGMENTS).forEach(el => {
      const clock = el.querySelector('.ytwTranscriptSegmentViewModelTimestamp');
      if (clock) {
        const text = [...el.querySelectorAll('[role="text"]')].map(n => n.textContent).join(' ')
          .replace(/\s+/g, ' ').trim();
        if (text) out.push({ start: parseClock(clock.textContent), text });
        return;
      }
      const lines = (el.innerText || el.textContent || '').split('\n').map(l => l.trim()).filter(Boolean);
      if (!lines.length) return;
      const hasClock = /^\d+(:\d\d)+$/.test(lines[0]);
      const text = (hasClock ? lines.slice(1) : lines).join(' ').replace(/\s+/g, ' ').trim();
      if (text) out.push({ start: hasClock ? parseClock(lines[0]) : 0, text });
    });
    return out.length ? out : null;
  };

  let segments = read();
  let opened = false;
  if (!segments) {
    const BUTTON = 'ytd-video-description-transcript-section-renderer button, button[aria-label="Show transcript"]';
    let open = document.querySelector(BUTTON);
    if (!open) {
      // The button is only built once the description is expanded
      document.querySelector('#description-inline-expander #expand, tp-yt-paper-button#expand')?.click();
      open = await waitFor(() => document.querySelector(BUTTON), 2000, 150);
    }
    if (!open) throw new Error('no "Show transcript" button');
    open.click();
    opened = true;
    segments = await waitFor(read, 5000, 200);
  }
  if (opened) {
    try {
      document.querySelector(`${PANEL} #visibility-button button, ${PANEL} button[aria-label*="Close"]`)?.click();
    } catch (_) { /* leave the panel open */ }
  }
  if (!segments) throw new Error('transcript panel stayed empty');
  return segments;
}

// ─── Main ───

async function getTranscript(videoId, preferLang = 'auto', includeTimestamps = true) {
  if (!videoId) {
    return { success: false, error: 'No video ID found. Please navigate to a YouTube video.' };
  }

  const format = (segments) => segments
    .map(s => includeTimestamps ? `[${formatTime(s.start)}] ${s.text}` : s.text)
    .join('\n');

  const video = getVideoData(videoId);
  const tracks = video?.tracks || [];
  const title = video?.title || '';

  let track;
  if (preferLang && preferLang !== 'auto') {
    track = tracks.find(t => t.languageCode === preferLang) ||
            tracks.find(t => t.languageCode?.startsWith(preferLang));
  }
  if (!track) {
    track = tracks.find(t => t.languageCode === 'en') ||
            tracks.find(t => t.languageCode?.startsWith('en')) ||
            tracks[0];
  }

  if (!track?.baseUrl) {
    // The page has no caption list for this video (not loaded yet, or another
    // video's page). The panel request needs only the video ID.
    try {
      const segments = (await viaPanelApi(videoId)).filter(s => s.text);
      if (segments.length) {
        return { success: true, transcript: format(segments), title,
                 segmentCount: segments.length, language: 'unknown', method: 'panel request' };
      }
    } catch (err) {
      console.debug(LOG, 'Panel request failed with no caption list on the page:', err?.message || err);
    }
    if (!video) {
      return { success: false, error: 'No caption data for this video on the page. Open the video (or refresh it) and try again.' };
    }
    if (!tracks.length) {
      return { success: false, error: 'No captions available for this video. It may not have subtitles, or it may be age-restricted.' };
    }
    return { success: false, error: 'Caption track found but has no URL. Try refreshing the page.' };
  }

  const captionUrl = [
    ['player', viaPlayer],
    ['player token', viaPlayerToken],
    ['direct', viaDirectUrl]
  ];
  const panel = [['panel request', viaPanelApi]];
  // The panel request is one quick call that leaves the player alone, but it
  // returns YouTube's choice of language. When a language is set and the video
  // has it, the caption-URL methods go first because they fetch that exact track.
  const wantsLang = preferLang && preferLang !== 'auto' &&
    (track.languageCode || '').startsWith(preferLang);
  const strategies = [
    ...(wantsLang ? [...captionUrl, ...panel] : [...panel, ...captionUrl]),
    ['transcript request', viaTranscriptApi],
    ['transcript panel', viaTranscriptPanel]
  ];
  const failures = [];

  for (const [name, strategy] of strategies) {
    try {
      const segments = (await strategy(videoId, track)).filter(s => s.text);
      if (!segments.length) throw new Error('no text');
      const transcript = format(segments);
      if (failures.length) console.debug(LOG, `Transcript via ${name}; earlier attempts:`, failures);
      return {
        success: true,
        transcript,
        title,
        segmentCount: segments.length,
        language: track.languageCode || track.name?.simpleText || 'unknown',
        method: name
      };
    } catch (err) {
      failures.push(`${name}: ${err?.message || err}`);
    }
  }

  console.warn(LOG, 'All transcript methods failed:', failures);
  return {
    success: false,
    error: `Could not fetch captions (${failures.join('; ')}). Try refreshing the page.`
  };
}
