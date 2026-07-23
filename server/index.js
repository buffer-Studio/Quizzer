const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');

const { pool, initDbSchema } = require('./db');
const Valkey = require('./valkey');

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_MASTER_SECRET = process.env.ADMIN_CODE || 'bufferwise@outlook.in';
const JWT_SECRET = process.env.JWT_SECRET || 'quizzer_super_secret_jwt_key_2026';

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Serve static frontend assets & uploaded media files
app.use(express.static(path.join(__dirname, '../public')));
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));

// Storage Engine for Background & Question Media
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const uploadDir = path.join(__dirname, '../uploads');
    if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    cb(null, `${Date.now()}-${uuidv4()}${ext}`);
  }
});
const upload = multer({ storage });

// Admin JWT Middleware
function authAdmin(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: Admin authentication token required.' });
  }
  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.admin = decoded;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired admin session token.' });
  }
}

// ----------------------------------------------------
// 1. SYSTEM & AUTH ROUTES
// ----------------------------------------------------
app.get('/api/health', async (req, res) => {
  res.json({
    status: 'online',
    app: 'Quizzer Platform',
    timestamp: new Date().toISOString()
  });
});

app.post('/api/admin/login', (req, res) => {
  const { adminCode } = req.body;
  if (adminCode === ADMIN_MASTER_SECRET) {
    const token = jwt.sign({ admin: true, email: ADMIN_MASTER_SECRET }, JWT_SECRET, { expiresIn: '24h' });
    return res.json({ success: true, token, email: ADMIN_MASTER_SECRET });
  }
  return res.status(401).json({ error: 'Invalid administrator access code.' });
});

// ----------------------------------------------------
// 2. PARTICIPANT JOIN & SESSION VALIDATION ROUTES
// ----------------------------------------------------
app.get('/api/session/validate/:code', async (req, res) => {
  try {
    const { code } = req.params;
    const cleanCode = code.trim().toUpperCase();

    // Query session code from DB
    const [rows] = await pool.query(
      `SELECT sc.*, qc.title AS collection_title, qc.description 
       FROM session_codes sc 
       JOIN quiz_collections qc ON sc.collection_id = qc.id 
       WHERE sc.code = ? AND sc.is_active = TRUE`,
      [cleanCode]
    );

    if (rows.length === 0) {
      return res.status(404).json({ valid: false, error: 'Invalid or inactive session join code.' });
    }

    const session = rows[0];

    // Check Valkey participant limit cap
    const participantCountStr = await Valkey.get(`code:${cleanCode}:participants`);
    const currentCount = parseInt(participantCountStr || '0', 10);

    if (currentCount >= session.max_participants) {
      return res.status(403).json({
        valid: false,
        error: `Participant capacity limit of ${session.max_participants} users reached for this session.`
      });
    }

    // Get Active Theme & Dark Overlay Settings
    const [mediaRows] = await pool.query(`SELECT * FROM background_media WHERE is_active = TRUE LIMIT 1`);
    const activeMedia = mediaRows.length > 0 ? mediaRows[0] : null;

    res.json({
      valid: true,
      code: session.code,
      collectionTitle: session.collection_title,
      description: session.description,
      strictFocusMode: session.strict_focus_mode,
      maxParticipants: session.max_participants,
      currentParticipants: currentCount,
      themeOverlay: activeMedia ? {
        mediaUrl: activeMedia.file_path,
        mimeType: activeMedia.mime_type,
        overlayOpacity: activeMedia.overlay_opacity,
        overlayColor: activeMedia.overlay_color,
        overlayBlurPx: activeMedia.overlay_blur_px
      } : null
    });
  } catch (err) {
    console.error('[API] Validation error:', err);
    res.status(500).json({ error: 'Server error validating join code.' });
  }
});

