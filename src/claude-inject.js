// YouTube → Claude Transcriber — Claude.ai Injection
// Injects pending prompt + creates follow-up prompt widget

const DEFAULT_FOLLOWUPS = [
  "Reduce this down into its core concepts from first principles.",
  "Using everything you know about me, how can I apply these lessons to my life?",
  "Summarise this further into 10 concise takeaways as an executive summary. Make them punchy"
];

const STORAGE_KEY = 'ytcFollowups';

function getEditor() {
  return document.querySelector('[contenteditable="true"]')
    || document.querySelector('.ProseMirror')
    || document.querySelector('div[data-placeholder]');
}

// Returns true if the editor holds text afterwards
function injectText(text) {
  const editor = getEditor();
  if (!editor) return false;
  editor.focus();
  const inserted = document.execCommand('insertText', false, text);
  if (!inserted || !editor.textContent || editor.textContent.length < 10) {
    // Build nodes with textContent: transcript text must never be parsed as HTML
    const paragraphs = text.split('\n').map(line => {
      const p = document.createElement('p');
      if (line) p.textContent = line;
      else p.appendChild(document.createElement('br'));
      return p;
    });
    editor.replaceChildren(...paragraphs);
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  }
  return !!editor.textContent?.trim();
}

function sendViaEnter() {
  // Claude's editor can ignore a scripted Enter key, so press its Send button when there is one
  const send = document.querySelector(
    'button[aria-label="Send message"], button[aria-label="Send Message"], button[data-testid="send-button"]');
  if (send && !send.disabled) {
    send.click();
    return;
  }
  const editor = getEditor();
  if (!editor) return;
  editor.focus();
  editor.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true
  }));
}

// ─── Follow-up Widget ───

