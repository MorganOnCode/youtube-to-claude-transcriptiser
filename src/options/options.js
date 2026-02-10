// ─── Defaults ───
const DEFAULT_MAIN_PROMPT = `Create an artefact so I can export this in markdown. You are an expert, genius transcriber, and your objective is to provide the most accurate representation of the transcript I provide you, in bullet point form, capturing all key information and details without omitting or paraphrasing any part of the content. You are provided the title and transcript of a Youtube video in triple quotes. Reproduce this YouTube video transcript in text format for the deaf reader. I need the entire content summarised to capture the knowledge without watching the video. Format your output so each "section" of the video is represented. within each section are the bullet points that fully explain the section. DO NOT use terms that would represent the person in the video talking about a topic: eg "PERSON A talks about their experiences." INSTEAD use: "PERSON A talks about their experiences [here will be those experiences, explained]." If your message output stops before completing the entire transcript contents, you must finish the message letting me know and prompting me to continue the task. Finally, Rename this chat to match the video Title I give you. Use plain markdown formatting, and use hyphens and bullet points. Here's the transcript:

Title: "\${title}"
Transcript: "\${transcript}"
URL: "\${url}"`;

const DEFAULT_FOLLOWUPS = [
  "Reduce this down into its core concepts from first principles.",
  "Using everything you know about me, how can I apply these lessons to my life?",
  "Summarise this further into 10 concise takeaways as an executive summary. Make them punchy"
];

const SETTING_DEFAULTS = {
  ytcFollowupsEnabled: true,
  ytcFollowups: [...DEFAULT_FOLLOWUPS],
  ytcAutoSend: true,
  ytcWidgetVisible: true,
  ytcWidgetPosition: 'below-title',
  ytcDefaultLang: 'auto',
  ytcIncludeTimestamps: false,
  ytcShortcut: 'Alt+T'
};

// ─── Toast ───
function showToast(msg = '✓ Saved') {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._t);
  t._t = setTimeout(() => t.classList.remove('show'), 1500);
}

// ─── Nav tabs ───
document.querySelectorAll('.nav-tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.nav-tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById('tab-' + tab.dataset.tab).classList.add('active');
  });
});

// ─── Main prompt ───
const mainEl = document.getElementById('main-prompt');
let saveTimeout;

chrome.storage.local.get('ytcMainPrompt', (data) => {
  mainEl.value = data.ytcMainPrompt || DEFAULT_MAIN_PROMPT;
});

mainEl.addEventListener('input', () => {
  clearTimeout(saveTimeout);
  saveTimeout = setTimeout(() => {
    chrome.storage.local.set({ ytcMainPrompt: mainEl.value });
    showToast();
  }, 600);
});

document.getElementById('main-reset').addEventListener('click', () => {
  mainEl.value = DEFAULT_MAIN_PROMPT;
  chrome.storage.local.set({ ytcMainPrompt: DEFAULT_MAIN_PROMPT });
  showToast('✓ Reset to default');
});

// ─── Follow-up prompts (on Prompts tab, with add/remove/reorder) ───
const listEl = document.getElementById('followup-list');
const addFollowupBtn = document.getElementById('add-followup-btn');
let currentFollowups = [...DEFAULT_FOLLOWUPS];

function renderFollowups(followups) {
  currentFollowups = followups;
  listEl.innerHTML = '';

  followups.forEach((text, i) => {
    const card = document.createElement('div');
    card.className = 'prompt-card';
    card.style.display = 'flex';
    card.style.gap = '10px';
    card.style.alignItems = 'flex-start';

    const content = document.createElement('div');
    content.style.flex = '1';
    content.style.minWidth = '0';

    const label = document.createElement('div');
    label.className = 'prompt-label';
    const labelSpan = document.createElement('span');
    labelSpan.textContent = 'Prompt #' + (i + 1);
    label.appendChild(labelSpan);
    content.appendChild(label);

    const ta = document.createElement('textarea');
    ta.className = 'prompt-textarea';
    ta.placeholder = DEFAULT_FOLLOWUPS[i] || 'Enter follow-up prompt...';
    ta.value = text;
    content.appendChild(ta);

    const actions = document.createElement('div');
    actions.className = 'prompt-actions';
    const resetBtn = document.createElement('button');
    resetBtn.className = 'btn-sm btn-reset';
    resetBtn.textContent = 'Reset Default';
    resetBtn.style.display = DEFAULT_FOLLOWUPS[i] ? '' : 'none';
    actions.appendChild(resetBtn);
    content.appendChild(actions);

    card.appendChild(content);

    // Reorder + delete buttons
    const btns = document.createElement('div');
    btns.style.cssText = 'display:flex;flex-direction:column;gap:3px;padding-top:24px;';

    const upBtn = document.createElement('button');
    upBtn.className = 'btn-icon';
    upBtn.textContent = '↑';
    upBtn.disabled = i === 0;
    upBtn.addEventListener('click', () => {
      [currentFollowups[i - 1], currentFollowups[i]] = [currentFollowups[i], currentFollowups[i - 1]];
      saveFollowups();
    });

    const downBtn = document.createElement('button');
    downBtn.className = 'btn-icon';
    downBtn.textContent = '↓';
    downBtn.disabled = i === followups.length - 1;
    downBtn.addEventListener('click', () => {
      [currentFollowups[i], currentFollowups[i + 1]] = [currentFollowups[i + 1], currentFollowups[i]];
      saveFollowups();
    });

    const delBtn = document.createElement('button');
    delBtn.className = 'btn-icon';
    delBtn.textContent = '×';
    delBtn.style.color = '#e94560';
    delBtn.addEventListener('click', () => {
      currentFollowups.splice(i, 1);
      saveFollowups();
    });

    btns.appendChild(upBtn);
    btns.appendChild(downBtn);
    btns.appendChild(delBtn);
    card.appendChild(btns);

    let ft;
    ta.addEventListener('input', () => {
      clearTimeout(ft);
      ft = setTimeout(() => {
        currentFollowups[i] = ta.value.trim() || '';
        chrome.storage.local.set({ ytcFollowups: currentFollowups });
        showToast();
      }, 600);
    });

    resetBtn.addEventListener('click', () => {
      if (DEFAULT_FOLLOWUPS[i]) {
        currentFollowups[i] = DEFAULT_FOLLOWUPS[i];
        ta.value = DEFAULT_FOLLOWUPS[i];
        chrome.storage.local.set({ ytcFollowups: currentFollowups });
        showToast('✓ Reset to default');
      }
    });

    listEl.appendChild(card);
  });

  addFollowupBtn.disabled = followups.length >= 5;
}

