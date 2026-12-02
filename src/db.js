/** SQLite database initialization, v3 schema creation, and shared query helpers. */

import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const DEFAULT_WEEKLY_TARGETS = {
  chest: 12,
  back: 14,
  quads: 12,
  hamstrings: 10,
  glutes: 10,
  shoulders: 12,
  arms: 10,
  core: 8
};

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS user_profile (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  training_phase TEXT NOT NULL DEFAULT 'hypertrophy',
  injury_history_json TEXT NOT NULL DEFAULT '[]',
  weekly_target_sets_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS daily_readiness (
  stat_date TEXT PRIMARY KEY,
  resting_hr INTEGER,
  hrv_last_night REAL,
  hrv_7d_avg REAL,
  hrv_status TEXT,
  sleep_score INTEGER,
  sleep_total_min INTEGER,
  sleep_deep_min INTEGER,
  sleep_rem_min INTEGER,
  sleep_light_min INTEGER,
  sleep_awake_min INTEGER,
  training_readiness INTEGER,
  body_battery_high INTEGER,
  body_battery_low INTEGER,
  body_battery_charged INTEGER,
  body_battery_drained INTEGER,
  stress_avg INTEGER,
  stress_max INTEGER,
  respiration_avg REAL,
  spo2_avg REAL,
  skin_temp_delta REAL,
  steps INTEGER,
  floors_climbed INTEGER,
  intensity_mod_min INTEGER,
  intensity_vig_min INTEGER,
  vo2_max_run REAL,
  vo2_max_bike REAL,
  training_status TEXT,
  acute_load REAL,
  chronic_load REAL,
  load_focus_low_aerobic REAL,
  load_focus_high_aerobic REAL,
  load_focus_anaerobic REAL,
  endurance_score INTEGER,
  hill_score INTEGER,
  lt_hr INTEGER,
  lt_pace_sec REAL,
  protein_hit INTEGER,
  calorie_bias TEXT,
  subjective_stress INTEGER,
  raw_garmin_json TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS body_measurements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  measure_date TEXT NOT NULL,
  measure_state TEXT NOT NULL DEFAULT 'fasted_morning',
  arm_flex_state TEXT NOT NULL DEFAULT 'relaxed',
  weight_kg REAL,
  body_fat_pct REAL,
  muscle_mass_kg REAL,
  waist_cm REAL,
  arm_left_cm REAL,
  arm_right_cm REAL,
  chest_cm REAL,
  thigh_left_cm REAL,
  thigh_right_cm REAL,
  notes TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_body_date ON body_measurements(measure_date);

CREATE TABLE IF NOT EXISTS activities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  garmin_activity_id TEXT UNIQUE,
  activity_date TEXT NOT NULL,
  start_time TEXT,
  sport_type TEXT NOT NULL DEFAULT 'strength',
  sub_sport TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  title TEXT,
  duration_sec INTEGER,
  moving_sec INTEGER,
  calories INTEGER,
  avg_hr INTEGER,
  max_hr INTEGER,
  hr_zones_sec_json TEXT,
  training_load REAL,
  aerobic_te REAL,
  anaerobic_te REAL,
  recovery_time_hours REAL,
  session_rpe REAL,
  tissue_impact_tags TEXT NOT NULL DEFAULT '[]',
  soreness_notes TEXT,
  raw_input TEXT,
  raw_garmin_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_activities_date ON activities(activity_date);
CREATE INDEX IF NOT EXISTS idx_activities_sport ON activities(sport_type);

CREATE TABLE IF NOT EXISTS workout_requests (
  request_id TEXT PRIMARY KEY,
  activity_id INTEGER NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  result_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workout_receipts (
  receipt_id TEXT PRIMARY KEY,
  activity_id INTEGER NOT NULL,
  result_json TEXT NOT NULL,
  undo_json TEXT NOT NULL,
  undone INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_receipt_activity ON workout_receipts(activity_id);

CREATE TABLE IF NOT EXISTS daily_health (
  stat_date TEXT PRIMARY KEY REFERENCES daily_readiness(stat_date) ON DELETE CASCADE,
  heart_rate_json TEXT,
  hrv_json TEXT,
  spo2_json TEXT,
  mean_heart_rate REAL,
  min_heart_rate INTEGER,
  max_heart_rate INTEGER,
  pending_sources TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS activity_heart_rate (
  activity_id INTEGER PRIMARY KEY REFERENCES activities(id) ON DELETE CASCADE,
  samples_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS exercises (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  aliases TEXT NOT NULL DEFAULT '[]',
  primary_muscle TEXT NOT NULL,
  sub_muscle TEXT,
  secondary_muscles TEXT NOT NULL DEFAULT '[]',
  movement_pattern TEXT NOT NULL,
  motion_plane TEXT NOT NULL DEFAULT 'sagittal',
  is_unilateral INTEGER NOT NULL DEFAULT 0,
  equipment TEXT NOT NULL DEFAULT 'barbell'
);

CREATE TABLE IF NOT EXISTS workout_sets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  activity_id INTEGER NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  exercise_id INTEGER NOT NULL REFERENCES exercises(id),
  set_index INTEGER NOT NULL,
  phase_type TEXT NOT NULL DEFAULT 'working',
  weight_kg REAL NOT NULL DEFAULT 0,
  reps INTEGER NOT NULL,
  rpe REAL,
  rir REAL,
  tempo TEXT,
  is_warmup INTEGER NOT NULL DEFAULT 0,
  is_effective_hypertrophy INTEGER NOT NULL DEFAULT 1,
  workload REAL NOT NULL DEFAULT 0,
  e1rm REAL,
  notes TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sets_activity ON workout_sets(activity_id);
CREATE INDEX IF NOT EXISTS idx_sets_exercise ON workout_sets(exercise_id);

CREATE TABLE IF NOT EXISTS cardio_metrics (
  activity_id INTEGER PRIMARY KEY REFERENCES activities(id) ON DELETE CASCADE,
  distance_m REAL,
  avg_pace_sec_km REAL,
  gap_pace_sec_km REAL,
  elevation_gain_m REAL,
  elevation_loss_m REAL,
  avg_power_w REAL,
  max_power_w REAL,
  avg_cadence REAL,
  avg_stride_cm REAL,
  vertical_oscillation_mm REAL,
  vertical_ratio_pct REAL,
  ground_contact_time_ms REAL,
  gct_balance_left_pct REAL,
  aerobic_efficiency REAL,
  stamina_start_pct REAL,
  stamina_end_pct REAL,
  weather_temp_c REAL,
  humidity_pct REAL
);

CREATE TABLE IF NOT EXISTS mobility_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  activity_id INTEGER REFERENCES activities(id) ON DELETE SET NULL,
  log_date TEXT NOT NULL,
  joint_area TEXT NOT NULL,
  side TEXT NOT NULL DEFAULT 'both',
  control_type TEXT NOT NULL DEFAULT 'active_end_range',
  drill_name TEXT NOT NULL,
  duration_min REAL,
  rom_score INTEGER,
  notes TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mobility_date ON mobility_logs(log_date);

CREATE TABLE IF NOT EXISTS pain_reaction_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  log_date TEXT NOT NULL,
  activity_id INTEGER REFERENCES activities(id) ON DELETE SET NULL,
  body_part TEXT NOT NULL,
  side TEXT NOT NULL DEFAULT 'center',
  pain_type TEXT NOT NULL DEFAULT 'doms',
  pain_score INTEGER NOT NULL,
  timing TEXT NOT NULL DEFAULT 'during',
  notes TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pain_date ON pain_reaction_logs(log_date);
`;

export function isoNow() {
  return new Date().toISOString();
}

export function todayDate(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function safeJsonParse(raw, fallback) {
  if (!raw || typeof raw !== "string") return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function writeTransaction(db, write) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = write();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function validateDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date) {
    throw new Error("Date must be a valid YYYY-MM-DD");
  }
  return date;
}

/** Open and initialize the SQLite database with the full v3 schema. */
export function openFitnessDb(dbPath, seedFn) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA busy_timeout = 10000;");
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA_SQL);

  writeTransaction(db, () => {
    for (const [table, columns] of Object.entries({
      user_profile: { weekly_focus_json: "TEXT" },
      activities: { route_label: "TEXT" },
      daily_health: { synced_at: "TEXT" },
      pain_reaction_logs: {
        trigger_exercise: "TEXT", adjustment: "TEXT", function_impact: "TEXT",
        followup_to_id: "INTEGER REFERENCES pain_reaction_logs(id)"
      }
    })) {
      const present = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name));
      for (const [column, definition] of Object.entries(columns)) {
        if (!present.has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
      }
    }
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_pain_followup ON pain_reaction_logs(followup_to_id)");
    db.prepare(
      `INSERT OR IGNORE INTO user_profile (id, training_phase, injury_history_json, weekly_target_sets_json, updated_at)
       VALUES (1, 'hypertrophy', '[]', ?, ?)`
    ).run(JSON.stringify(DEFAULT_WEEKLY_TARGETS), isoNow());
    seedFn?.(db);
  });
  return db;
}