app.post('/api/session/join', async (req, res) => {
  try {
    const { code, participantName } = req.body;
    const cleanCode = (code || '').trim().toUpperCase();
    const name = (participantName || '').trim();

    if (!cleanCode || !name) {
      return res.status(400).json({ error: 'Session code and display name are required.' });
    }

    const [rows] = await pool.query(
      `SELECT sc.*, qc.title AS collection_title 
       FROM session_codes sc 
       JOIN quiz_collections qc ON sc.collection_id = qc.id 
       WHERE sc.code = ? AND sc.is_active = TRUE`,
      [cleanCode]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Invalid or inactive session code.' });
    }

    const session = rows[0];

    // Increment Valkey participant counter
    const newCount = await Valkey.incr(`code:${cleanCode}:participants`);
    if (newCount > session.max_participants) {
      await Valkey.decr(`code:${cleanCode}:participants`);
      return res.status(403).json({ error: 'Session participant limit has just been reached.' });
    }

    // Fetch questions & options for this session
    const [questions] = await pool.query(
      `SELECT id, question_text, question_type, points, time_limit_sec, media_url, media_type 
       FROM questions WHERE collection_id = ? ORDER BY id ASC`,
      [session.collection_id]
    );

    for (let q of questions) {
      const [options] = await pool.query(
        `SELECT id, option_text FROM question_options WHERE question_id = ?`,
        [q.id]
      );
      q.options = options;
    }

    res.json({
      success: true,
      sessionCodeId: session.id,
      code: session.code,
      collectionTitle: session.collection_title,
      strictFocusMode: session.strict_focus_mode,
      participantName: name,
      questions
    });
  } catch (err) {
    console.error('[API] Join error:', err);
    res.status(500).json({ error: 'Failed to join quiz session.' });
  }
});

