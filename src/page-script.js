// YouTube → Claude Transcriber — Page Context Script (MAIN world)
// Extracts caption tracks from YouTube's player and fetches transcript XML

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

async function getPotToken(videoId) {
  try {
    const cacheKey = `yt-caption-potoken-${videoId}`;
    const cached = sessionStorage.getItem(cacheKey);
    if (cached) return cached;

    const ccButton = document.querySelector('.ytp-subtitles-button.ytp-button') ||
                     document.querySelector('button[data-tooltip-target-id="ytp-captions-button"]');
    if (!ccButton) return '';

    performance.clearResourceTimings();
    ccButton.click();
    ccButton.click();

    let pot = null;
    for (let i = 0; i <= 500; i += 50) {
      await new Promise(r => setTimeout(r, 50));
      const entries = performance.getEntriesByType('resource')
        .filter(e => e.name.includes('/api/timedtext?'));
      const entry = entries[entries.length - 1];
      if (entry) {
        try {
          pot = new URL(entry.name).searchParams.get('pot');
          if (pot) break;
        } catch (_) { /* ignore malformed URL */ }
      }
    }

    if (pot) {
      sessionStorage.setItem(cacheKey, pot);
      return pot;
    }
    return '';
  } catch (_) {
    return '';
  }
}

function parseXML(xmlText) {
  const segments = [];
  const regex = /<text\s+start="([^"]*)"(?:\s+dur="([^"]*)")?\s*>([\s\S]*?)<\/text>/g;
  let match;
  while ((match = regex.exec(xmlText)) !== null) {
    segments.push({
      start: parseFloat(match[1] || '0'),
      duration: parseFloat(match[2] || '0'),
      text: decodeXMLEntities(match[3] || '')
    });
  }
  return segments;
}

function decodeXMLEntities(text) {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n)))
    .replace(/\n/g, ' ')
    .trim();
}

function formatTime(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

async function getTranscript(videoId, preferLang = 'auto', includeTimestamps = true) {
  if (!videoId) {
    return { success: false, error: 'No video ID found. Please navigate to a YouTube video.' };
  }

  const video = getVideoData(videoId);
  if (!video) {
    return { success: false, error: 'No caption data for this video on the page. Open the video (or refresh it) and try again.' };
  }

  const { tracks, title } = video;
  if (tracks.length === 0) {
    return { success: false, error: 'No captions available for this video. It may not have subtitles, or it may be age-restricted.' };
  }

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

  const captionUrl = track.baseUrl;
  if (!captionUrl) {
    return { success: false, error: 'Caption track found but has no URL. Try refreshing the page.' };
  }

  const methods = [
    async () => {
      const pot = await getPotToken(videoId);
      let url = captionUrl;
      if (pot) url += `&pot=${pot}&c=WEB`;
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      return await resp.text();
    },
    async () => {
      const resp = await fetch(captionUrl, { credentials: 'omit', headers: { 'Cookie': '' } });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      return await resp.text();
    },
    async () => {
      const pot = await getPotToken(videoId);
      let url = captionUrl + '&fmt=json3';
      if (pot) url += `&pot=${pot}&c=WEB`;
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      const events = data.events?.filter(e => e.segs) || [];
      return events.map(e => ({
        start: (e.tStartMs || 0) / 1000,
        duration: (e.dDurationMs || 0) / 1000,
        text: e.segs.map(s => s.utf8 || '').join('')
      }));
    }
  ];

  for (const method of methods) {
    try {
      const result = await method();
      let segments;

      if (typeof result === 'string') {
        if (!result || result.trim().length === 0) throw new Error('Empty response');
        segments = parseXML(result);
      } else {
        segments = result;
      }

      if (segments && segments.length > 0) {
        const transcript = segments
          .filter(s => s.text && s.text.trim())
          .map(s => includeTimestamps ? `[${formatTime(s.start)}] ${s.text.trim()}` : s.text.trim())
          .join('\n');

        if (!transcript.trim()) throw new Error('Transcript parsed but contained no text');

        return {
          success: true,
          transcript,
          title,
          segmentCount: segments.length,
          language: track.languageCode || track.name?.simpleText || 'unknown'
        };
      }
    } catch (_) {
      // Try next method
    }
  }

  return { success: false, error: 'Could not fetch captions. The video may be age-restricted or region-locked. Try refreshing the page.' };
}