function saveFollowups() {
  chrome.storage.local.set({ ytcFollowups: currentFollowups });
  renderFollowups(currentFollowups);
  showToast();
}

addFollowupBtn.addEventListener('click', () => {
  if (currentFollowups.length < 5) {
    currentFollowups.push('');
    saveFollowups();
  }
});

// Load followups
chrome.storage.local.get('ytcFollowups', (data) => {
  renderFollowups(data.ytcFollowups || [...DEFAULT_FOLLOWUPS]);
});

// ─── Settings Tab ───

chrome.storage.local.get(Object.keys(SETTING_DEFAULTS), (data) => {
  const s = { ...SETTING_DEFAULTS, ...data };

  // Toggles
  document.getElementById('followups-toggle').checked = s.ytcFollowupsEnabled;
  document.getElementById('autosend-toggle').checked = s.ytcAutoSend;
  document.getElementById('widget-visible-toggle').checked = s.ytcWidgetVisible;
  document.getElementById('timestamps-toggle').checked = s.ytcIncludeTimestamps;

  // Widget position radio
  document.querySelectorAll('#widget-position .radio-option').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.value === s.ytcWidgetPosition);
  });

  // Language select
  document.getElementById('default-lang').value = s.ytcDefaultLang;

  // Shortcut
  document.getElementById('shortcut-input').value = s.ytcShortcut;
});

// Toggle bindings
function bindToggle(id, key) {
  document.getElementById(id).addEventListener('change', function() {
    chrome.storage.local.set({ [key]: this.checked });
    showToast();
  });
}
bindToggle('followups-toggle', 'ytcFollowupsEnabled');
bindToggle('autosend-toggle', 'ytcAutoSend');
bindToggle('widget-visible-toggle', 'ytcWidgetVisible');
bindToggle('timestamps-toggle', 'ytcIncludeTimestamps');

// Widget position radio
document.querySelectorAll('#widget-position .radio-option').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#widget-position .radio-option').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    chrome.storage.local.set({ ytcWidgetPosition: btn.dataset.value });
    showToast();
  });
});

// Language select
document.getElementById('default-lang').addEventListener('change', function() {
  chrome.storage.local.set({ ytcDefaultLang: this.value });
  showToast();
});

// Shortcut input
const shortcutInput = document.getElementById('shortcut-input');
shortcutInput.addEventListener('keydown', function(e) {
  e.preventDefault();
  const parts = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  if (e.metaKey) parts.push('Meta');
  const key = e.key;
  if (!['Control', 'Alt', 'Shift', 'Meta'].includes(key)) {
    parts.push(key.length === 1 ? key.toUpperCase() : key);
  }
  if (parts.length > 0 && !['Control', 'Alt', 'Shift', 'Meta'].includes(parts[parts.length - 1])) {
    const combo = parts.join('+');
    this.value = combo;
    chrome.storage.local.set({ ytcShortcut: combo });
    showToast();
  }
});
shortcutInput.addEventListener('click', function() {
  this.value = 'Press keys...';
});
shortcutInput.addEventListener('blur', function() {
  if (this.value === 'Press keys...') {
    chrome.storage.local.get('ytcShortcut', (data) => {
      this.value = data.ytcShortcut || SETTING_DEFAULTS.ytcShortcut;
    });
  }
});