// ----------------------------------------------------
// 3. ANSWER SUBMISSION & ANTI-CHEAT LOGGING
// ----------------------------------------------------
app.post('/api/session/submit', async (req, res) => {
  try {
    const { sessionCodeId, code, participantName, questionId, selectedOptionId, timeTakenMs } = req.body;

    // Verify correct answer
    const [optRows] = await pool.query(
      `SELECT is_correct, q.points, q.time_limit_sec 
       FROM question_options qo 
       JOIN questions q ON qo.question_id = q.id 
       WHERE qo.id = ? AND qo.question_id = ?`,
      [selectedOptionId, questionId]
    );

    const isCorrect = optRows.length > 0 && Boolean(optRows[0].is_correct);
    let pointsAwarded = 0;

    if (isCorrect) {
      const basePoints = optRows[0].points || 10;
      const totalTimeMs = (optRows[0].time_limit_sec || 30) * 1000;
      // Speed bonus formula: Award bonus points for fast responses
      const speedRatio = Math.max(0, (totalTimeMs - timeTakenMs) / totalTimeMs);
      pointsAwarded = Math.round(basePoints + (basePoints * speedRatio * 0.5));
    }

    // Save response to DB
    await pool.query(
      `INSERT INTO participant_responses 
       (id, session_code_id, participant_name, question_id, selected_option_id, is_correct, time_taken_ms) 
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [uuidv4(), sessionCodeId, participantName, questionId, selectedOptionId, isCorrect, timeTakenMs]
    );

    // Update Valkey Leaderboard
    if (pointsAwarded > 0 && code && participantName) {
      const currentScoreStr = await Valkey.get(`score:${code}:${participantName}`);
      const newScore = parseInt(currentScoreStr || '0', 10) + pointsAwarded;
      await Valkey.set(`score:${code}:${participantName}`, newScore);
      await Valkey.zadd(`leaderboard:${code}`, newScore, participantName);
    }

    res.json({
      success: true,
      isCorrect,
      pointsAwarded
    });
  } catch (err) {
    console.error('[API] Answer submit error:', err);
    res.status(500).json({ error: 'Failed to record answer.' });
  }
});

app.post('/api/session/focus-loss', async (req, res) => {
  try {
    const { sessionCodeId, participantName, durationOffscreenMs } = req.body;
    if (sessionCodeId && participantName) {
      await pool.query(
        `INSERT INTO focus_logs (id, session_code_id, participant_name, duration_offscreen_ms) 
         VALUES (?, ?, ?, ?)`,
        [uuidv4(), sessionCodeId, participantName, durationOffscreenMs || 0]
      );
    }
    res.json({ recorded: true });
  } catch (err) {
    res.status(500).json({ error: 'Focus log failure' });
  }
});

app.get('/api/session/leaderboard/:code', async (req, res) => {
  try {
    const { code } = req.params;
    const leaderboard = await Valkey.zrevrangeWithScores(`leaderboard:${code.toUpperCase()}`, 0, 9);
    res.json({ code, leaderboard });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch leaderboard.' });
  }
});

// ----------------------------------------------------
// 4. ADMIN DASHBOARD & QUIZ COLLECTION MANAGEMENT
// ----------------------------------------------------
app.get('/api/admin/collections', authAdmin, async (req, res) => {
  try {
    const [collections] = await pool.query(`SELECT * FROM quiz_collections ORDER BY created_at DESC`);
    const result = Array.isArray(collections) ? collections : [];
    for (let c of result) {
      const [qCount] = await pool.query(`SELECT COUNT(*) AS total FROM questions WHERE collection_id = ?`, [c.id]);
      const [sCodes] = await pool.query(`SELECT code, session_run_index, max_participants, is_active FROM session_codes WHERE collection_id = ?`, [c.id]);
      c.questionCount = (qCount && qCount[0] && qCount[0].total != null) ? qCount[0].total : 0;
      c.sessionCodes = Array.isArray(sCodes) ? sCodes : [];
    }
    res.json({ collections: result });
  } catch (err) {
    console.error('[API] Error fetching collections:', err);
    res.status(500).json({ error: 'Failed to fetch quiz collections.' });
  }
});

app.post('/api/admin/collections', authAdmin, async (req, res) => {
  try {
    const { title, description } = req.body;
    const id = uuidv4();
    await pool.query(`INSERT INTO quiz_collections (id, title, description) VALUES (?, ?, ?)`, [id, title, description]);
    res.json({ success: true, id, title, description });
  } catch (err) {
    res.status(500).json({ error: 'Failed to create quiz collection.' });
  }
});

app.delete('/api/admin/collections/:id', authAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    await pool.query(`DELETE FROM quiz_collections WHERE id = ?`, [id]);
    res.json({ success: true });
  } catch (err) {
    console.error('[API] Delete collection error:', err);
    res.status(500).json({ error: 'Failed to delete collection.' });
  }
});

app.get('/api/admin/collections/:id/questions', authAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const [questions] = await pool.query(`SELECT * FROM questions WHERE collection_id = ?`, [id]);
    const qList = Array.isArray(questions) ? questions : [];
    for (let q of qList) {
      const [options] = await pool.query(`SELECT id, option_text, is_correct FROM question_options WHERE question_id = ?`, [q.id]);
      q.options = Array.isArray(options) ? options : [];
    }
    res.json({ questions: qList });
  } catch (err) {
    console.error('[API] Fetch questions error:', err);
    res.status(500).json({ error: 'Failed to fetch questions.' });
  }
});

app.post('/api/admin/collections/:id/reorder-questions', authAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { questionIds } = req.body;
    if (!Array.isArray(questionIds)) {
      return res.status(400).json({ error: 'questionIds array required.' });
    }

    for (let index = 0; index < questionIds.length; index++) {
      const qId = questionIds[index];
      await pool.query(
        `UPDATE questions SET display_order = ? WHERE id = ?`,
        [index, qId]
      );
    }
    res.json({ success: true });
  } catch (err) {
    console.error('[API] Reorder questions error:', err);
    res.status(500).json({ error: 'Failed to reorder questions.' });
  }
});

app.put('/api/admin/questions/:id', authAdmin, upload.single('mediaFile'), async (req, res) => {
  try {
    const { id } = req.params;
    const { questionText, questionType, points, timeLimitSec, optionsJson } = req.body;

    if (req.file) {
      const mediaUrl = `/uploads/${req.file.filename}`;
      let mediaType = 'NONE';
      if (req.file.mimetype.startsWith('image/')) mediaType = 'IMAGE';
      else if (req.file.mimetype.startsWith('audio/')) mediaType = 'AUDIO';
      await pool.query(
        `UPDATE questions SET question_text = ?, question_type = ?, points = ?, time_limit_sec = ?, media_url = ?, media_type = ? WHERE id = ?`,
        [questionText, questionType || 'SCQ', points || 10, timeLimitSec || 30, mediaUrl, mediaType, id]
      );
    } else {
      await pool.query(
        `UPDATE questions SET question_text = ?, question_type = ?, points = ?, time_limit_sec = ? WHERE id = ?`,
        [questionText, questionType || 'SCQ', points || 10, timeLimitSec || 30, id]
      );
    }

    await pool.query(`DELETE FROM question_options WHERE question_id = ?`, [id]);

    const createdOptions = [];
    const options = JSON.parse(optionsJson || '[]');
    for (let opt of options) {
      const optId = uuidv4();
      await pool.query(
        `INSERT INTO question_options (id, question_id, option_text, is_correct) VALUES (?, ?, ?, ?)`,
        [optId, id, opt.text, opt.isCorrect ? 1 : 0]
      );
      createdOptions.push({ id: optId, text: opt.text, isCorrect: opt.isCorrect });
    }

    res.json({ success: true, questionId: id, options: createdOptions });
  } catch (err) {
    console.error('[API] Update question error:', err);
    res.status(500).json({ error: 'Failed to update question.' });
  }
});

app.delete('/api/admin/questions/:id', authAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    await pool.query(`DELETE FROM questions WHERE id = ?`, [id]);
    res.json({ success: true });
  } catch (err) {
    console.error('[API] Delete question error:', err);
    res.status(500).json({ error: 'Failed to delete question.' });
  }
});

app.post('/api/admin/questions', authAdmin, upload.single('mediaFile'), async (req, res) => {
  try {
    const { collectionId, questionText, questionType, points, timeLimitSec, optionsJson } = req.body;
    const questionId = uuidv4();
    
    let mediaUrl = null;
    let mediaType = 'NONE';

    if (req.file) {
      mediaUrl = `/uploads/${req.file.filename}`;
      if (req.file.mimetype.startsWith('image/')) mediaType = 'IMAGE';
      else if (req.file.mimetype.startsWith('audio/')) mediaType = 'AUDIO';
    }

    await pool.query(
      `INSERT INTO questions (id, collection_id, question_text, question_type, points, time_limit_sec, media_url, media_type) 
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [questionId, collectionId, questionText, questionType || 'SCQ', points || 10, timeLimitSec || 30, mediaUrl, mediaType]
    );

    const createdOptions = [];
    const options = JSON.parse(optionsJson || '[]');
    for (let opt of options) {
      const optId = uuidv4();
      await pool.query(
        `INSERT INTO question_options (id, question_id, option_text, is_correct) VALUES (?, ?, ?, ?)`,
        [optId, questionId, opt.text, opt.isCorrect ? 1 : 0]
      );
      createdOptions.push({ id: optId, text: opt.text, isCorrect: opt.isCorrect });
    }

    res.json({ success: true, questionId, options: createdOptions });
  } catch (err) {
    console.error('[API] Create question error:', err);
    res.status(500).json({ error: 'Failed to add question.' });
  }
});

