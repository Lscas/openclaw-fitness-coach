/** Logging operations for workouts, warm-ups, pain reactions, mobility, body measurements, and profile. */

import { findExercise, findOrCreateExercise } from "./catalog.js";
import { isoNow, safeJsonParse, todayDate, validateDate, writeTransaction } from "./db.js";
import { randomUUID } from "node:crypto";

const editableActivityFields = [
  "source", "title", "duration_sec", "session_rpe", "soreness_notes", "raw_input", "sub_sport", "route_label", "avg_hr",
  "tissue_impact_tags", "training_load", "updated_at"
];

function activitySnapshot(activity) {
  return Object.fromEntries(editableActivityFields.map((key) => [key, activity[key]]));
}

function deriveTissueTags(sportType, exercisesUsed) {
  const tags = new Set();
  if (sportType === "running" || sportType === "hiit" || sportType === "ball_sport") {
    tags.add("lower_impact");
  }
  for (const ex of exercisesUsed) {
    if (["squat", "hinge", "lunge_unilateral", "power_rfd"].includes(ex.movement_pattern)) {
      if (["quads", "hamstrings", "glutes"].includes(ex.primary_muscle)) {
        tags.add("lower_impact");
      }
      if (ex.equipment === "barbell" && ["squat", "hinge"].includes(ex.movement_pattern)) {
        tags.add("axial_spine");
      }
    }
    if (["horizontal_push", "vertical_push"].includes(ex.movement_pattern)) {
      tags.add("upper_push");
    }
    if (["horizontal_pull", "vertical_pull"].includes(ex.movement_pattern)) {
      tags.add("upper_pull");
    }
  }
  return Array.from(tags);
}

export function findTimedSession(db, { activityDate, sportType, startTime, durationSec, source }) {
  const start = Date.parse(startTime);
  if (!Number.isFinite(start)) return null;
  const tolerance = 15 * 60 * 1000;
  const end = start + (durationSec || 0) * 1000;
  const candidates = db.prepare(
    "SELECT * FROM activities WHERE activity_date = ? AND sport_type = ? AND source = ?"
  ).all(activityDate, sportType, source).filter((row) => {
    const otherStart = Date.parse(row.start_time);
    const otherEnd = otherStart + (row.duration_sec || 0) * 1000;
    return otherStart <= end + tolerance && start <= otherEnd + tolerance;
  });
  return candidates.length === 1 ? candidates[0] : null;
}

