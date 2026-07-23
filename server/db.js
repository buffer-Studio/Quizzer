const mysql = require('mysql2/promise');

const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  user: process.env.DB_USER || 'yuvraj_user',
  password: process.env.DB_PASSWORD || 'yuvraj_secure_pass',
  database: process.env.DB_NAME || 'yuvraj_quizzer',
  waitForConnections: true,
  connectionLimit: 20,
  queueLimit: 0
});

let isMysqlConnected = false;

// High-speed In-Memory DB Fallback Store for standalone development
const dbStore = {
  quiz_collections: new Map(),
  questions: new Map(),
  question_options: new Map(),
  session_codes: new Map(),
  background_media: new Map(),
  participant_responses: new Map(),
  focus_logs: new Map()
};

async function initDbSchema() {
  try {
    const connection = await pool.getConnection();
    await connection.query(`CREATE DATABASE IF NOT EXISTS \`${process.env.DB_NAME || 'yuvraj_quizzer'}\`;`);
    await connection.query(`USE \`${process.env.DB_NAME || 'yuvraj_quizzer'}\`;`);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS quiz_collections (
        id VARCHAR(36) PRIMARY KEY,
        title VARCHAR(255) NOT NULL,
        description TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS questions (
        id VARCHAR(36) PRIMARY KEY,
        collection_id VARCHAR(36) NOT NULL,
        question_text TEXT NOT NULL,
        question_type ENUM('SCQ', 'MCQ') DEFAULT 'SCQ',
        points INT DEFAULT 10,
        time_limit_sec INT DEFAULT 30,
        media_url VARCHAR(512) DEFAULT NULL,
        media_type ENUM('NONE', 'IMAGE', 'CODE', 'AUDIO') DEFAULT 'NONE'
      );
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS question_options (
        id VARCHAR(36) PRIMARY KEY,
        question_id VARCHAR(36) NOT NULL,
        option_text TEXT NOT NULL,
        is_correct BOOLEAN DEFAULT FALSE
      );
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS session_codes (
        id VARCHAR(36) PRIMARY KEY,
        collection_id VARCHAR(36) NOT NULL,
        code VARCHAR(32) UNIQUE NOT NULL,
        session_run_index INT DEFAULT 1,
        max_participants INT DEFAULT 100,
        strict_focus_mode ENUM('OFF', 'WARN', 'STRICT') DEFAULT 'OFF',
        is_active BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS background_media (
        id VARCHAR(36) PRIMARY KEY,
        filename VARCHAR(255) NOT NULL,
        file_path VARCHAR(512) NOT NULL,
        mime_type VARCHAR(64) NOT NULL,
        overlay_opacity DECIMAL(3,2) DEFAULT 0.85,
        overlay_color VARCHAR(32) DEFAULT '#000000',
        overlay_blur_px INT DEFAULT 8,
        is_active BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS participant_responses (
        id VARCHAR(36) PRIMARY KEY,
        session_code_id VARCHAR(36) NOT NULL,
        participant_name VARCHAR(128) NOT NULL,
        question_id VARCHAR(36) NOT NULL,
        selected_option_id VARCHAR(36) NOT NULL,
        is_correct BOOLEAN NOT NULL,
        time_taken_ms INT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await connection.query(`
      CREATE TABLE IF NOT EXISTS focus_logs (
        id VARCHAR(36) PRIMARY KEY,
        session_code_id VARCHAR(36) NOT NULL,
        participant_name VARCHAR(128) NOT NULL,
        lost_focus_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        duration_offscreen_ms INT DEFAULT 0
      );
    `);

    connection.release();
    isMysqlConnected = true;
    console.log('[DB] MySQL schema connected & initialized.');
  } catch (err) {
    isMysqlConnected = false;
    console.warn('[DB] MySQL unavailable. High-speed in-memory database store active.');
  }
}

// Uniform Query Abstraction Layer
async function query(sql, params = []) {
  if (isMysqlConnected) {
    try {
      return await pool.query(sql, params);
    } catch (e) {
      console.warn('[DB Query Error] Falling back to memory store:', e.message);
    }
  }

  // Fallback In-Memory Executor for standalone dev
  const lowerSql = sql.toLowerCase().trim();

  // INSERT INTO quiz_collections
  if (lowerSql.includes('insert into quiz_collections')) {
    const [id, title, description] = params;
    const row = { id, title, description, created_at: new Date() };
    dbStore.quiz_collections.set(id, row);
    return [{ affectedRows: 1 }];
  }

  // SELECT FROM quiz_collections
  if (lowerSql.includes('select') && lowerSql.includes('from quiz_collections')) {
    const list = Array.from(dbStore.quiz_collections.values());
    return [list];
  }

  // INSERT INTO questions
  if (lowerSql.includes('insert into questions')) {
    const [id, collection_id, question_text, question_type, points, time_limit_sec, media_url, media_type] = params;
    const row = { id, collection_id, question_text, question_type, points, time_limit_sec, media_url, media_type };
    dbStore.questions.set(id, row);
    return [{ affectedRows: 1 }];
  }

  // SELECT FROM questions
  if (lowerSql.includes('select') && lowerSql.includes('from questions')) {
    const collection_id = params[0];
    const list = Array.from(dbStore.questions.values())
      .filter(q => q.collection_id === collection_id)
      .sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0));
    if (lowerSql.includes('count(*)')) {
      return [[{ total: list.length }]];
    }
    return [list];
  }

  // INSERT INTO question_options
  if (lowerSql.includes('insert into question_options')) {
    const [id, question_id, option_text, is_correct] = params;
    const row = { id, question_id, option_text, is_correct: Boolean(is_correct) };
    dbStore.question_options.set(id, row);
    return [{ affectedRows: 1 }];
  }

  // SELECT FROM question_options
  if (lowerSql.includes('select') && lowerSql.includes('from question_options')) {
    const question_id = params[0];
    const option_id = params[0];
    const list = Array.from(dbStore.question_options.values()).filter(o => o.question_id === question_id || o.id === option_id);
    return [list];
  }

  // MAX(session_run_index)
  if (lowerSql.includes('max(session_run_index)')) {
    const collection_id = params[0];
    const codes = Array.from(dbStore.session_codes.values()).filter(s => s.collection_id === collection_id);
    const maxIdx = codes.reduce((max, s) => Math.max(max, s.session_run_index || 0), 0);
    return [[{ max_idx: maxIdx }]];
  }

  // INSERT INTO session_codes
  if (lowerSql.includes('insert into session_codes')) {
    const [id, collection_id, code, session_run_index, max_participants, strict_focus_mode] = params;
    const row = { id, collection_id, code, session_run_index, max_participants, strict_focus_mode, is_active: true };
    dbStore.session_codes.set(id, row);
    return [{ affectedRows: 1 }];
  }

  // SELECT FROM session_codes
  if (lowerSql.includes('from session_codes')) {
    const collection_id_param = params[0];
    if (lowerSql.includes('where collection_id =')) {
      const list = Array.from(dbStore.session_codes.values()).filter(s => s.collection_id === collection_id_param);
      return [list];
    }
    const cleanCode = params[0];
    const session = Array.from(dbStore.session_codes.values()).find(s => s.code === cleanCode && s.is_active);
    if (!session) return [[]];
    const coll = dbStore.quiz_collections.get(session.collection_id) || {};
    return [[{
      ...session,
      collection_title: coll.title || 'Quiz Session',
      description: coll.description || ''
    }]];
  }

  // INSERT INTO background_media
  if (lowerSql.includes('insert into background_media')) {
    const [id, filename, file_path, mime_type, overlay_opacity, overlay_color, overlay_blur_px] = params;
    const row = { id, filename, file_path, mime_type, overlay_opacity, overlay_color, overlay_blur_px, is_active: true };
    dbStore.background_media.set(id, row);
    return [{ affectedRows: 1 }];
  }

  // SELECT FROM background_media
  if (lowerSql.includes('from background_media')) {
    const active = Array.from(dbStore.background_media.values()).filter(m => m.is_active);
    return [active];
  }

  // INSERT INTO participant_responses
  if (lowerSql.includes('insert into participant_responses')) {
    const [id, session_code_id, participant_name, question_id, selected_option_id, is_correct, time_taken_ms] = params;
    dbStore.participant_responses.set(id, { id, session_code_id, participant_name, question_id, selected_option_id, is_correct, time_taken_ms });
    return [{ affectedRows: 1 }];
  }

  // INSERT INTO focus_logs
  if (lowerSql.includes('insert into focus_logs')) {
    const [id, session_code_id, participant_name, duration_offscreen_ms] = params;
    dbStore.focus_logs.set(id, { id, session_code_id, participant_name, duration_offscreen_ms, lost_focus_at: new Date() });
    return [{ affectedRows: 1 }];
  }

  // DELETE FROM quiz_collections
  if (lowerSql.includes('delete from quiz_collections')) {
    const id = params[0];
    dbStore.quiz_collections.delete(id);
    // Cascade delete questions & session codes
    for (let [qId, q] of dbStore.questions.entries()) {
      if (q.collection_id === id) dbStore.questions.delete(qId);
    }
    for (let [sId, s] of dbStore.session_codes.entries()) {
      if (s.collection_id === id) dbStore.session_codes.delete(sId);
    }
    return [{ affectedRows: 1 }];
  }

  // DELETE FROM question_options WHERE question_id = ?
  if (lowerSql.includes('delete from question_options')) {
    const question_id = params[0];
    for (let [oId, o] of dbStore.question_options.entries()) {
      if (o.question_id === question_id) dbStore.question_options.delete(oId);
    }
    return [{ affectedRows: 1 }];
  }

  // UPDATE questions SET ...
  if (lowerSql.includes('update questions set')) {
    const id = params[params.length - 1];
    const existing = dbStore.questions.get(id);
    if (existing) {
      if (lowerSql.includes('display_order =')) {
        existing.display_order = params[0];
      } else if (params.length === 7) {
        // question_text, question_type, points, time_limit_sec, media_url, media_type, id
        existing.question_text = params[0];
        existing.question_type = params[1];
        existing.points = params[2];
        existing.time_limit_sec = params[3];
        existing.media_url = params[4];
        existing.media_type = params[5];
      } else if (params.length === 5) {
        // question_text, question_type, points, time_limit_sec, id
        existing.question_text = params[0];
        existing.question_type = params[1];
        existing.points = params[2];
        existing.time_limit_sec = params[3];
      }
    }
    return [{ affectedRows: 1 }];
  }

  // DELETE FROM questions
  if (lowerSql.includes('delete from questions')) {
    const id = params[0];
    dbStore.questions.delete(id);
    for (let [oId, o] of dbStore.question_options.entries()) {
      if (o.question_id === id) dbStore.question_options.delete(oId);
    }
    return [{ affectedRows: 1 }];
  }

  return [[]];
}

module.exports = {
  pool: { query },
  initDbSchema
};