// Unlimited Session Restart & Code Generator Route
app.post('/api/admin/session/generate', authAdmin, async (req, res) => {
  try {
    const { collectionId, maxParticipants, strictFocusMode } = req.body;
    
    // Calculate new session_run_index
    const [idxRows] = await pool.query(
      `SELECT MAX(session_run_index) AS max_idx FROM session_codes WHERE collection_id = ?`,
      [collectionId]
    );
    const nextIndex = (idxRows[0].max_idx || 0) + 1;

    // Generate unique random 6-character code
    const code = `QUIZ-${Math.floor(1000 + Math.random() * 9000)}`;
    const id = uuidv4();

    await pool.query(
      `INSERT INTO session_codes (id, collection_id, code, session_run_index, max_participants, strict_focus_mode, is_active) 
       VALUES (?, ?, ?, ?, ?, ?, TRUE)`,
      [id, collectionId, code, nextIndex, maxParticipants || 100, strictFocusMode || 'OFF']
    );

    // Reset Valkey counters for new session code
    await Valkey.set(`code:${code}:participants`, 0);

    res.json({
      success: true,
      id,
      code,
      sessionRunIndex: nextIndex,
      maxParticipants: maxParticipants || 100,
      strictFocusMode: strictFocusMode || 'OFF'
    });
  } catch (err) {
    console.error('[API] Code gen error:', err);
    res.status(500).json({ error: 'Failed to generate session code.' });
  }
});