function createWidget(followups) {
  if (document.querySelector('.ytc-claude-widget')) return;

  const widget = document.createElement('div');
  widget.className = 'ytc-claude-widget';
  widget.innerHTML = `
    <style>
      .ytc-claude-widget {
        position: fixed;
        bottom: 90px;
        right: 20px;
        z-index: 10000;
        font-family: -apple-system, system-ui, 'Segoe UI', sans-serif;
      }
      .ytc-fab {
        width: 44px;
        height: 44px;
        border-radius: 50%;
        background: #e94560;
        color: white;
        border: none;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 20px;
        box-shadow: 0 4px 16px rgba(233, 69, 96, 0.4);
        transition: all 0.2s ease;
      }
      .ytc-fab:hover { background: #ff6b81; transform: scale(1.08); }
      .ytc-fab:active { transform: scale(0.95); }
      .ytc-panel {
        position: absolute;
        bottom: 54px;
        right: 0;
        width: 360px;
        background: #1a1a2e;
        border: 1px solid rgba(233, 69, 96, 0.4);
        border-radius: 12px;
        box-shadow: 0 8px 32px rgba(0,0,0,0.5);
        overflow: hidden;
        display: none;
        flex-direction: column;
      }
      .ytc-panel.ytc-open { display: flex; }
      .ytc-panel-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 12px 16px;
        border-bottom: 1px solid rgba(255,255,255,0.08);
      }
      .ytc-panel-header span { color: #eee; font-size: 14px; font-weight: 600; }
      .ytc-panel-close {
        background: none; border: none; color: #666; cursor: pointer;
        font-size: 18px; padding: 0 4px; transition: color 0.2s;
      }
      .ytc-panel-close:hover { color: #e94560; }
      .ytc-followup-item {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 12px 16px;
        cursor: pointer;
        transition: background 0.15s;
        border-bottom: 1px solid rgba(255,255,255,0.04);
      }
      .ytc-followup-item:last-child { border-bottom: none; }
      .ytc-followup-item:hover { background: rgba(233, 69, 96, 0.08); }
      .ytc-followup-item:active { background: rgba(233, 69, 96, 0.15); }
      .ytc-followup-num {
        background: #e94560;
        color: white;
        width: 22px; height: 22px;
        border-radius: 6px;
        display: flex; align-items: center; justify-content: center;
        font-size: 11px; font-weight: 700; flex-shrink: 0;
      }
      .ytc-followup-text {
        flex: 1; color: #ccc; font-size: 13px; line-height: 1.4;
      }
      .ytc-followup-item:hover .ytc-followup-text { color: #eee; }
      .ytc-edit-btn {
        background: none; border: none; color: #555; cursor: pointer;
        padding: 4px; font-size: 13px; flex-shrink: 0; transition: color 0.2s;
      }
      .ytc-edit-btn:hover { color: #e94560; }
      .ytc-edit-overlay {
        position: fixed; inset: 0; background: rgba(0,0,0,0.6);
        z-index: 10001; display: flex; align-items: center; justify-content: center;
      }
      .ytc-edit-modal {
        background: #1a1a2e;
        border: 1px solid rgba(233, 69, 96, 0.4);
        border-radius: 12px; padding: 24px; width: 420px;
        box-shadow: 0 8px 32px rgba(0,0,0,0.5);
      }
      .ytc-edit-modal h3 { color: #eee; font-size: 16px; margin-bottom: 12px; }
      .ytc-edit-modal textarea {
        width: 100%; height: 80px; background: #0f0f23; color: #eee;
        border: 1px solid #333; border-radius: 8px; padding: 10px;
        font-size: 13px; font-family: inherit; resize: vertical; margin-bottom: 12px;
      }
      .ytc-edit-modal textarea::placeholder { color: #555; }
      .ytc-edit-modal textarea:focus { outline: none; border-color: #e94560; }
      .ytc-edit-actions { display: flex; gap: 8px; justify-content: flex-end; }
      .ytc-edit-actions button {
        padding: 8px 16px; border-radius: 8px; border: none;
        font-size: 13px; cursor: pointer; font-weight: 600;
      }
      .ytc-modal-save { background: #e94560; color: white; }
      .ytc-modal-save:hover { background: #ff6b81; }
      .ytc-modal-cancel { background: #333; color: #ccc; }
      .ytc-modal-cancel:hover { background: #444; }
      .ytc-modal-reset { background: none; border: 1px solid #444 !important; color: #888; }
      .ytc-modal-reset:hover { color: #e94560; border-color: #e94560 !important; }
    </style>
    <div class="ytc-panel">
      <div class="ytc-panel-header">
        <span>⚡ Follow-up Prompts</span>
        <button class="ytc-panel-close">✕</button>
      </div>
      <div class="ytc-panel-list"></div>
      <div class="ytc-panel-footer">Close this tab to dismiss · Toggle in extension settings</div>
    </div>
    <button class="ytc-fab" title="Follow-up prompts">⚡</button>
    <style>
      .ytc-panel-footer {
        padding: 8px 16px;
        border-top: 1px solid rgba(255,255,255,0.06);
        text-align: center;
        font-size: 10px;
        color: #555;
      }
    </style>
  `;

  const panel = widget.querySelector('.ytc-panel');
  const fab = widget.querySelector('.ytc-fab');
  const list = widget.querySelector('.ytc-panel-list');

  fab.addEventListener('click', () => panel.classList.toggle('ytc-open'));
  widget.querySelector('.ytc-panel-close').addEventListener('click', () => panel.classList.remove('ytc-open'));

  followups.forEach((text, i) => {
    const item = document.createElement('div');
    item.className = 'ytc-followup-item';
    item.innerHTML = `
      <span class="ytc-followup-num">${i + 1}</span>
      <span class="ytc-followup-text">${escapeHtml(text)}</span>
      <button class="ytc-edit-btn" title="Edit">✏️</button>
    `;
    item.addEventListener('click', (e) => {
      if (e.target.closest('.ytc-edit-btn')) return;
      injectText(text);
      setTimeout(sendViaEnter, 500);
      panel.classList.remove('ytc-open');
    });
    item.querySelector('.ytc-edit-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      openEditModal(i, followups);
    });
    list.appendChild(item);
  });

  document.body.appendChild(widget);
}

