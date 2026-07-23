/* ==========================================================================
   QUIZZER - FRONTEND APPLICATION CLIENT & ANTI-CHEAT ENGINE
   ========================================================================== */

document.addEventListener('DOMContentLoaded', () => {
  
  // App State
  let adminToken = localStorage.getItem('quizzer_admin_token') || null;
  let currentQuizSession = null;
  let currentQuestionIndex = 0;
  let selectedOptionId = null;
  let questionStartTime = 0;
  let questionTimerInterval = null;
  let focusLossStartTime = 0;
  let focusLossWarnings = 0;

  // DOM Views
  const views = {
    join: document.getElementById('view-join'),
    quiz: document.getElementById('view-quiz'),
    results: document.getElementById('view-results'),
    adminLogin: document.getElementById('view-admin-login'),
    adminDashboard: document.getElementById('view-admin-dashboard')
  };

  // Nav Buttons
  const adminNavBtn = document.getElementById('admin-nav-btn');
  const logoutAdminBtn = document.getElementById('logout-admin-btn');
  const themeModal = document.getElementById('theme-modal');

  // Initialize
  initApp();

  async function initApp() {
    loadActiveBackgroundTheme();
    setupEventListeners();
    checkAdminAuth();
  }

  function showView(viewName) {
    Object.keys(views).forEach(v => views[v].classList.remove('active'));
    if (views[viewName]) views[viewName].classList.add('active');
    if (viewName === 'adminDashboard' && adminToken) {
      loadAdminDashboardData();
    }
  }

  function checkAdminAuth() {
    if (adminToken) {
      adminNavBtn.style.display = 'none';
      logoutAdminBtn.style.display = 'inline-flex';
    } else {
      adminNavBtn.style.display = 'inline-flex';
      logoutAdminBtn.style.display = 'none';
    }
  }

  // ----------------------------------------------------
  // 1. DYNAMIC BACKGROUND THEME & OVERLAY CONTROLLER
  // ----------------------------------------------------
  async function loadActiveBackgroundTheme() {
    try {
      const res = await fetch('/api/admin/media');
      const data = await res.json();
      if (data.activeMedia) {
        applyBackgroundMedia(data.activeMedia);
      }
    } catch (e) {
      console.warn('Could not fetch active theme media:', e);
    }
  }

  function applyBackgroundMedia(media) {
    if (!media) return;
    const videoEl = document.getElementById('bg-video-element');
    const imageEl = document.getElementById('bg-image-element');
    const filePath = media.file_path || media.mediaUrl || media.filePath;
    const mimeType = media.mime_type || media.mimeType || '';

    if (!filePath) return;

    const isVideo = mimeType.startsWith('video/') || filePath.match(/\.(mp4|webm|ogg|mov)$/i);

    if (isVideo) {
      videoEl.src = filePath;
      videoEl.style.display = 'block';
      imageEl.style.display = 'none';
      videoEl.play().catch(() => {});
    } else {
      imageEl.src = filePath;
      imageEl.style.display = 'block';
      videoEl.style.display = 'none';
    }

    // Apply Pitch-Black Overlay Custom Variables
    const opacity = media.overlay_opacity ?? media.overlayOpacity ?? 0.85;
    const color = media.overlay_color || media.overlayColor || '#000000';
    const blur = media.overlay_blur_px ?? media.overlayBlurPx ?? 8;

    document.documentElement.style.setProperty('--overlay-opacity', opacity);
    document.documentElement.style.setProperty('--overlay-color', color);
    document.documentElement.style.setProperty('--overlay-blur', `${blur}px`);

    // Sync modal sliders
    const opacityRange = document.getElementById('overlay-opacity-range');
    const colorPicker = document.getElementById('overlay-color-picker');
    const blurRange = document.getElementById('overlay-blur-range');
    if (opacityRange) {
      opacityRange.value = opacity;
      document.getElementById('opacity-val').textContent = opacity;
    }
    if (colorPicker) colorPicker.value = color;
    if (blurRange) {
      blurRange.value = blur;
      document.getElementById('blur-val').textContent = blur;
    }
  }

  // ----------------------------------------------------
  // 2. PARTICIPANT JOIN & QUIZ RUNNER
  // ----------------------------------------------------
  function setupEventListeners() {
    
    // Join Form Submit
    document.getElementById('join-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = document.getElementById('join-code-input').value.trim().toUpperCase();
      const name = document.getElementById('participant-name-input').value.trim();
      const errEl = document.getElementById('join-error-msg');
      errEl.style.display = 'none';

      try {
        // Validate Code First
        const valRes = await fetch(`/api/session/validate/${code}`);
        const valData = await valRes.json();

        if (!valData.valid) {
          errEl.textContent = valData.error || 'Invalid session code.';
          errEl.style.display = 'block';
          return;
        }

        // Apply Session Theme if present
        if (valData.themeOverlay) {
          applyBackgroundMedia(valData.themeOverlay);
        }

        // Join Session
        const joinRes = await fetch('/api/session/join', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code, participantName: name })
        });
        const joinData = await joinRes.json();

        if (!joinData.success) {
          errEl.textContent = joinData.error || 'Failed to join session.';
          errEl.style.display = 'block';
          return;
        }

        // Setup Quiz Session State
        currentQuizSession = joinData;
        currentQuestionIndex = 0;
        focusLossWarnings = 0;

        // Activate Focus Loss Anti-Cheat if enabled
        if (joinData.strictFocusMode !== 'OFF') {
          setupAntiCheatEngine();
          document.getElementById('anti-cheat-banner').style.display = 'flex';
        } else {
          document.getElementById('anti-cheat-banner').style.display = 'none';
        }

        showView('quiz');
        renderCurrentQuestion();

      } catch (err) {
        errEl.textContent = 'Network error connecting to Quizzer server.';
        errEl.style.display = 'block';
      }
    });

    // Option Submit
    document.getElementById('submit-answer-btn').addEventListener('click', () => {
      submitCurrentAnswer();
    });

    // Admin Nav
    adminNavBtn.addEventListener('click', () => {
      if (adminToken) {
        showView('adminDashboard');
        loadAdminDashboardData();
      } else {
        showView('adminLogin');
      }
    });

    logoutAdminBtn.addEventListener('click', () => {
      adminToken = null;
      localStorage.removeItem('quizzer_admin_token');
      checkAdminAuth();
      showView('join');
    });

    // Admin Login Form
    document.getElementById('admin-login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = document.getElementById('admin-code-input').value;
      const errEl = document.getElementById('admin-login-error');
      errEl.style.display = 'none';

      try {
        const res = await fetch('/api/admin/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ adminCode: code })
        });
        const data = await res.json();

        if (data.success) {
          adminToken = data.token;
          localStorage.setItem('quizzer_admin_token', adminToken);
          checkAdminAuth();
          showView('adminDashboard');
          loadAdminDashboardData();
        } else {
          errEl.textContent = data.error || 'Invalid admin code.';
          errEl.style.display = 'block';
        }
      } catch (err) {
        errEl.textContent = 'Server error during authentication.';
        errEl.style.display = 'block';
      }
    });

    // Admin Theme Modal Open/Close
    document.getElementById('open-theme-modal-btn').addEventListener('click', () => {
      themeModal.style.display = 'flex';
    });
    document.getElementById('close-theme-modal-btn').addEventListener('click', () => {
      themeModal.style.display = 'none';
    });

    // Theme Sliders Live Preview
    const opacityRange = document.getElementById('overlay-opacity-range');
    opacityRange.addEventListener('input', (e) => {
      document.getElementById('opacity-val').textContent = e.target.value;
      document.documentElement.style.setProperty('--overlay-opacity', e.target.value);
    });

    const blurRange = document.getElementById('overlay-blur-range');
    blurRange.addEventListener('input', (e) => {
      document.getElementById('blur-val').textContent = e.target.value;
      document.documentElement.style.setProperty('--overlay-blur', `${e.target.value}px`);
    });

    const colorPicker = document.getElementById('overlay-color-picker');
    colorPicker.addEventListener('input', (e) => {
      document.documentElement.style.setProperty('--overlay-color', e.target.value);
    });

    // Save Theme Upload
    document.getElementById('theme-upload-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fileInput = document.getElementById('theme-media-file');
      if (!fileInput.files[0]) {
        alert('Please select a video or image file to upload.');
        return;
      }

      const formData = new FormData();
      formData.append('mediaFile', fileInput.files[0]);
      formData.append('overlayOpacity', opacityRange.value);
      formData.append('overlayColor', colorPicker.value);
      formData.append('overlayBlurPx', blurRange.value);

      try {
        const res = await fetch('/api/admin/media/upload', {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${adminToken}` },
          body: formData
        });
        const data = await res.json();
        if (data.success) {
          alert('Background theme & readability overlay applied!');
          themeModal.style.display = 'none';
          loadActiveBackgroundTheme();
        } else {
          alert(data.error || 'Failed to upload media.');
        }
      } catch (err) {
        alert('Failed to upload background media.');
      }
    });

    // Dynamic Option Builder Logic
    const addOptBtn = document.getElementById('add-option-row-btn');
    const optContainer = document.getElementById('options-builder-container');
    const optionLabels = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];

    addOptBtn.addEventListener('click', () => {
      const currentRows = optContainer.querySelectorAll('.option-builder-row');
      if (currentRows.length >= optionLabels.length) {
        alert('Maximum 10 options per question allowed.');
        return;
      }
      const newIdx = currentRows.length;
      const label = optionLabels[newIdx];

      const row = document.createElement('div');
      row.className = 'option-builder-row';
      row.style.cssText = 'display: flex; gap: 0.5rem; align-items: center;';
      row.innerHTML = `
        <input type="radio" name="correct-opt-radio" value="${newIdx}">
        <input type="text" class="input-field opt-text-input" placeholder="Option ${label}" required>
        <button type="button" class="btn btn-secondary remove-opt-btn" style="padding: 0.3rem 0.6rem; color: var(--danger); font-size: 0.8rem;">✕</button>
      `;

      row.querySelector('.remove-opt-btn').addEventListener('click', () => {
        row.remove();
        reindexOptionRows();
      });

      optContainer.appendChild(row);
    });

    function reindexOptionRows() {
      const rows = optContainer.querySelectorAll('.option-builder-row');
      rows.forEach((row, idx) => {
        const radio = row.querySelector('input[type="radio"]');
        const input = row.querySelector('.opt-text-input');
        radio.value = idx;
        input.placeholder = `Option ${optionLabels[idx] || (idx + 1)}`;
      });
    }

    // Create Collection
    document.getElementById('create-collection-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = document.getElementById('coll-title-input').value;
      const description = document.getElementById('coll-desc-input').value;

      try {
        const res = await fetch('/api/admin/collections', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${adminToken}`
          },
          body: JSON.stringify({ title, description })
        });
        const data = await res.json();
        if (data.success) {
          document.getElementById('coll-title-input').value = '';
          document.getElementById('coll-desc-input').value = '';
          loadAdminDashboardData();
        }
      } catch (err) {
        alert('Error creating quiz collection.');
      }
    });

    // Add Question
    document.getElementById('add-question-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const collectionId = document.getElementById('q-coll-select').value;
      const questionText = document.getElementById('q-text-input').value;
      const points = document.getElementById('q-points-input').value;
      const timeLimitSec = document.getElementById('q-time-input').value;
      const mediaFile = document.getElementById('q-media-file').files[0];

      const optInputs = document.querySelectorAll('.opt-text-input');
      const selectedRadio = document.querySelector('input[name="correct-opt-radio"]:checked').value;

      const options = Array.from(optInputs).map((inp, idx) => ({
        text: inp.value,
        isCorrect: idx === parseInt(selectedRadio, 10)
      }));

      const formData = new FormData();
      formData.append('collectionId', collectionId);
      formData.append('questionText', questionText);
      formData.append('points', points);
      formData.append('timeLimitSec', timeLimitSec);
      formData.append('optionsJson', JSON.stringify(options));
      if (mediaFile) formData.append('mediaFile', mediaFile);

      try {
        const res = await fetch('/api/admin/questions', {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${adminToken}` },
          body: formData
        });
        const data = await res.json();
        if (data.success) {
          alert('Question added successfully!');
          // Reset all form view variables
          document.getElementById('q-text-input').value = '';
          document.getElementById('q-points-input').value = '10';
          document.getElementById('q-time-input').value = '30';
          document.getElementById('q-media-file').value = '';
          
          // Reset options builder back to default 2 clean options
          const optsContainer = document.getElementById('options-builder-container');
          if (optsContainer) {
            optsContainer.innerHTML = `
              <div class="option-builder-row" style="display: flex; gap: 0.5rem; align-items: center;">
                <input type="radio" name="correct-opt-radio" checked value="0">
                <input type="text" class="input-field opt-text-input" placeholder="Option A" required>
              </div>
              <div class="option-builder-row" style="display: flex; gap: 0.5rem; align-items: center;">
                <input type="radio" name="correct-opt-radio" value="1">
                <input type="text" class="input-field opt-text-input" placeholder="Option B" required>
              </div>
            `;
          }

          loadAdminDashboardData();
        }
      } catch (err) {
        alert('Failed to add question.');
      }
    });

    // Unlimited Session Restart Code Generator
    document.getElementById('gen-code-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const collectionId = document.getElementById('code-coll-select').value;
      const maxParticipants = document.getElementById('max-participants-input').value;
      const strictFocusMode = document.getElementById('focus-mode-select').value;

      try {
        const res = await fetch('/api/admin/session/generate', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${adminToken}`
          },
          body: JSON.stringify({ collectionId, maxParticipants, strictFocusMode })
        });
        const data = await res.json();
        if (data.success) {
          alert(`Fresh Session Code Generated: ${data.code} (Run #${data.sessionRunIndex})`);
          loadAdminDashboardData();
        }
      } catch (err) {
        alert('Failed to generate session code.');
      }
    });

    // Analytics Inspector
    document.getElementById('fetch-analytics-btn').addEventListener('click', async () => {
      const code = document.getElementById('analytics-code-input').value.trim();
      if (!code) return;

      try {
        const res = await fetch(`/api/admin/analytics/${code}`, {
          headers: { 'Authorization': `Bearer ${adminToken}` }
        });
        const data = await res.json();

        if (res.ok) {
          renderAnalyticsData(data);
        } else {
          alert(data.error || 'Failed to fetch analytics');
        }
      } catch (e) {
        alert('Error loading session analytics.');
      }
    });

    document.getElementById('back-to-join-btn').addEventListener('click', () => {
      showView('join');
    });
  }

  // ----------------------------------------------------
  // 3. QUIZ RUNNER INTERACTIVE RENDERER
  // ----------------------------------------------------
  function renderCurrentQuestion() {
    const qList = currentQuizSession.questions;
    if (currentQuestionIndex >= qList.length) {
      finishQuiz();
      return;
    }

    const q = qList[currentQuestionIndex];
    selectedOptionId = null;
    document.getElementById('submit-answer-btn').disabled = true;

    // Set Progress
    document.getElementById('question-progress').textContent = `Question ${currentQuestionIndex + 1} of ${qList.length}`;
    document.getElementById('question-text').textContent = q.question_text;

    // Handle Media Attachment
    const mediaContainer = document.getElementById('question-media-container');
    const mediaImg = document.getElementById('question-media-image');
    const mediaAudio = document.getElementById('question-media-audio');

    if (q.media_type === 'IMAGE' && q.media_url) {
      mediaImg.src = q.media_url;
      mediaImg.style.display = 'block';
      mediaAudio.style.display = 'none';
      mediaContainer.style.display = 'block';
    } else if (q.media_type === 'AUDIO' && q.media_url) {
      mediaAudio.src = q.media_url;
      mediaAudio.style.display = 'block';
      mediaImg.style.display = 'none';
      mediaContainer.style.display = 'block';
    } else {
      mediaContainer.style.display = 'none';
    }

    // Render Options Grid
    const optionsContainer = document.getElementById('options-container');
    optionsContainer.innerHTML = '';

    const alphabet = ['A', 'B', 'C', 'D', 'E'];
    q.options.forEach((opt, idx) => {
      const card = document.createElement('div');
      card.className = 'option-card';
      card.innerHTML = `
        <div class="option-badge">${alphabet[idx] || (idx+1)}</div>
        <div>${opt.option_text}</div>
      `;
      card.addEventListener('click', () => {
        document.querySelectorAll('.option-card').forEach(c => c.classList.remove('selected'));
        card.classList.add('selected');
        selectedOptionId = opt.id;
        document.getElementById('submit-answer-btn').disabled = false;
      });
      optionsContainer.appendChild(card);
    });

    // Question Timer Countdown
    questionStartTime = Date.now();
    let timeLeftSec = q.time_limit_sec || 30;
    const timerBadge = document.getElementById('question-timer-badge');
    timerBadge.textContent = `⏱️ ${timeLeftSec}s`;

    if (questionTimerInterval) clearInterval(questionTimerInterval);

    questionTimerInterval = setInterval(() => {
      timeLeftSec--;
      timerBadge.textContent = `⏱️ ${timeLeftSec}s`;
      if (timeLeftSec <= 0) {
        clearInterval(questionTimerInterval);
        submitCurrentAnswer(); // Auto-submit when time expires
      }
    }, 1000);
  }

  async function submitCurrentAnswer() {
    if (questionTimerInterval) clearInterval(questionTimerInterval);
    const timeTakenMs = Date.now() - questionStartTime;
    const q = currentQuizSession.questions[currentQuestionIndex];

    try {
      await fetch('/api/session/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionCodeId: currentQuizSession.sessionCodeId,
          code: currentQuizSession.code,
          participantName: currentQuizSession.participantName,
          questionId: q.id,
          selectedOptionId: selectedOptionId || '',
          timeTakenMs
        })
      });
    } catch (e) {
      console.error('Error submitting answer:', e);
    }

    currentQuestionIndex++;
    renderCurrentQuestion();
  }

  async function finishQuiz() {
    showView('results');
    // Fetch live leaderboard rankings from Valkey
    try {
      const res = await fetch(`/api/session/leaderboard/${currentQuizSession.code}`);
      const data = await res.json();
      
      const tbody = document.getElementById('leaderboard-body');
      tbody.innerHTML = '';

      let userScore = 0;
      data.leaderboard.forEach((entry, idx) => {
        if (entry.name === currentQuizSession.participantName) userScore = entry.score;
        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td class="rank-badge rank-${idx+1}">#${idx+1}</td>
          <td>${entry.name}</td>
          <td style="font-weight: 700;">${entry.score} pts</td>
        `;
        tbody.appendChild(tr);
      });

      document.getElementById('user-final-score').textContent = `Score: ${userScore} Pts`;
    } catch (e) {
      console.error('Error loading leaderboard:', e);
    }
  }

  // ----------------------------------------------------
  // 4. FOCUS LOSS ANTI-CHEAT MONITORING ENGINE
  // ----------------------------------------------------
  function setupAntiCheatEngine() {
    document.addEventListener('visibilitychange', handleFocusLoss);
    window.addEventListener('blur', handleFocusLoss);
  }

  function handleFocusLoss() {
    if (document.hidden || !document.hasFocus()) {
      focusLossStartTime = Date.now();
      focusLossWarnings++;
      document.getElementById('focus-warning-count').textContent = `Warnings: ${focusLossWarnings}`;
    } else if (focusLossStartTime > 0) {
      const durationOffscreenMs = Date.now() - focusLossStartTime;
      focusLossStartTime = 0;

      // Report Focus Loss to Backend
      if (currentQuizSession) {
        fetch('/api/session/focus-loss', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionCodeId: currentQuizSession.sessionCodeId,
            participantName: currentQuizSession.participantName,
            durationOffscreenMs
          })
        });
      }
    }
  }

  // ----------------------------------------------------
  // 5. ADMIN DASHBOARD CONTROLLER
  // ----------------------------------------------------
  async function loadAdminDashboardData() {
    try {
      const res = await fetch('/api/admin/collections', {
        headers: { 'Authorization': `Bearer ${adminToken}` }
      });
      const data = await res.json();

      const qCollSelect = document.getElementById('q-coll-select');
      const codeCollSelect = document.getElementById('code-coll-select');
      const collectionsList = document.getElementById('collections-list');

      const prevQColl = qCollSelect.value;
      const prevCodeColl = codeCollSelect.value;

      qCollSelect.innerHTML = '<option value="">Select Quiz Collection</option>';
      codeCollSelect.innerHTML = '<option value="">Select Quiz Collection</option>';
      collectionsList.innerHTML = '';

      const collections = data.collections || [];

      if (collections.length === 0) {
        collectionsList.innerHTML = '<div style="color: var(--text-muted); font-size: 0.85rem; text-align: center; padding: 1rem; border: 1px dashed var(--card-border); border-radius: var(--radius-sm);">No quiz collections yet. Create one above!</div>';
        return;
      }

      collections.forEach(coll => {
        const questionCount = coll.questionCount || 0;
        const sessionCodes = Array.isArray(coll.sessionCodes) ? coll.sessionCodes : [];

        const opt1 = document.createElement('option');
        opt1.value = coll.id;
        opt1.textContent = `${coll.title} (${questionCount} Questions)`;
        qCollSelect.appendChild(opt1);

        const opt2 = document.createElement('option');
        opt2.value = coll.id;
        opt2.textContent = coll.title;
        codeCollSelect.appendChild(opt2);

        const card = document.createElement('div');
        card.style.cssText = 'padding: 0.8rem; background: rgba(255,255,255,0.05); border-radius: var(--radius-sm); margin-bottom: 0.6rem; border: 1px solid var(--card-border); position: relative;';
        
        const activeCodesText = sessionCodes.map(sc => `<span class="rank-badge">${sc.code} (Run #${sc.session_run_index})</span>`).join(', ') || 'No active session codes';
        
        card.innerHTML = `
          <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 0.5rem;">
            <div>
              <strong style="font-size: 1rem; color: var(--text-main);">${coll.title}</strong>
              <span style="font-size: 0.75rem; color: var(--primary); background: rgba(168,85,247,0.15); padding: 0.1rem 0.4rem; border-radius: 4px; margin-left: 0.4rem;">${questionCount} Qs</span>
              <p style="font-size: 0.8rem; color: var(--text-muted); margin: 0.2rem 0 0 0;">${coll.description || 'No description'}</p>
            </div>
            <div style="display: flex; gap: 0.4rem;">
              <button class="btn btn-secondary view-qs-btn" data-id="${coll.id}" style="padding: 0.25rem 0.5rem; font-size: 0.75rem;">👁️ View Qs</button>
              <button class="btn btn-secondary delete-coll-btn" data-id="${coll.id}" style="padding: 0.25rem 0.5rem; font-size: 0.75rem; color: var(--danger); border-color: rgba(239,68,68,0.3);">🗑️ Delete</button>
            </div>
          </div>
          <div style="font-size: 0.8rem; color: var(--text-muted); margin-top: 0.5rem; border-top: 1px dashed rgba(255,255,255,0.1); padding-top: 0.4rem;">Active Session Codes: ${activeCodesText}</div>
        `;

        card.querySelector('.view-qs-btn').addEventListener('click', () => {
          openQuestionsInspector(coll);
        });

        card.querySelector('.delete-coll-btn').addEventListener('click', async () => {
          if (!confirm(`Are you sure you want to delete collection "${coll.title}"?`)) return;
          try {
            const delRes = await fetch(`/api/admin/collections/${coll.id}`, {
              method: 'DELETE',
              headers: { 'Authorization': `Bearer ${adminToken}` }
            });
            const delData = await delRes.json();
            if (delData.success) {
              loadAdminDashboardData();
            } else {
              alert('Failed to delete collection.');
            }
          } catch (e) {
            alert('Error deleting collection.');
          }
        });

        collectionsList.appendChild(card);
      });

      if (prevQColl) qCollSelect.value = prevQColl;
      if (prevCodeColl) codeCollSelect.value = prevCodeColl;

    } catch (err) {
      console.error('Error loading collections:', err);
    }
  }

  // ----------------------------------------------------
  // QUESTION INSPECTOR & EDITOR CONTROLLER
  // ----------------------------------------------------
  let currentInspectorColl = null;

  async function openQuestionsInspector(coll) {
    currentInspectorColl = coll;
    const modal = document.getElementById('questions-inspector-modal');
    document.getElementById('inspector-coll-title').textContent = `📝 ${coll.title}`;
    document.getElementById('inspector-coll-desc').textContent = coll.description || 'Collection Questions Inspector';
    modal.style.display = 'flex';
    await fetchAndRenderInspectorQuestions();
  }

  async function fetchAndRenderInspectorQuestions() {
    if (!currentInspectorColl) return;
    const container = document.getElementById('inspector-questions-container');
    container.innerHTML = '<div style="text-align: center; color: var(--text-muted); padding: 1.5rem;">Loading questions...</div>';

    try {
      const res = await fetch(`/api/admin/collections/${currentInspectorColl.id}/questions`, {
        headers: { 'Authorization': `Bearer ${adminToken}` }
      });
      const data = await res.json();
      const questions = data.questions || [];

      if (questions.length === 0) {
        container.innerHTML = '<div style="text-align: center; color: var(--text-muted); padding: 1.5rem; border: 1px dashed var(--card-border); border-radius: var(--radius-sm);">No questions found in this collection. Add questions using the panel on the dashboard!</div>';
        return;
      }

      container.innerHTML = '';
      questions.forEach((q, index) => {
        const qCard = document.createElement('div');
        qCard.style.cssText = 'padding: 0.9rem; background: rgba(255,255,255,0.04); border-radius: var(--radius-sm); border: 1px solid var(--card-border); transition: all 0.2s ease;';
        
        const optionsHtml = (q.options || []).map(opt => `
          <div style="font-size: 0.85rem; padding: 0.35rem 0.6rem; border-radius: 4px; background: ${opt.is_correct ? 'rgba(34,197,94,0.15)' : 'rgba(255,255,255,0.02)'}; border: 1px solid ${opt.is_correct ? 'rgba(34,197,94,0.35)' : 'rgba(255,255,255,0.05)'}; color: ${opt.is_correct ? '#4ade80' : 'var(--text-main)'};">
            ${opt.is_correct ? '✅' : '⚪'} ${opt.option_text}
          </div>
        `).join('');

        const isFirst = index === 0;
        const isLast = index === questions.length - 1;

        qCard.innerHTML = `
          <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 0.8rem; flex-wrap: wrap;">
            <div style="flex: 1; min-width: 240px;">
              <span style="font-size: 0.8rem; color: var(--primary); font-weight: 700;">Q${index + 1}.</span>
              <strong style="font-size: 0.95rem; color: var(--text-main); margin-left: 0.3rem;">${q.question_text}</strong>
              <div style="margin-top: 0.4rem; font-size: 0.75rem; color: var(--text-muted); display: flex; gap: 0.4rem; flex-wrap: wrap;">
                <span class="rank-badge">⚡ ${q.points || 10} pts</span>
                <span class="rank-badge">⏱️ ${q.time_limit_sec || 30}s</span>
                ${q.media_url ? `<span class="rank-badge" style="color: #60a5fa; border-color: rgba(96,165,250,0.3);">📎 Media</span>` : ''}
              </div>
            </div>
            <div style="display: flex; gap: 0.3rem; align-items: center;">
              <button class="btn btn-secondary move-up-btn" ${isFirst ? 'disabled style="opacity: 0.3; cursor: not-allowed; padding: 0.25rem 0.45rem; font-size: 0.75rem;"' : 'style="padding: 0.25rem 0.45rem; font-size: 0.75rem;"'} title="Move Up">▲</button>
              <button class="btn btn-secondary move-down-btn" ${isLast ? 'disabled style="opacity: 0.3; cursor: not-allowed; padding: 0.25rem 0.45rem; font-size: 0.75rem;"' : 'style="padding: 0.25rem 0.45rem; font-size: 0.75rem;"'} title="Move Down">▼</button>
              <button class="btn btn-secondary preview-q-btn" style="padding: 0.25rem 0.5rem; font-size: 0.75rem; color: #38bdf8; border-color: rgba(56,189,248,0.3);">👁️ Preview</button>
              <button class="btn btn-secondary edit-q-btn" style="padding: 0.25rem 0.5rem; font-size: 0.75rem;">✏️ Edit</button>
              <button class="btn btn-secondary delete-q-btn" style="padding: 0.25rem 0.5rem; font-size: 0.75rem; color: var(--danger); border-color: rgba(239,68,68,0.3);">🗑️ Delete</button>
            </div>
          </div>
          <div style="margin-top: 0.6rem; display: flex; flex-direction: column; gap: 0.3rem;">
            ${optionsHtml}
          </div>
        `;

        if (!isFirst) {
          qCard.querySelector('.move-up-btn').addEventListener('click', () => reorderQuestion(index, -1, questions));
        }
        if (!isLast) {
          qCard.querySelector('.move-down-btn').addEventListener('click', () => reorderQuestion(index, 1, questions));
        }

        qCard.querySelector('.preview-q-btn').addEventListener('click', () => {
          openQuestionPreviewModal(q, index + 1, questions.length);
        });

        qCard.querySelector('.edit-q-btn').addEventListener('click', () => {
          openEditQuestionModal(q);
        });

        qCard.querySelector('.delete-q-btn').addEventListener('click', async () => {
          if (!confirm(`Delete question: "${q.question_text}"?`)) return;
          try {
            const delRes = await fetch(`/api/admin/questions/${q.id}`, {
              method: 'DELETE',
              headers: { 'Authorization': `Bearer ${adminToken}` }
            });
            const delData = await delRes.json();
            if (delData.success) {
              await fetchAndRenderInspectorQuestions();
              loadAdminDashboardData();
            } else {
              alert('Failed to delete question.');
            }
          } catch (e) {
            alert('Error deleting question.');
          }
        });

        container.appendChild(qCard);
      });

    } catch (e) {
      console.error('Error loading inspector questions:', e);
      container.innerHTML = '<div style="color: var(--danger); padding: 1rem; text-align: center;">Error loading questions.</div>';
    }
  }

  async function reorderQuestion(currIdx, direction, questionsList) {
    const targetIdx = currIdx + direction;
    if (targetIdx < 0 || targetIdx >= questionsList.length) return;

    // Swap questions
    const temp = questionsList[currIdx];
    questionsList[currIdx] = questionsList[targetIdx];
    questionsList[targetIdx] = temp;

    const questionIds = questionsList.map(q => q.id);

    try {
      const res = await fetch(`/api/admin/collections/${currentInspectorColl.id}/reorder-questions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${adminToken}`
        },
        body: JSON.stringify({ questionIds })
      });
      const data = await res.json();
      if (data.success) {
        await fetchAndRenderInspectorQuestions();
      } else {
        alert('Failed to reorder questions.');
      }
    } catch (e) {
      console.error('Reorder questions error:', e);
    }
  }

  // QUESTION PREVIEW MODAL LOGIC
  function openQuestionPreviewModal(q, qNum, totalQs) {
    const prevModal = document.getElementById('question-preview-modal');
    document.getElementById('preview-q-meta').textContent = `Question ${qNum} of ${totalQs}`;
    document.getElementById('preview-q-points').textContent = `⚡ ${q.points || 10} Points`;
    document.getElementById('preview-q-timer').textContent = `⏱️ ${q.time_limit_sec || 30}s Time Limit`;
    document.getElementById('preview-q-type').textContent = q.question_type === 'MCQ' ? 'Multiple Choice' : 'Single Choice';
    document.getElementById('preview-q-text').textContent = q.question_text;

    const mediaBox = document.getElementById('preview-media-box');
    mediaBox.style.display = 'none';
    mediaBox.innerHTML = '';
    if (q.media_url) {
      mediaBox.style.display = 'block';
      if (q.media_type === 'IMAGE' || q.media_url.match(/\.(png|jpg|jpeg|gif|webp)$/i)) {
        mediaBox.innerHTML = `<img src="${q.media_url}" style="max-height: 200px; border-radius: 8px; max-width: 100%; border: 1px solid var(--card-border);">`;
      } else if (q.media_type === 'AUDIO' || q.media_url.match(/\.(mp3|wav|ogg)$/i)) {
        mediaBox.innerHTML = `<audio controls src="${q.media_url}" style="width: 100%; margin-top: 0.5rem;"></audio>`;
      }
    }

    const grid = document.getElementById('preview-options-grid');
    const toast = document.getElementById('preview-feedback-toast');
    toast.style.display = 'none';
    grid.innerHTML = '';

    const opts = q.options || [];
    opts.forEach(opt => {
      const optCard = document.createElement('div');
      optCard.style.cssText = 'padding: 0.9rem 1.2rem; background: rgba(255,255,255,0.04); border: 1px solid var(--card-border); border-radius: 8px; cursor: pointer; font-weight: 600; transition: all 0.2s ease; display: flex; justify-content: space-between; align-items: center;';
      optCard.innerHTML = `<span>${opt.option_text}</span> <span style="font-size: 0.75rem; opacity: 0.5;">Select</span>`;

      optCard.addEventListener('mouseenter', () => {
        optCard.style.background = 'rgba(255,255,255,0.08)';
        optCard.style.transform = 'translateY(-1px)';
      });
      optCard.addEventListener('mouseleave', () => {
        if (toast.style.display === 'none') {
          optCard.style.background = 'rgba(255,255,255,0.04)';
          optCard.style.transform = 'none';
        }
      });

      optCard.addEventListener('click', () => {
        // Highlight options
        Array.from(grid.children).forEach(c => {
          c.style.background = 'rgba(255,255,255,0.04)';
          c.style.borderColor = 'var(--card-border)';
        });

        if (opt.is_correct) {
          optCard.style.background = 'rgba(34,197,94,0.2)';
          optCard.style.borderColor = 'rgba(34,197,94,0.6)';
          optCard.querySelector('span:last-child').textContent = '✅ Correct!';
          toast.style.display = 'block';
          toast.style.background = 'rgba(34,197,94,0.15)';
          toast.style.color = '#4ade80';
          toast.style.border = '1px solid rgba(34,197,94,0.4)';
          toast.textContent = '🎉 Correct Answer Selected! (+ ' + (q.points || 10) + ' pts)';
        } else {
          optCard.style.background = 'rgba(239,68,68,0.2)';
          optCard.style.borderColor = 'rgba(239,68,68,0.6)';
          optCard.querySelector('span:last-child').textContent = '❌ Incorrect';
          toast.style.display = 'block';
          toast.style.background = 'rgba(239,68,68,0.15)';
          toast.style.color = '#f87171';
          toast.style.border = '1px solid rgba(239,68,68,0.4)';
          toast.textContent = '❌ Incorrect choice. Try another option!';
        }
      });

      grid.appendChild(optCard);
    });

    prevModal.style.display = 'flex';
  }

  document.getElementById('close-preview-modal-btn')?.addEventListener('click', () => {
    document.getElementById('question-preview-modal').style.display = 'none';
  });

  document.getElementById('close-inspector-modal-btn')?.addEventListener('click', () => {
    document.getElementById('questions-inspector-modal').style.display = 'none';
    currentInspectorColl = null;
  });

  // EDIT QUESTION MODAL LOGIC
  function openEditQuestionModal(q) {
    const editModal = document.getElementById('edit-question-modal');
    document.getElementById('edit-q-id').value = q.id;
    document.getElementById('edit-q-text-input').value = q.question_text;
    document.getElementById('edit-q-points-input').value = q.points || 10;
    document.getElementById('edit-q-time-input').value = q.time_limit_sec || 30;

    const optionsContainer = document.getElementById('edit-options-container');
    optionsContainer.innerHTML = '';

    const opts = q.options || [];
    opts.forEach((opt, idx) => {
      addEditOptionRow(opt.option_text, opt.is_correct, idx === 0);
    });

    if (opts.length === 0) {
      addEditOptionRow('', true, true);
      addEditOptionRow('', false, false);
    }

    editModal.style.display = 'flex';
  }

  function addEditOptionRow(text = '', isCorrect = false, isFirst = false) {
    const container = document.getElementById('edit-options-container');
    const row = document.createElement('div');
    row.className = 'edit-option-builder-row';
    row.style.cssText = 'display: flex; gap: 0.5rem; align-items: center;';

    const rowCount = container.children.length;

    row.innerHTML = `
      <input type="radio" name="edit-correct-opt-radio" ${isCorrect ? 'checked' : ''} value="${rowCount}">
      <input type="text" class="input-field edit-opt-text-input" placeholder="Option text..." value="${text.replace(/"/g, '&quot;')}" required style="flex: 1;">
      ${rowCount >= 2 ? '<button type="button" class="btn btn-secondary remove-edit-opt-btn" style="padding: 0.25rem 0.5rem; font-size: 0.75rem; color: var(--danger); border-color: rgba(239,68,68,0.3);">✕</button>' : ''}
    `;

    if (rowCount >= 2) {
      row.querySelector('.remove-edit-opt-btn').addEventListener('click', () => {
        row.remove();
        updateEditRadioValues();
      });
    }

    container.appendChild(row);
    updateEditRadioValues();
  }

  function updateEditRadioValues() {
    const rows = document.querySelectorAll('.edit-option-builder-row');
    rows.forEach((row, idx) => {
      const radio = row.querySelector('input[type="radio"]');
      if (radio) radio.value = idx;
    });
  }

  document.getElementById('edit-add-option-btn')?.addEventListener('click', () => {
    addEditOptionRow('', false, false);
  });

  document.getElementById('close-edit-q-modal-btn')?.addEventListener('click', () => {
    document.getElementById('edit-question-modal').style.display = 'none';
  });

  document.getElementById('edit-question-form')?.addEventListener('click', (e) => {
    // Form click event delegate if needed
  });

  document.getElementById('edit-question-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const qId = document.getElementById('edit-q-id').value;
    const questionText = document.getElementById('edit-q-text-input').value;
    const points = parseInt(document.getElementById('edit-q-points-input').value) || 10;
    const timeLimitSec = parseInt(document.getElementById('edit-q-time-input').value) || 30;

    const optionRows = document.querySelectorAll('.edit-option-builder-row');
    const selectedRadio = document.querySelector('input[name="edit-correct-opt-radio"]:checked');
    const correctIndex = selectedRadio ? parseInt(selectedRadio.value) : 0;

    const options = [];
    optionRows.forEach((row, idx) => {
      const textInput = row.querySelector('.edit-opt-text-input');
      if (textInput && textInput.value.trim()) {
        options.push({
          text: textInput.value.trim(),
          isCorrect: idx === correctIndex
        });
      }
    });

    if (options.length < 2) {
      alert('Please provide at least 2 options.');
      return;
    }

    const payload = {
      questionText,
      questionType: 'SCQ',
      points,
      timeLimitSec,
      optionsJson: JSON.stringify(options)
    };

    try {
      const res = await fetch(`/api/admin/questions/${qId}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${adminToken}`
        },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (data.success) {
        document.getElementById('edit-question-modal').style.display = 'none';
        await fetchAndRenderInspectorQuestions();
        loadAdminDashboardData();
      } else {
        alert(data.error || 'Failed to update question.');
      }
    } catch (e) {
      console.error('Error updating question:', e);
      alert('Error saving question changes.');
    }
  });

  function renderAnalyticsData(data) {
    const container = document.getElementById('analytics-results-container');
    const logsList = document.getElementById('focus-logs-list');
    const qList = document.getElementById('hardest-q-list');

    logsList.innerHTML = '';
    qList.innerHTML = '';

    if (data.focusBreaches.length === 0) {
      logsList.innerHTML = '<li style="color: var(--text-muted);">No focus loss violations detected.</li>';
    } else {
      data.focusBreaches.forEach(log => {
        const li = document.createElement('li');
        li.style.cssText = 'padding: 0.4rem 0; border-bottom: 1px solid var(--card-border); font-size: 0.85rem; color: #fca5a5;';
        li.textContent = `⚠️ ${log.participant_name} switched tabs for ${Math.round(log.duration_offscreen_ms / 1000)}s at ${new Date(log.lost_focus_at).toLocaleTimeString()}`;
        logsList.appendChild(li);
      });
    }

    data.hardestQuestions.forEach(q => {
      const li = document.createElement('li');
      li.style.cssText = 'padding: 0.4rem 0; border-bottom: 1px solid var(--card-border); font-size: 0.85rem;';
      const accuracy = q.total_attempts > 0 ? Math.round((q.correct_count / q.total_attempts) * 100) : 0;
      li.textContent = `Q: "${q.question_text}" — Accuracy: ${accuracy}% (${q.correct_count}/${q.total_attempts})`;
      qList.appendChild(li);
    });

    container.style.display = 'block';
  }

});