// ----------------------------------------------------
// 5. BACKGROUND MEDIA & OVERLAY CUSTOMIZATION ROUTES
// ----------------------------------------------------
app.post('/api/admin/media/upload', authAdmin, upload.single('mediaFile'), async (req, res) => {
  try {
    const { overlayOpacity, overlayColor, overlayBlurPx } = req.body;
    if (!req.file) {
      return res.status(400).json({ error: 'No video or image file uploaded.' });
    }

    const id = uuidv4();
    const filePath = `/uploads/${req.file.filename}`;

    // Deactivate previous backgrounds
    await pool.query(`UPDATE background_media SET is_active = FALSE`);

    // Insert active media with custom overlay
    await pool.query(
      `INSERT INTO background_media 
       (id, filename, file_path, mime_type, overlay_opacity, overlay_color, overlay_blur_px, is_active) 
       VALUES (?, ?, ?, ?, ?, ?, ?, TRUE)`,
      [
        id,
        req.file.originalname,
        filePath,
        req.file.mimetype,
        overlayOpacity || 0.85,
        overlayColor || '#000000',
        overlayBlurPx || 4
      ]
    );

    res.json({
      success: true,
      id,
      filePath,
      overlayOpacity: overlayOpacity || 0.85,
      overlayColor: overlayColor || '#000000',
      overlayBlurPx: overlayBlurPx || 4
    });
  } catch (err) {
    console.error('[API] Media upload error:', err);
    res.status(500).json({ error: 'Failed to upload background media.' });
  }
});

app.get('/api/admin/media', async (req, res) => {
  try {
    const [rows] = await pool.query(`SELECT * FROM background_media WHERE is_active = TRUE LIMIT 1`);
    if (rows.length === 0) {
      return res.json({ activeMedia: null });
    }
    res.json({ activeMedia: rows[0] });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch active media.' });
  }
});

// ----------------------------------------------------
// 6. ADMIN ANALYTICS & EXPORT ROUTES
// ----------------------------------------------------
app.get('/api/admin/analytics/:code', authAdmin, async (req, res) => {
  try {
    const { code } = req.params;
    const cleanCode = code.toUpperCase();

    const [scRows] = await pool.query(`SELECT id, collection_id FROM session_codes WHERE code = ?`, [cleanCode]);
    if (scRows.length === 0) return res.status(404).json({ error: 'Session code not found.' });

    const sessionCodeId = scRows[0].id;

    // Hardest questions query
    const [hardestQuestions] = await pool.query(
      `SELECT q.id, q.question_text, 
              COUNT(pr.id) AS total_attempts, 
              SUM(CASE WHEN pr.is_correct = TRUE THEN 1 ELSE 0 END) AS correct_count,
              AVG(pr.time_taken_ms) AS avg_time_ms
       FROM participant_responses pr 
       JOIN questions q ON pr.question_id = q.id 
       WHERE pr.session_code_id = ? 
       GROUP BY q.id 
       ORDER BY (SUM(CASE WHEN pr.is_correct = TRUE THEN 1 ELSE 0 END) / COUNT(pr.id)) ASC`,
      [sessionCodeId]
    );

    // Focus breach logs
    const [focusBreaches] = await pool.query(
      `SELECT participant_name, lost_focus_at, duration_offscreen_ms 
       FROM focus_logs WHERE session_code_id = ? ORDER BY lost_focus_at DESC`,
      [sessionCodeId]
    );

    // Roster scores
    const [rosterScores] = await pool.query(
      `SELECT participant_name, 
              SUM(CASE WHEN is_correct = TRUE THEN 10 ELSE 0 END) AS total_score,
              COUNT(id) AS answered_count
       FROM participant_responses 
       WHERE session_code_id = ? 
       GROUP BY participant_name 
       ORDER BY total_score DESC`,
      [sessionCodeId]
    );

    res.json({
      code: cleanCode,
      hardestQuestions,
      focusBreaches,
      rosterScores
    });
  } catch (err) {
    console.error('[API] Analytics error:', err);
    res.status(500).json({ error: 'Failed to generate analytics report.' });
  }
});

// Start Server
app.listen(PORT, async () => {
  console.log(`[QUIZZER] Express Server running on port ${PORT}`);
  await initDbSchema();
});