function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function openEditModal(index, followups) {
  const existing = document.querySelector('.ytc-edit-overlay');
  if (existing) existing.remove();

  // Only the first few follow-ups have a built-in default
  const def = DEFAULT_FOLLOWUPS[index] || '';

  const overlay = document.createElement('div');
  overlay.className = 'ytc-edit-overlay';
  overlay.innerHTML = `
    <div class="ytc-edit-modal">
      <h3>Edit Follow-up Prompt #${index + 1}</h3>
      <textarea></textarea>
      <div class="ytc-edit-actions">
        <button class="ytc-modal-reset">Reset Default</button>
        <button class="ytc-modal-cancel">Cancel</button>
        <button class="ytc-modal-save">Save</button>
      </div>
    </div>
  `;

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove();
  });

  overlay.querySelector('.ytc-modal-cancel').addEventListener('click', () => overlay.remove());

  const textarea = overlay.querySelector('textarea');
  textarea.placeholder = def || 'Enter follow-up prompt...';
  textarea.value = followups[index] !== def ? followups[index] : '';

  const resetBtn = overlay.querySelector('.ytc-modal-reset');
  if (!def) resetBtn.style.display = 'none';

  resetBtn.addEventListener('click', () => {
    followups[index] = def;
    chrome.storage.local.set({ [STORAGE_KEY]: followups });
    overlay.remove();
    refreshWidget(followups);
  });

  overlay.querySelector('.ytc-modal-save').addEventListener('click', () => {
    const val = textarea.value.trim();
    followups[index] = val || def || followups[index];
    chrome.storage.local.set({ [STORAGE_KEY]: followups });
    overlay.remove();
    refreshWidget(followups);
  });

  document.body.appendChild(overlay);
  overlay.querySelector('textarea').focus();
}

function refreshWidget(followups) {
  document.querySelector('.ytc-claude-widget')?.remove();
  createWidget(followups);
}

// ─── Init ───

(async function() {
  // The background worker knows whether this tab was opened by a transcription
  const tab = await new Promise(r => chrome.runtime.sendMessage({ action: 'getTabState' }, r));

  // Handle pending prompt injection
  if (tab?.prompt) {
    const prompt = tab.prompt;

    const maxWait = 15000;
    const interval = 300;
    let elapsed = 0;

    const autoSendData = await chrome.storage.local.get('ytcAutoSend');
    const autoSend = autoSendData.ytcAutoSend !== false;

    const tryInject = setInterval(() => {
      elapsed += interval;
      const editor = getEditor();
      if (editor) {
        clearInterval(tryInject);
        // Discard the prompt only once it is in the editor; otherwise a reload retries
        if (!injectText(prompt)) {
          console.warn('[YTC] Could not paste the prompt. Reload the tab to retry.');
          return;
        }
        chrome.runtime.sendMessage({ action: 'promptDelivered' });
        if (autoSend) setTimeout(sendViaEnter, 1000);
        return;
      }
      if (elapsed >= maxWait) {
        clearInterval(tryInject);
        console.warn('[YTC] Could not find Claude editor after', maxWait, 'ms. Reload the tab to retry.');
      }
    }, interval);
  }

  // Only show follow-up widget if enabled + on the tab opened by transcription
  const settings = await chrome.storage.local.get(['ytcFollowupsEnabled', STORAGE_KEY]);
  if (tab?.isYtcTab && settings.ytcFollowupsEnabled !== false) {
    const followups = settings[STORAGE_KEY] || [...DEFAULT_FOLLOWUPS];
    setTimeout(() => createWidget(followups), 2000);
  }
})();
