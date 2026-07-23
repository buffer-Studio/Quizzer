-- Quizzer MySQL Schema Initializer
CREATE DATABASE IF NOT EXISTS yuvraj_quizzer;
USE yuvraj_quizzer;

-- Quiz Collections Table
CREATE TABLE IF NOT EXISTS quiz_collections (
    id VARCHAR(36) PRIMARY KEY,
    title VARCHAR(255) NOT NULL,
    description TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Questions Table (MCQ / SCQ + Media Attachments)
CREATE TABLE IF NOT EXISTS questions (
    id VARCHAR(36) PRIMARY KEY,
    collection_id VARCHAR(36) NOT NULL,
    question_text TEXT NOT NULL,
    question_type ENUM('SCQ', 'MCQ') DEFAULT 'SCQ',
    points INT DEFAULT 1,
    time_limit_sec INT DEFAULT 30,
    media_url VARCHAR(512) DEFAULT NULL,
    media_type ENUM('NONE', 'IMAGE', 'CODE', 'AUDIO') DEFAULT 'NONE',
    FOREIGN KEY (collection_id) REFERENCES quiz_collections(id) ON DELETE CASCADE
);

-- Options Table
CREATE TABLE IF NOT EXISTS question_options (
    id VARCHAR(36) PRIMARY KEY,
    question_id VARCHAR(36) NOT NULL,
    option_text TEXT NOT NULL,
    is_correct BOOLEAN DEFAULT FALSE,
    FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE
);

-- Active Session Codes & Limits Table (Supports Unlimited Restarts)
CREATE TABLE IF NOT EXISTS session_codes (
    id VARCHAR(36) PRIMARY KEY,
    collection_id VARCHAR(36) NOT NULL,
    code VARCHAR(32) UNIQUE NOT NULL,
    session_run_index INT DEFAULT 1,
    max_participants INT DEFAULT 100,
    strict_focus_mode ENUM('OFF', 'WARN', 'STRICT') DEFAULT 'OFF',
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (collection_id) REFERENCES quiz_collections(id) ON DELETE CASCADE
);

-- Media Assets & Theme Overlay Table
CREATE TABLE IF NOT EXISTS background_media (
    id VARCHAR(36) PRIMARY KEY,
    filename VARCHAR(255) NOT NULL,
    file_path VARCHAR(512) NOT NULL,
    mime_type VARCHAR(64) NOT NULL,
    overlay_opacity DECIMAL(3,2) DEFAULT 0.85,
    overlay_color VARCHAR(32) DEFAULT '#000000',
    overlay_blur_px INT DEFAULT 4,
    is_active BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Participant Responses & Analytics Table
CREATE TABLE IF NOT EXISTS participant_responses (
    id VARCHAR(36) PRIMARY KEY,
    session_code_id VARCHAR(36) NOT NULL,
    participant_name VARCHAR(128) NOT NULL,
    question_id VARCHAR(36) NOT NULL,
    selected_option_id VARCHAR(36) NOT NULL,
    is_correct BOOLEAN NOT NULL,
    time_taken_ms INT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (session_code_id) REFERENCES session_codes(id) ON DELETE CASCADE
);

-- Participant Focus Loss / Anti-Cheat Logs Table
CREATE TABLE IF NOT EXISTS focus_logs (
    id VARCHAR(36) PRIMARY KEY,
    session_code_id VARCHAR(36) NOT NULL,
    participant_name VARCHAR(128) NOT NULL,
    lost_focus_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    duration_offscreen_ms INT DEFAULT 0,
    FOREIGN KEY (session_code_id) REFERENCES session_codes(id) ON DELETE CASCADE
);