function resolveActivityForLog(db, { activityId, activityDate, sportType, title, mergeSameDay, startTime, durationSec, sessionRpe, sorenessNotes, rawInput, runContext, routeLabel }) {
  const now = isoNow();
  let existing = null;
  if (activityId) {
    existing = db.prepare("SELECT * FROM activities WHERE id = ?").get(activityId);
    if (!existing) throw new Error(`Activity not found: ${activityId}`);
  }
  if (!existing && mergeSameDay) {
    const timing = { activityDate, sportType, startTime, durationSec };
    if (startTime) {
      existing = findTimedSession(db, { ...timing, source: "manual" }) ||
        findTimedSession(db, { ...timing, source: "merged" });
    } else {
      existing = db.prepare(
        `SELECT a.* FROM activities a
         WHERE a.activity_date = ? AND a.sport_type = ?
           AND (CASE WHEN a.source = 'manual' THEN a.updated_at
                ELSE (SELECT MAX(created_at) FROM workout_sets WHERE activity_id = a.id) END) >= ?
         ORDER BY a.id DESC LIMIT 1`
      ).get(activityDate, sportType, new Date(Date.now() - 60 * 60 * 1000).toISOString());
    }
    existing ||= findTimedSession(db, {
      ...timing, startTime: startTime || (activityDate === todayDate() ? now : null), source: "garmin"
    });
  }
  if (existing) {
      const before = activitySnapshot(existing);
      db.prepare(
        `UPDATE activities
         SET source = CASE WHEN source = 'garmin' THEN 'merged' ELSE source END,
             title = COALESCE(?, title),
             duration_sec = CASE WHEN source = 'manual' THEN COALESCE(?, duration_sec)
                                 ELSE COALESCE(duration_sec, ?) END,
             session_rpe = COALESCE(?, session_rpe),
             soreness_notes = COALESCE(?, soreness_notes),
             sub_sport = CASE WHEN sport_type='running' AND source='manual' THEN COALESCE(?,sub_sport) ELSE sub_sport END,
             route_label = CASE WHEN sport_type='running' THEN COALESCE(?,route_label) ELSE route_label END,
             raw_input = CASE WHEN ? IS NOT NULL THEN COALESCE(raw_input || '\n', '') || ? ELSE raw_input END,
             updated_at = ?
         WHERE id = ?`
      ).run(
        title ?? null,
        durationSec ?? null,
         durationSec ?? null,
        sessionRpe ?? null,
        sorenessNotes ?? null,
          runContext ?? null,
          routeLabel ?? null,
        rawInput ?? null,
        rawInput ?? null,
        now,
        existing.id
      );
      return { activity: db.prepare("SELECT * FROM activities WHERE id = ?").get(existing.id), before };
  }

  const info = db
    .prepare(
      `INSERT INTO activities
       (activity_date, start_time, sport_type, source, title, duration_sec, session_rpe, soreness_notes, raw_input,
        sub_sport, route_label, created_at, updated_at)
       VALUES (?, ?, ?, 'manual', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      activityDate,
      startTime ?? (activityDate === todayDate() ? now : null),
      sportType,
      title ?? `${sportType} session`,
      durationSec ?? null,
      sessionRpe ?? null,
      sorenessNotes ?? null,
      rawInput ?? null,
      sportType === "running" ? runContext ?? null : null,
      sportType === "running" ? routeLabel ?? null : null,
      now,
      now
    );

  return { activity: db.prepare("SELECT * FROM activities WHERE id = ?").get(info.lastInsertRowid), before: null };
}

/** Log a gym session (warm-up, working sets, optional mobility/pain, or cardio). */
export function logWorkout(db, input) {
  return writeTransaction(db, () => {
    const receiptId = input.request_id || randomUUID();
    const prior = db.prepare("SELECT result_json, undone FROM workout_receipts WHERE receipt_id = ?").get(receiptId);
    if (prior) {
      const receipt = JSON.parse(prior.result_json);
      return { ...receipt, session_action: prior.undone ? "already_undone" : receipt.session_action,
        replayed: true, undone: Boolean(prior.undone) };
    }
    const legacy = db.prepare("SELECT result_json FROM workout_requests WHERE request_id = ?").get(receiptId);
    if (legacy) return { ...JSON.parse(legacy.result_json), replayed: true };
    const changes = { sets: [], mobility: [], pain: [] };
    const result = { ...recordWorkout(db, input, changes), receipt_id: receiptId };
    db.prepare("INSERT INTO workout_receipts (receipt_id,activity_id,result_json,undo_json) VALUES (?,?,?,?)")
      .run(receiptId, result.activity_id, JSON.stringify(result), JSON.stringify(changes));
    return result;
  });
}

function recordWorkout(db, input, changes) {
  const suppliedStart = input.start_time ? new Date(input.start_time) : null;
  if (suppliedStart && !Number.isFinite(suppliedStart.getTime())) throw new Error("Invalid workout start time");
  const activityDate = validateDate(input.activity_date || todayDate(suppliedStart || undefined));
  if (suppliedStart && activityDate !== todayDate(suppliedStart)) throw new Error("Workout date and start time disagree");
  const sportType = input.sport_type || "strength";
  const mergeSameDay = input.merge_same_day !== false;
  const durationSec = input.duration_min != null ? Math.round(numberInRange(input.duration_min, 0, 1440, "duration_min") * 60) : null;
  if (input.session_rpe != null) numberInRange(input.session_rpe, 0, 10, "session_rpe");
  if (!input.title && !durationSec && !input.soreness_notes && !input.sets?.length &&
      !input.mobility?.length && !input.pain_reactions?.length && !input.cardio) {
    throw new Error("Provide a set, movement, duration, cardio data, or workout note");
  }

  const { activity, before } = resolveActivityForLog(db, {
    activityId: input.activity_id,
    activityDate,
    sportType,
    title: input.title,
    mergeSameDay,
    startTime: suppliedStart?.toISOString(),
    durationSec,
    sessionRpe: input.session_rpe,
    sorenessNotes: input.soreness_notes,
    rawInput: input.raw_input,
    runContext: input.running_context,
    routeLabel: input.route_label
  });
  changes.before = before;

  const maxOrderRow = db
    .prepare("SELECT COALESCE(MAX(set_index), 0) AS max_idx FROM workout_sets WHERE activity_id = ?")
    .get(activity.id);
  let nextSetIdx = Number(maxOrderRow?.max_idx ?? 0) + 1;

  const exercisesUsed = [];
  let addedWorkingSets = 0;
  let addedWarmupSets = 0;
  let addedWorkload = 0;
  const e1rmHighlights = [];
  const now = isoNow();

  const insertSet = db.prepare(
    `INSERT INTO workout_sets
     (activity_id, exercise_id, set_index, phase_type, weight_kg, reps, rpe, rir, tempo, is_warmup, is_effective_hypertrophy, workload, e1rm, notes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const addedSets = [];
  for (const item of input.sets || []) {
    const repeat = numberInRange(item.sets_count ?? 1, 1, 100, "sets_count", true);
    const { weight, reps, phaseType, isWarmup, rpe, rir, isEffective, workload, e1rm } = workoutSetValues(item);
    const ex = resolveSetExercise(db, item.exercise, weight, item.exercise_hints);
    exercisesUsed.push(ex);
    addedSets.push({ exercise: ex.name, equipment: ex.equipment, first_set: nextSetIdx,
      last_set: nextSetIdx + repeat - 1, reps, weight_kg: weight, phase_type: phaseType });

    for (let i = 0; i < repeat; i += 1) {
      const inserted = insertSet.run(
        activity.id,
        ex.id,
        nextSetIdx,
        phaseType,
        weight,
        reps,
        rpe,
        rir,
        item.tempo ?? null,
        isWarmup ? 1 : 0,
        isEffective,
        workload,
        e1rm,
        item.notes ?? null,
        now
      );
      changes.sets.push(Number(inserted.lastInsertRowid));
      nextSetIdx += 1;
      addedWorkload += workload;
      if (isWarmup) addedWarmupSets += 1;
      else addedWorkingSets += 1;
    }

    if (e1rm != null) {
      e1rmHighlights.push({ exercise: ex.name, weight_kg: weight, reps, e1rm });
    }
  }

  let addedMobility = 0;
  for (const mob of input.mobility || []) {
    changes.mobility.push(logMobilityEntry(db, { ...mob, log_date: activity.activity_date, activity_id: activity.id }));
    addedMobility += 1;
  }

  let addedPain = 0;
  for (const pain of input.pain_reactions || []) {
    if (pain.followup_to_id != null) throw new Error("Record a next-morning follow-up through the discomfort tool");
    changes.pain.push(logPainEntry(db, { ...pain, log_date: activity.activity_date, activity_id: activity.id }));
    addedPain += 1;
  }

  if (input.cardio && typeof input.cardio === "object") {
    changes.cardioBefore = db.prepare("SELECT * FROM cardio_metrics WHERE activity_id=?").get(activity.id) ?? null;
    upsertCardioMetrics(db, activity.id, input.cardio);
    if (activity.source === "manual" && input.cardio.avg_hr != null) {
      db.prepare("UPDATE activities SET avg_hr=? WHERE id=?")
        .run(numberInRange(input.cardio.avg_hr, 1, 300, "avg_hr", true), activity.id);
    }
  }

  const totalSetsRow = refreshWorkoutTotals(db, activity);
  changes.after = activitySnapshot(db.prepare("SELECT * FROM activities WHERE id=?").get(activity.id));

  // Check injury history alerts against exercises logged today
  const profile = db.prepare("SELECT injury_history_json FROM user_profile WHERE id = 1").get();
  const injuries = safeJsonParse(profile?.injury_history_json, []);
  const injuryAlerts = [];
  if (injuries.length > 0 && exercisesUsed.length > 0) {
    const muscles = new Set(exercisesUsed.map((e) => e.primary_muscle));
    for (const inj of injuries) {
      const area = String(inj.area || "").toLowerCase();
      if ((area.includes("shoulder") && (muscles.has("chest") || muscles.has("shoulders"))) ||
          (area.includes("knee") && muscles.has("quads")) ||
          (area.includes("lumbar") && (muscles.has("hamstrings") || muscles.has("quads")))) {
        injuryAlerts.push(`既往伤病提示 (${inj.area}): ${inj.note || "注意控制动作幅度与代偿"}`);
      }
    }
  }

  return {
    activity_id: activity.id,
    activity_date: activity.activity_date,
    session_title: activity.title,
    session_action: before ? (before.source === "garmin" ? "linked_garmin" : "appended") : "created",
    sport_type: activity.sport_type,
    added_sets: addedSets,
    session_working_sets: totalSetsRow.cnt,
    added_working_sets: addedWorkingSets,
    added_warmup_sets: addedWarmupSets,
    added_workload_kg: Number(addedWorkload.toFixed(2)),
    session_total_workload_kg: Number(Number(totalSetsRow?.wl ?? 0).toFixed(2)),
    added_mobility: addedMobility,
    added_pain_logs: addedPain,
    pain_ids: changes.pain,
    e1rm_highlights: e1rmHighlights,
    injury_alerts: injuryAlerts
  };
}

function workoutSetValues(item) {
  const weight = numberInRange(item.weight_kg ?? 0, 0, 2000, "weight_kg");
  const reps = numberInRange(item.reps, 1, 1000, "reps", true);
  const isWarmup = Boolean(item.is_warmup || item.phase_type === "warmup_mobility");
  const phaseType = isWarmup ? "warmup_mobility" : item.phase_type || "working";
  const rpe = item.rpe != null ? numberInRange(item.rpe, 0, 10, "rpe") : null;
  const rir = item.rir != null ? numberInRange(item.rir, 0, 100, "rir") : null;
  const isEffective = Number(!isWarmup && (rpe >= 7 || (rir != null && rir <= 3)));
  const workload = Number((weight * reps).toFixed(2));
  const e1rm = !isWarmup && weight > 0 ? Number((weight * (1 + reps / 30)).toFixed(2)) : null;
  return { weight, reps, isWarmup, phaseType, rpe, rir, isEffective, workload, e1rm };
}

function resolveSetExercise(db, name, weight, hints) {
  const exercise = weight === 0 && /^(深蹲|squats?)$/i.test(String(name).trim()) ? "徒手深蹲" : name;
  return findOrCreateExercise(db, exercise, hints);
}

function refreshWorkoutTotals(db, activity) {
  const rows = db.prepare(
    `SELECT s.is_warmup, s.workload, e.primary_muscle, e.movement_pattern, e.equipment
       FROM workout_sets s JOIN exercises e ON e.id=s.exercise_id WHERE s.activity_id=?`
  ).all(activity.id);
  const work = rows.filter((row) => !row.is_warmup);
  const tags = deriveTissueTags(activity.sport_type, work);
  let load = activity.training_load;
  if (activity.source === "manual") {
    const durationMin = activity.duration_sec != null ? activity.duration_sec / 60 : work.length * 2.5;
    load = durationMin && activity.session_rpe != null ? Number((durationMin * activity.session_rpe).toFixed(1)) : null;
  }
  db.prepare("UPDATE activities SET tissue_impact_tags=?, training_load=?, updated_at=? WHERE id=?")
    .run(JSON.stringify(tags), load, new Date(Math.max(Date.now(), Date.parse(activity.updated_at) + 1 || 0)).toISOString(), activity.id);
  return { cnt: work.length, wl: rows.reduce((sum, row) => sum + row.workload, 0) };
}

export function correctWorkout(db, input) {
  return writeTransaction(db, () => {
    if (input.action === "undo") return undoWorkout(db, input.receipt_id);
    const activity = db.prepare("SELECT * FROM activities WHERE id=?").get(input.activity_id ?? null);
    if (!activity || activity.source === "garmin") throw new Error("Choose a training session with manually recorded sets");
    if (input.action === "split_sets") return splitWorkoutSets(db, activity, input.set_indexes, input.title);
    if (input.action !== "edit_set") throw new Error("Choose undo, edit_set, or split_sets");
    const prior = db.prepare("SELECT * FROM workout_sets WHERE activity_id=? AND set_index=?")
      .get(activity.id, input.set_index ?? null);
    if (!prior) throw new Error("The requested set was not found in this session");
    const { weight, reps, phaseType, isWarmup, rpe, rir, isEffective, workload, e1rm } = workoutSetValues({
      ...prior, ...input, is_warmup: input.phase_type ? false : prior.is_warmup
    });
    const exerciseId = input.exercise ? resolveSetExercise(db, input.exercise, weight).id : prior.exercise_id;
    db.prepare(
      `UPDATE workout_sets SET exercise_id=?, reps=?, weight_kg=?, rpe=?, rir=?, phase_type=?,
        is_warmup=?, is_effective_hypertrophy=?, workload=?, e1rm=? WHERE id=?`
    ).run(exerciseId, reps, weight, rpe, rir, phaseType, Number(isWarmup), isEffective, workload, e1rm, prior.id);
    const summary = refreshWorkoutTotals(db, activity);
    return { activity_id: activity.id, set_index: prior.set_index, reps, weight_kg: weight, phase_type: phaseType,
      rpe, rir, session_total_workload_kg: Number(summary.wl.toFixed(2)), session_action: "corrected" };
  });
}

function undoWorkout(db, receiptId) {
  const receipt = db.prepare("SELECT * FROM workout_receipts WHERE receipt_id=?").get(receiptId ?? null);
  if (!receipt) throw new Error("Choose the receipt for the training message you want to undo");
  if (receipt.undone) return { receipt_id: receiptId, session_action: "already_undone", activity_id: receipt.activity_id };

  const activity = db.prepare("SELECT * FROM activities WHERE id=?").get(receipt.activity_id);
  const changes = JSON.parse(receipt.undo_json);
  const latest = db.prepare("SELECT receipt_id FROM workout_receipts WHERE activity_id=? AND undone=0 ORDER BY rowid DESC LIMIT 1")
    .get(receipt.activity_id);
  if (latest?.receipt_id !== receiptId || !activity || JSON.stringify(activitySnapshot(activity)) !== JSON.stringify(changes.after)) {
    throw new Error("The session changed after this message. Correct the affected sets directly.");
  }
  for (const [table, ids] of [["workout_sets", changes.sets], ["mobility_logs", changes.mobility], ["pain_reaction_logs", changes.pain]]) {
    for (const id of ids) {
      const removed = db.prepare(`DELETE FROM ${table} WHERE id=? AND activity_id=?`).run(id, activity.id);
      if (removed.changes !== 1) throw new Error("The recorded rows changed after this message");
    }
  }
  if ("cardioBefore" in changes) {
    db.prepare("DELETE FROM cardio_metrics WHERE activity_id=?").run(activity.id);
    if (changes.cardioBefore) {
      const fields = Object.keys(changes.cardioBefore);
      db.prepare(`INSERT INTO cardio_metrics (${fields.join(",")}) VALUES (${fields.map(() => "?").join(",")})`)
        .run(...fields.map((field) => changes.cardioBefore[field]));
    }
  }
  if (changes.before) {
    db.prepare(`UPDATE activities SET ${editableActivityFields.map((key) => `${key}=?`).join(",")} WHERE id=?`)
      .run(...editableActivityFields.map((key) => changes.before[key]), activity.id);
  } else {
    const removed = db.prepare(
      `DELETE FROM activities WHERE id=? AND source='manual' AND garmin_activity_id IS NULL
        AND NOT EXISTS(SELECT 1 FROM workout_sets WHERE activity_id=activities.id)
        AND NOT EXISTS(SELECT 1 FROM mobility_logs WHERE activity_id=activities.id)
        AND NOT EXISTS(SELECT 1 FROM pain_reaction_logs WHERE activity_id=activities.id)
        AND NOT EXISTS(SELECT 1 FROM cardio_metrics WHERE activity_id=activities.id)`
    ).run(activity.id);
    if (removed.changes !== 1) throw new Error("This activity now contains other data. Correct its sets directly.");
  }
  db.prepare("UPDATE workout_receipts SET undone=1 WHERE receipt_id=?").run(receiptId);
  return { receipt_id: receiptId, activity_id: activity.id, session_action: "undone", removed_sets: changes.sets.length };
}

function splitWorkoutSets(db, activity, setIndexes, title) {
  const requested = new Set(setIndexes || []);
  if (!requested.size || [...requested].some((index) => !Number.isInteger(index) || index < 1)) {
    throw new Error("Specify the set numbers to place in a separate session");
  }
  const all = db.prepare("SELECT id,set_index FROM workout_sets WHERE activity_id=? ORDER BY set_index").all(activity.id);
  const moved = all.filter((row) => requested.has(row.set_index));
  if (moved.length !== requested.size || moved.length === all.length) {
    throw new Error("Choose an existing subset of the session's sets");
  }
  const now = isoNow();
  const created = db.prepare(
    `INSERT INTO activities (activity_date,sport_type,source,title,created_at,updated_at)
      VALUES (?,?,'manual',?,?,?) RETURNING *`
  ).get(activity.activity_date, activity.sport_type, title || `${activity.title || "训练"}（分场）`, now, now);
  const move = db.prepare("UPDATE workout_sets SET activity_id=?,set_index=? WHERE id=?");
  moved.forEach((row, index) => move.run(created.id, index + 1, row.id));
  refreshWorkoutTotals(db, activity);
  refreshWorkoutTotals(db, created);
  return { session_action: "split", activity_id: activity.id, new_activity_id: created.id, moved_sets: moved.length,
    notes_location: "original_activity" };
}

function numberInRange(value, min, max, name, integer = false) {
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    throw new Error(`${name} must be ${integer ? "an integer" : "a number"} between ${min} and ${max}`);
  }
  return value;
}

export function upsertCardioMetrics(db, activityId, cardio) {
  const dist = cardio.distance_m != null ? Number(cardio.distance_m) : cardio.distance_km != null ? Number(cardio.distance_km) * 1000 : null;
  const pace = cardio.avg_pace_sec_km != null ? Number(cardio.avg_pace_sec_km) : null;
  let aerobicEff = cardio.aerobic_efficiency != null ? Number(cardio.aerobic_efficiency) : null;
  if (aerobicEff == null && pace && pace > 0 && cardio.avg_hr && Number(cardio.avg_hr) > 0) {
    const speedMPerMin = (1000 / pace) * 60;
    aerobicEff = Number((speedMPerMin / Number(cardio.avg_hr)).toFixed(3));
  }

  db.prepare(
    `INSERT INTO cardio_metrics (
       activity_id, distance_m, avg_pace_sec_km, gap_pace_sec_km, elevation_gain_m, elevation_loss_m,
       avg_power_w, max_power_w, avg_cadence, avg_stride_cm, vertical_oscillation_mm, vertical_ratio_pct,
       ground_contact_time_ms, gct_balance_left_pct, aerobic_efficiency, stamina_start_pct, stamina_end_pct,
       weather_temp_c, humidity_pct
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(activity_id) DO UPDATE SET
       distance_m = COALESCE(excluded.distance_m, cardio_metrics.distance_m),
       avg_pace_sec_km = COALESCE(excluded.avg_pace_sec_km, cardio_metrics.avg_pace_sec_km),
       gap_pace_sec_km = COALESCE(excluded.gap_pace_sec_km, cardio_metrics.gap_pace_sec_km),
       elevation_gain_m = COALESCE(excluded.elevation_gain_m, cardio_metrics.elevation_gain_m),
       elevation_loss_m = COALESCE(excluded.elevation_loss_m, cardio_metrics.elevation_loss_m),
       avg_power_w = COALESCE(excluded.avg_power_w, cardio_metrics.avg_power_w),
       max_power_w = COALESCE(excluded.max_power_w, cardio_metrics.max_power_w),
       avg_cadence = COALESCE(excluded.avg_cadence, cardio_metrics.avg_cadence),
       avg_stride_cm = COALESCE(excluded.avg_stride_cm, cardio_metrics.avg_stride_cm),
       vertical_oscillation_mm = COALESCE(excluded.vertical_oscillation_mm, cardio_metrics.vertical_oscillation_mm),
       vertical_ratio_pct = COALESCE(excluded.vertical_ratio_pct, cardio_metrics.vertical_ratio_pct),
       ground_contact_time_ms = COALESCE(excluded.ground_contact_time_ms, cardio_metrics.ground_contact_time_ms),
       gct_balance_left_pct = COALESCE(excluded.gct_balance_left_pct, cardio_metrics.gct_balance_left_pct),
       aerobic_efficiency = COALESCE(excluded.aerobic_efficiency, cardio_metrics.aerobic_efficiency),
       stamina_start_pct = COALESCE(excluded.stamina_start_pct, cardio_metrics.stamina_start_pct),
       stamina_end_pct = COALESCE(excluded.stamina_end_pct, cardio_metrics.stamina_end_pct),
       weather_temp_c = COALESCE(excluded.weather_temp_c, cardio_metrics.weather_temp_c),
       humidity_pct = COALESCE(excluded.humidity_pct, cardio_metrics.humidity_pct)`
  ).run(
    activityId,
    dist,
    pace,
    cardio.gap_pace_sec_km ?? null,
    cardio.elevation_gain_m ?? null,
    cardio.elevation_loss_m ?? null,
    cardio.avg_power_w ?? null,
    cardio.max_power_w ?? null,
    cardio.avg_cadence ?? null,
    cardio.avg_stride_cm ?? null,
    cardio.vertical_oscillation_mm ?? null,
    cardio.vertical_ratio_pct ?? null,
    cardio.ground_contact_time_ms ?? null,
    cardio.gct_balance_left_pct ?? null,
    aerobicEff,
    cardio.stamina_start_pct ?? null,
    cardio.stamina_end_pct ?? null,
    cardio.weather_temp_c ?? null,
    cardio.humidity_pct ?? null
  );
}

function logMobilityEntry(db, mob) {
  return Number(db.prepare(
    `INSERT INTO mobility_logs (activity_id, log_date, joint_area, side, control_type, drill_name, duration_min, rom_score, notes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    mob.activity_id ?? null,
    mob.log_date || todayDate(),
    mob.joint_area || "other",
    mob.side || "both",
    mob.control_type || "active_end_range",
    mob.drill_name || "mobility drill",
    mob.duration_min ?? null,
    mob.rom_score == null ? null : numberInRange(mob.rom_score, 1, 5, "rom_score", true),
    mob.notes ?? null,
    isoNow()
  ).lastInsertRowid);
}

function logPainEntry(db, pain) {
  const followup = pain.followup_to_id == null ? null :
    db.prepare("SELECT * FROM pain_reaction_logs WHERE id=?").get(pain.followup_to_id);
  if (pain.followup_to_id != null && (!followup || !canFollowUp(followup))) throw new Error("Choose a recorded discomfort episode");
  if (!followup && !pain.body_part?.trim()) throw new Error("Specify the reported body part");
  const date = validateDate(pain.log_date || todayDate());
  if (followup && date !== shiftDate(followup.log_date, 1)) {
    throw new Error("Use the day immediately after the recorded discomfort as the observation date");
  }
  const painScore = numberInRange(pain.pain_score, 0, 10, "pain_score", true);
  const previousFollowup = followup && db.prepare("SELECT id,pain_score FROM pain_reaction_logs WHERE followup_to_id=?").get(followup.id);
  if (previousFollowup) {
    if (previousFollowup.pain_score === painScore) return previousFollowup.id;
    throw new Error("A next-morning observation has already been recorded for this episode");
  }
  return Number(db.prepare(
    `INSERT INTO pain_reaction_logs (log_date, activity_id, body_part, side, pain_type, pain_score,
         timing, notes, created_at, trigger_exercise, adjustment, function_impact, followup_to_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    date,
    followup ? followup.activity_id : pain.activity_id ?? null,
    followup?.body_part || pain.body_part || "unspecified",
    followup?.side || pain.side || "center",
    pain.pain_type || "unspecified",
    painScore,
    followup ? "next_morning_24h" : pain.timing || "during",
    pain.notes ?? null,
    isoNow(),
    followup?.trigger_exercise ?? pain.trigger_exercise ?? null,
    pain.adjustment ?? null,
    pain.function_impact ?? null,
    followup?.id ?? null
  ).lastInsertRowid);
}

function canFollowUp(pain) {
  return pain.pain_score > 0 && pain.timing !== "next_morning_24h";
}

/** Log standalone pain/24h reaction and/or joint mobility entries. */
export function logPainMobility(db, input) {
  return writeTransaction(db, () => recordPainMobility(db, input));
}

function recordPainMobility(db, input) {
  const date = validateDate(input.log_date || todayDate());
  const mobCount = (input.mobility || []).length;
  const painIds = [];

  for (const mob of input.mobility || []) {
    logMobilityEntry(db, { ...mob, log_date: date, activity_id: input.activity_id ?? null });
  }
  for (const pain of input.pain_reactions || []) {
    painIds.push(logPainEntry(db, { ...pain, log_date: date, activity_id: input.activity_id ?? null }));
  }

  return { log_date: date, logged_mobility: mobCount, logged_pain_reactions: painIds.length, pain_ids: painIds };
}

/** Log body weight, waist/arm circumferences, and optional daily nutrition/stress tags. */
export function logBodyMeasurement(db, input) {
  return writeTransaction(db, () => recordBodyMeasurement(db, input));
}

function recordBodyMeasurement(db, input) {
  const date = validateDate(input.measure_date || todayDate());
  const now = isoNow();
  const hasBodyFields = [
    input.weight_kg,
    input.body_fat_pct,
    input.muscle_mass_kg,
    input.waist_cm,
    input.arm_left_cm,
    input.arm_right_cm,
    input.chest_cm,
    input.thigh_left_cm,
    input.thigh_right_cm
  ].some((v) => v != null);

  let measurementId = null;
  if (hasBodyFields) {
    const info = db
      .prepare(
        `INSERT INTO body_measurements
         (measure_date, measure_state, arm_flex_state, weight_kg, body_fat_pct, muscle_mass_kg, waist_cm, arm_left_cm, arm_right_cm, chest_cm, thigh_left_cm, thigh_right_cm, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        date,
        input.measure_state || "fasted_morning",
        input.arm_flex_state || "relaxed",
        input.weight_kg ?? null,
        input.body_fat_pct ?? null,
        input.muscle_mass_kg ?? null,
        input.waist_cm ?? null,
        input.arm_left_cm ?? null,
        input.arm_right_cm ?? null,
        input.chest_cm ?? null,
        input.thigh_left_cm ?? null,
        input.thigh_right_cm ?? null,
        input.notes ?? null,
        now
      );
    measurementId = info.lastInsertRowid;
  }

  if (input.protein_hit != null || input.calorie_bias != null || input.subjective_stress != null) {
    db.prepare(
      `INSERT INTO daily_readiness (stat_date, protein_hit, calorie_bias, subjective_stress, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(stat_date) DO UPDATE SET
         protein_hit = COALESCE(excluded.protein_hit, daily_readiness.protein_hit),
         calorie_bias = COALESCE(excluded.calorie_bias, daily_readiness.calorie_bias),
         subjective_stress = COALESCE(excluded.subjective_stress, daily_readiness.subjective_stress),
         updated_at = excluded.updated_at`
    ).run(
      date,
      input.protein_hit == null ? null : input.protein_hit ? 1 : 0,
      input.calorie_bias ?? null,
      input.subjective_stress ?? null,
      now
    );
  }

  return {
    measure_date: date,
    measurement_id: measurementId,
    weight_kg: input.weight_kg ?? null,
    waist_cm: input.waist_cm ?? null,
    arm_left_cm: input.arm_left_cm ?? null,
    arm_right_cm: input.arm_right_cm ?? null
  };
}

/** Query training history, readiness, pain/mobility, or body trends. */
export function queryHistory(db, input = {}) {
  const topic = input.topic || "summary";
  const days = numberInRange(input.days ?? (topic === "last_exercise" ? 90 : 14), 1, 3660, "days", true);
  const until = validateDate(input.end_date || todayDate());
  const since = validateDate(input.start_date || shiftDate(until, -(days - 1)));
  if (since > until) throw new Error("start_date must be on or before end_date");
  const limit = numberInRange(input.limit ?? 30, 1, 90, "limit", true);
  const window = { since, until };
  if (topic === "recent_receipt") {
    const receipt = db.prepare("SELECT result_json,undone FROM workout_receipts ORDER BY rowid DESC LIMIT 1").get();
    return { latest_receipt: receipt ? { ...JSON.parse(receipt.result_json), undone: Boolean(receipt.undone) } : null };
  }
  if (topic === "pain_followups") return { as_of: until, due: queryPainFollowups(db, until) };
  if (topic === "last_exercise") return lastExerciseSession(db, input.exercise, since, until, limit);

  if (topic === "exercise" || input.muscle) {
    const ex = input.exercise ? findExercise(db, input.exercise) : null;
    if (topic === "exercise" && !ex) return { ...window, exercise: input.exercise ?? null, found: false, sets: [] };
    const sets = db.prepare(
      `SELECT ws.activity_id, a.activity_date, e.name AS exercise_name, e.primary_muscle, ws.set_index,
              ws.weight_kg, ws.reps, ws.rpe, ws.rir, ws.phase_type, ws.workload, ws.e1rm
         FROM workout_sets ws JOIN activities a ON a.id = ws.activity_id JOIN exercises e ON e.id = ws.exercise_id
         WHERE a.activity_date BETWEEN ? AND ?
           AND (? IS NULL OR e.id = ?) AND (? IS NULL OR e.primary_muscle = ? OR e.sub_muscle = ?)
         ORDER BY a.activity_date DESC, a.id DESC, ws.set_index LIMIT ?`
    ).all(since, until, ex?.id ?? null, ex?.id ?? null, input.muscle ?? null, input.muscle ?? null, input.muscle ?? null, limit + 1);
    return { ...window, exercise: ex?.name ?? null, muscle: input.muscle ?? null, sets: sets.slice(0, limit), more_sets: sets.length > limit };
  }

  const healthRows = queryDailyHealth(db, since, until, limit + 1);
  const result = { ...window, readiness: healthRows.slice(0, limit), more_days: healthRows.length > limit };
  if (topic === "health") {
    result.latest_garmin_sync = healthRows.find((row) => row.garmin_synced_at)?.garmin_synced_at ?? null;
    return result;
  }

  const activities = db
    .prepare(
      `SELECT a.id, a.activity_date, a.start_time, a.sport_type, a.sub_sport, a.route_label, a.source, a.title, a.duration_sec,
              a.avg_hr, a.max_hr, a.training_load, a.hr_zones_sec_json, a.soreness_notes,
              cm.distance_m, cm.avg_pace_sec_km, cm.avg_power_w, cm.gct_balance_left_pct, cm.aerobic_efficiency,
              json_array_length(hr.samples_json) AS heart_rate_sample_count
       FROM activities a
       LEFT JOIN cardio_metrics cm ON cm.activity_id = a.id
       LEFT JOIN activity_heart_rate hr ON hr.activity_id = a.id
       WHERE a.activity_date BETWEEN ? AND ? AND (? IS NULL OR a.sport_type = ?)
       ORDER BY a.activity_date DESC, a.id DESC LIMIT ?`
    )
    .all(since, until, input.sport_type ?? null, input.sport_type ?? null, limit + 1);

  const rows = activities.slice(0, limit);
  if (rows.length) {
    for (const activity of rows) activity.sets = [];
    const byActivity = new Map(rows.map((activity) => [activity.id, activity.sets]));
    const sets = db.prepare(
      `SELECT ws.activity_id, e.name AS exercise_name, e.primary_muscle, ws.set_index,
              ws.weight_kg, ws.reps, ws.rpe, ws.rir, ws.phase_type, ws.workload
         FROM workout_sets ws JOIN exercises e ON e.id = ws.exercise_id
        WHERE ws.activity_id IN (${rows.map(() => "?").join(",")})
        ORDER BY ws.activity_id DESC, ws.set_index LIMIT 501`
    ).all(...byActivity.keys());
    for (const set of sets.slice(0, 500)) byActivity.get(set.activity_id).push(set);
    result.more_workout_sets = sets.length > 500;
  }

  return {
    ...result, activities: rows, more_activities: activities.length > limit,
    body: db.prepare("SELECT * FROM body_measurements WHERE measure_date BETWEEN ? AND ? ORDER BY measure_date DESC, id DESC LIMIT ?").all(since, until, limit),
    pain: db.prepare("SELECT * FROM pain_reaction_logs WHERE log_date BETWEEN ? AND ? ORDER BY log_date DESC, id DESC LIMIT ?").all(since, until, limit),
    mobility: db.prepare("SELECT * FROM mobility_logs WHERE log_date BETWEEN ? AND ? ORDER BY log_date DESC, id DESC LIMIT ?").all(since, until, limit)
  };
}

function lastExerciseSession(db, exercise, since, until, limit) {
  const ex = findExercise(db, exercise);
  if (!ex) return { exercise: exercise ?? null, session: null, sets: [] };
  const session = db.prepare(
    `SELECT a.id,a.activity_date,a.title,a.start_time
       FROM activities a JOIN workout_sets s ON s.activity_id=a.id
      WHERE s.exercise_id=? AND s.is_warmup=0 AND a.activity_date BETWEEN ? AND ?
      ORDER BY a.activity_date DESC,a.start_time DESC,a.id DESC LIMIT 1`
  ).get(ex.id, since, until);
  const sets = session ? db.prepare(
    `SELECT set_index,weight_kg,reps,rpe,rir,phase_type FROM workout_sets
      WHERE activity_id=? AND exercise_id=? ORDER BY set_index LIMIT ?`
  ).all(session.id, ex.id, limit + 1) : [];
  const health = queryDailyHealth(db, shiftDate(until, -6), until, 7);
  return { exercise: ex.name, equipment: ex.equipment, session: session ?? null, sets: sets.slice(0, limit),
    more_sets: sets.length > limit, latest_health: health.find((row) => row.hrv_last_night != null || row.resting_hr != null) ?? null,
    recent_hrv_days: health.filter((row) => row.hrv_last_night != null).length,
    latest_garmin_sync: health.find((row) => row.garmin_synced_at)?.garmin_synced_at ?? null,
    due_discomfort_followups: queryPainFollowups(db, until) };
}

export function queryPainFollowups(db, date) {
  return db.prepare(
    `SELECT p.id AS pain_id,p.activity_id,p.body_part,p.side,p.pain_score,p.trigger_exercise,
            p.adjustment,p.function_impact,p.log_date,a.title AS activity_title
       FROM pain_reaction_logs p LEFT JOIN activities a ON a.id=p.activity_id
      WHERE p.log_date=? AND p.pain_score>0 AND p.timing<>'next_morning_24h'
        AND NOT EXISTS(SELECT 1 FROM pain_reaction_logs f
                        WHERE f.followup_to_id=p.id OR
                              (p.activity_id IS NOT NULL AND f.activity_id=p.activity_id AND f.body_part=p.body_part
                               AND f.side=p.side AND f.timing='next_morning_24h' AND f.log_date=?))
      ORDER BY p.id DESC LIMIT 5`
  ).all(shiftDate(date, -1), date);
}

export function queryDailyHealth(db, since, until, limit = 90) {
  return db.prepare(
    `SELECT d.stat_date, d.resting_hr, d.hrv_last_night, d.hrv_7d_avg, d.hrv_status,
            d.sleep_score, d.sleep_total_min, d.sleep_deep_min, d.sleep_rem_min, d.sleep_light_min, d.sleep_awake_min,
            d.training_readiness, d.body_battery_high, d.body_battery_low, d.stress_avg,
            d.spo2_avg, d.respiration_avg, d.skin_temp_delta, d.vo2_max_run, d.endurance_score, d.hill_score,
            d.training_status, d.protein_hit, d.calorie_bias, d.subjective_stress,
            h.min_heart_rate, h.max_heart_rate, h.mean_heart_rate,
            json_array_length(h.heart_rate_json) AS heart_rate_sample_count,
            json_array_length(h.hrv_json) AS hrv_sample_count,
            json_array_length(h.spo2_json) AS spo2_sample_count, h.pending_sources, h.synced_at AS garmin_synced_at
       FROM daily_readiness d LEFT JOIN daily_health h ON h.stat_date = d.stat_date
      WHERE d.stat_date BETWEEN ? AND ? ORDER BY d.stat_date DESC LIMIT ?`
  ).all(since, until, limit).map(({ pending_sources, ...row }) => ({
    ...row, pending_sources: pending_sources == null ? null : JSON.parse(pending_sources)
  }));
}

/** Read or update user profile (training phase, injury history, weekly targets) and exercise catalog. */
export function manageProfile(db, input = {}) {
  const action = input.action || "get";
  if (action === "update_profile") {
    writeTransaction(db, () => {
    const cur = db.prepare("SELECT * FROM user_profile WHERE id = 1").get();
    const phase = input.training_phase || cur.training_phase;
    const injuries = input.injury_history ? JSON.stringify(input.injury_history) : cur.injury_history_json;
    const targets = input.weekly_target_sets ? JSON.stringify(input.weekly_target_sets) : cur.weekly_target_sets_json;
    let focus = cur.weekly_focus_json;
    if (input.weekly_focus === null) focus = null;
    else if (input.weekly_focus) {
      const exercise = findExercise(db, input.weekly_focus.exercise);
      if (!exercise) throw new Error("Choose an exercise already in the catalog");
      const target = numberInRange(input.weekly_focus.target_working_sets, 1, 200, "target_working_sets", true);
      focus = JSON.stringify({ exercise_id: exercise.id, exercise: exercise.name, target_working_sets: target });
    }
    db.prepare(
      `UPDATE user_profile
       SET training_phase = ?, injury_history_json = ?, weekly_target_sets_json = ?, weekly_focus_json = ?, updated_at = ?
       WHERE id = 1`
    ).run(phase, injuries, targets, focus, isoNow());
    });
  } else if (action === "upsert_exercise" && input.exercise) {
    writeTransaction(db, () => findOrCreateExercise(db, input.exercise.name, input.exercise, true));
  }

  const profile = db.prepare("SELECT * FROM user_profile WHERE id = 1").get();
  const exerciseCount = db.prepare("SELECT COUNT(*) AS cnt FROM exercises").get().cnt;
  return {
    training_phase: profile.training_phase,
    injury_history: safeJsonParse(profile.injury_history_json, []),
    weekly_target_sets: safeJsonParse(profile.weekly_target_sets_json, {}),
    weekly_focus: safeJsonParse(profile.weekly_focus_json, null),
    catalog_exercise_count: exerciseCount
  };
}

export function shiftDate(dateStr, deltaDays) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}
