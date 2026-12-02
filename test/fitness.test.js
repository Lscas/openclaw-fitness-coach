import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import plugin from "../index.js";
import { runSixDimensionReview } from "../src/analytics.js";
import { resolveFitnessConfig } from "../src/config.js";
import { findOrCreateExercise, seedExercises } from "../src/catalog.js";
import { openFitnessDb } from "../src/db.js";
import { ingestGarminActivity, normalizeGarminDailyBundle, syncGarminActivity, syncGarminData, syncGarminDay } from "../src/garmin_sync.js";
import { correctWorkout, logBodyMeasurement, logPainMobility, logWorkout, manageProfile, queryHistory } from "../src/logger.js";

// Fixed offset for fixtures that span midnight UTC.
process.env.TZ = "Etc/GMT+10";

test("resolve one state directory for the plugin and standalone scripts", () => {
  const state = path.join(os.tmpdir(), "fitness-example-state");
  const env = { OPENCLAW_STATE_DIR: state, GARMIN_REGION: "cn" };
  const defaults = resolveFitnessConfig({}, env);
  assert.equal(defaults.dbPath, path.join(state, "data", "fitness", "fitness.db"));
  assert.equal(defaults.garminTokenDir, path.join(state, "data", "fitness", "garmin_tokens"));
  assert.equal(defaults.garminRegion, "cn");
  const dbPath = path.join(state, "custom.db");
  assert.equal(resolveFitnessConfig({ dbPath }, { ...env, FITNESS_DB_PATH: "ignored.db" }).dbPath, dbPath);
});

function withTempDb(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fitness-test-"));
  const dbPath = path.join(dir, "fitness.db");
  const db = openFitnessDb(dbPath, seedExercises);
  try {
    fn(db, dbPath);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("catalog seeds exercises and matches Chinese/English aliases", () => {
  withTempDb((db) => {
    const count = db.prepare("SELECT COUNT(*) AS cnt FROM exercises").get().cnt;
    assert.ok(count >= 45);

    assert.equal(findOrCreateExercise(db, "卧推").name, "杠铃平板卧推");
    assert.equal(findOrCreateExercise(db, "RDL").name, "罗马尼亚硬拉");

    const custom = findOrCreateExercise(db, "单臂绳索斜推");
    assert.equal(custom.name, "单臂绳索斜推");
    assert.equal(custom.is_unilateral, 1);

    const mobEx = findOrCreateExercise(db, "胸椎旋转");
    assert.equal(mobEx.movement_pattern, "mobility");
    assert.notEqual(mobEx.primary_muscle, "chest");
  });
});

test("gym warm-up and working sets merge on same day and check injury history", () => {
  withTempDb((db) => {
    manageProfile(db, {
      action: "update_profile",
      training_phase: "hypertrophy",
      injury_history: [{ area: "left_shoulder", note: "前侧轻微撞击史" }]
    });

    const warmup = logWorkout(db, {
      activity_date: "2026-12-01",
      title: "推日训练",
      mobility: [
        { joint_area: "thoracic", side: "both", control_type: "active_end_range", drill_name: "胸椎旋转", duration_min: 5, rom_score: 4 }
      ],
      sets: [
        { exercise: "卧推", weight_kg: 40, reps: 10, sets_count: 2, is_warmup: true }
      ]
    });

    const main = logWorkout(db, {
      activity_date: "2026-12-01",
      duration_min: 55,
      session_rpe: 8,
      sets: [
        { exercise: "卧推", weight_kg: 80, reps: 8, sets_count: 4, rpe: 8 },
        { exercise: "上斜哑铃", weight_kg: 28, reps: 10, sets_count: 3, rpe: 6 } // RPE < 7 -> not counted as effective hypertrophy set
      ],
      pain_reactions: [
        { body_part: "left_shoulder_anterior", side: "left", pain_type: "tendon_ache", pain_score: 2, timing: "warmup_improves" }
      ]
    });

    assert.equal(warmup.activity_id, main.activity_id);
    assert.equal(main.added_working_sets, 7);
    assert.equal(main.session_total_workload_kg, 40 * 10 * 2 + 80 * 8 * 4 + 28 * 10 * 3);
    assert.ok(main.injury_alerts.length >= 1);

    const effectiveCount = db
      .prepare("SELECT COUNT(*) AS cnt FROM workout_sets WHERE activity_id = ? AND is_effective_hypertrophy = 1")
      .get(main.activity_id).cnt;
    assert.equal(effectiveCount, 4);
  });
});

test("garmin sync merges with manual strength session and detects 6-dimension insights", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fitness-garmin-"));
  const dbPath = path.join(dir, "fitness.db");
  const db = openFitnessDb(dbPath, seedExercises);
  try {
    // Baseline week body measurement
    logBodyMeasurement(db, {
      measure_date: "2026-11-15",
      measure_state: "fasted_morning",
      arm_flex_state: "relaxed",
      weight_kg: 73.0,
      waist_cm: 81.0,
      arm_left_cm: 35.8,
      arm_right_cm: 36.0
    });

    // Current week body measurement + nutrition
    logBodyMeasurement(db, {
      measure_date: "2026-12-01",
      measure_state: "fasted_morning",
      arm_flex_state: "relaxed",
      weight_kg: 73.4,
      waist_cm: 81.1,
      arm_left_cm: 36.2,
      arm_right_cm: 36.4,
      protein_hit: true,
      calorie_bias: "surplus"
    });

    // Heavy lower-body session yesterday
    logWorkout(db, {
      activity_date: "2026-11-30",
      start_time: "2026-11-30T13:00:00-10:00",
      title: "下肢深蹲",
      duration_min: 60,
      session_rpe: 8.5,
      sets: [
        { exercise: "深蹲", weight_kg: 120, reps: 5, sets_count: 4, rpe: 8.5 }
      ]
    });
    logWorkout(db, { activity_date: "2026-11-22", sets: [{ exercise: "深蹲", reps: 8 }] });

    // Standalone 24h pain reaction
    logPainMobility(db, { log_date: "2026-11-30", pain_reactions: [
      { body_part: "right_patellar_tendon", side: "right", pain_score: 2, timing: "next_morning_24h" }
    ] });
    logPainMobility(db, {
      log_date: "2026-12-01",
      pain_reactions: [
        { body_part: "right_patellar_tendon", side: "right", pain_type: "tendon_ache", pain_score: 4, timing: "next_morning_24h" }
      ]
    });

    // Sync Garmin daily readiness + strength merge + 3 asymmetric runs
    const syncRes = await syncGarminData(db, {
      payload: {
        daily_readiness: {
          stat_date: "2026-12-01",
          resting_hr: 51,
          hrv_last_night: 64,
          hrv_status: "Balanced",
          sleep_score: 84,
          training_readiness: 82,
          vo2_max_run: 53,
          endurance_score: 6850,
          hill_score: 62
        },
        activities: [
          {
            garmin_activity_id: "g-str-1",
            activity_date: "2026-11-30",
            start_time: "2026-11-30T13:01:00-10:00",
            sport_type: "strength",
            duration_sec: 3600,
            avg_hr: 126,
            training_load: 145
          },
          {
            garmin_activity_id: "g-run-1",
            activity_date: "2026-11-26",
            sport_type: "running",
            duration_sec: 2400,
            distance_m: 8000,
            avg_hr: 148,
            avg_power_w: 285,
            gct_balance_left_pct: 52.1,
            hr_zones_sec: [300, 1700, 400, 0, 0],
            training_load: 110
          },
          {
            garmin_activity_id: "g-run-2",
            activity_date: "2026-11-28",
            sport_type: "running",
            duration_sec: 2500,
            distance_m: 8200,
            avg_hr: 146,
            avg_power_w: 290,
            gct_balance_left_pct: 51.9,
            hr_zones_sec: [200, 1900, 400, 0, 0],
            training_load: 115
          },
          {
            garmin_activity_id: "g-run-3",
            activity_date: "2026-12-01",
            sport_type: "running",
            duration_sec: 2200,
            distance_m: 7500,
            avg_hr: 145,
            avg_power_w: 292,
            gct_balance_left_pct: 52.0,
            hr_zones_sec: [200, 1700, 300, 0, 0],
            training_load: 105
          }
        ]
      }
    });

    assert.equal(syncRes.synced_activities[0].merged_with_manual, true);

    const review = runSixDimensionReview(db, { days: 7, end_date: "2026-12-01" });
    assert.equal(review.hypertrophy.effective_sets_total, 4);
    assert.ok(review.kinesiology.warnings.some((w) => w.includes("额状面")));
    assert.ok(review.kinesiology.warnings.some((w) => w.includes("触地平衡")));
    assert.equal(review.pt_safety_and_mobility.pt_red_flags.length, 1);
    assert.match(review.load_and_override.lower_body_48h_override_alert, /场次 #\d+.*核对计划/);
    assert.equal(review.body_composition.body_comp_quality_signal, "comparable_measurements");
    assert.equal(review.body_composition.circumference_trend.arm_avg_delta_cm, 0.4);

    const hist = queryHistory(db, { days: 7, end_date: "2026-12-01", topic: "exercise", exercise: "深蹲" });
    assert.equal(hist.sets.length, 4);

    const normalized = normalizeGarminDailyBundle("2026-12-01", {
      summary: { restingHeartRate: 50, bodyBatteryHighestValue: 92, totalSteps: 9500 },
      sleep: { dailySleepDTO: { sleepTimeSeconds: 27000, deepSleepSeconds: 5400, sleepScores: { overall: { value: 86 } } } },
      hrv: { hrvSummary: { lastNightAvg: 65, weeklyAvg: 61, status: "BALANCED" } },
      readiness: [{ score: 85 }],
      maxMetrics: [],
      endurance: { overallScore: 7100 },
      hill: { overallScore: 68 }
    });
    assert.equal(normalized.resting_hr, 50);
    assert.equal(normalized.sleep_score, 86);
    assert.equal(normalized.sleep_total_min, 450);
    assert.equal(normalized.hrv_last_night, 65);
    assert.equal(normalized.training_readiness, 85);
    assert.equal(normalized.endurance_score, 7100);
    assert.equal(normalized.hill_score, 68);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("record a work-break workout atomically and return the original result on retry", () => {
  withTempDb((db) => {
    const input = { request_id: "synthetic-1", sets: [{ exercise: "俯卧撑", reps: 12, sets_count: 2 }] };
    assert.throws(() => logWorkout(db, { ...input, pain_reactions: [{ body_part: "knee", pain_score: 11 }] }));
    assert.equal(db.prepare("SELECT COUNT(*) n FROM activities").get().n, 0);
    const first = logWorkout(db, input);
    const replay = logWorkout(db, input);
    assert.equal(replay.activity_id, first.activity_id);
    assert.equal(replay.replayed, true);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM workout_sets").get().n, 2);
    const continued = logWorkout(db, { activity_id: first.activity_id, sets: [{ exercise: "俯卧撑", reps: 10 }] });
    assert.equal(continued.activity_id, first.activity_id);
    assert.equal(db.prepare("SELECT SUM(weight_kg) n FROM workout_sets").get().n, 0);
    logWorkout(db, { activity_id: first.activity_id, sets: [{ exercise: "深蹲", reps: 15 }] });
    const squat = db.prepare("SELECT e.name, e.equipment FROM workout_sets s JOIN exercises e ON e.id = s.exercise_id ORDER BY s.id DESC LIMIT 1").get();
    assert.equal(squat.name, "徒手深蹲");
    assert.equal(squat.equipment, "bodyweight");
  });
});

test("match overlapping Garmin and phone sessions in either arrival order", () => {
  withTempDb((db) => {
    const day = "2026-11-24";
    const morning = logWorkout(db, { activity_date: day, start_time: day + "T08:00:00-10:00",
      duration_min: 10, sets: [{ exercise: "深蹲", reps: 10 }] });
    const evening = logWorkout(db, { activity_date: day, start_time: day + "T17:00:00-10:00",
      sets: [{ exercise: "卧推", reps: 10 }] });
    assert.notEqual(morning.activity_id, evening.activity_id);
    const synced = ingestGarminActivity(db, { activityId: "101", activity_date: day, sport_type: "strength",
      start_time: day + "T08:03:00-10:00", duration_sec: 1200, activityTrainingLoad: 50 });
    assert.equal(synced.activity_id, morning.activity_id);
    const run = { activityId: "102", activity_date: day, sport_type: "running",
      start_time: day + "T09:00:00-10:00", distance_m: 1000, duration_sec: 360,
      vertical_oscillation_mm: 25, hrZones: [0, 1, 2, 3, 4, 5].map((n) => ({ zoneNumber: n, secsInZone: n * 10 })) };
    const watch = ingestGarminActivity(db, run);
    const phone = logWorkout(db, { activity_date: day, sport_type: "running", start_time: day + "T09:01:00-10:00",
      soreness_notes: "synthetic note" });
    assert.equal(phone.activity_id, watch.activity_id);
    const metric = db.prepare(
      "SELECT source, hr_zones_sec_json, vertical_oscillation_mm FROM activities JOIN cardio_metrics ON activity_id = id WHERE id = ?"
    ).get(phone.activity_id);
    assert.equal(metric.source, "merged");
    assert.deepEqual(JSON.parse(metric.hr_zones_sec_json), [10, 20, 30, 40, 50]);
    assert.equal(metric.vertical_oscillation_mm, 25);
  });
});

test("save dated health samples, preserve them across partial sync, and expose only summaries", async () => {
  const db = openFitnessDb(":memory:", seedExercises);
  try {
    const date = "2026-11-25";
    const time = Date.parse(date + "T09:00:00Z");
    const offline = () => { throw new Error("offline"); };
    const garmin = {
      getUserSummary: () => ({ restingHeartRate: 55 }),
      getHeartRates: () => ({ heartRateValues: [[time, 60], [time + 60000, 80], [time + 120000, null]] }),
      getHrvData: () => ({ hrvSummary: { lastNightAvg: 61 }, hrvReadings: [{ readingTimeGMT: date + "T09:00:00", hrvValue: 62 }] }),
      getSpo2Data: () => ({ averageSpO2: 96, spO2HourlyAverages: [[time, 96]] }),
      getSleepData: () => ({ avgSkinTempDeviationC: 0.22 }),
      getTrainingReadiness: () => [{ score: 80 }],
      getTrainingStatus: () => null, getMaxMetrics: () => [], getEnduranceScore: () => null, getHillScore: () => null
    };
    assert.deepEqual((await syncGarminDay(db, garmin, date)).errors, {});
    const partial = await syncGarminDay(db, { ...garmin, getHeartRates: offline }, date);
    assert.equal(partial.errors.heartRates, "Error");
    assert.equal(partial.saved, true);
    const summary = queryHistory(db, { topic: "health", end_date: date }).readiness[0];
    assert.deepEqual([summary.heart_rate_sample_count, summary.hrv_sample_count, summary.spo2_sample_count], [2, 1, 1]);
    assert.equal(summary.mean_heart_rate, 70);
    assert.equal(summary.skin_temp_delta, 0.22);
    assert.equal(summary.raw_garmin_json, undefined);
    assert.equal(summary.heart_rate_json, undefined);
    const outage = await syncGarminDay(db, Object.fromEntries(Object.keys(garmin).map((key) => [key, offline])), "2026-11-26");
    assert.equal(outage.saved, false);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM daily_health").get().n, 1);
    const trend = runSixDimensionReview(db, { end_date: date }).pt_safety_and_mobility.readiness_summary;
    assert.equal(trend.trend.daily_mean_hr_bpm.mean, 70);
    assert.equal(trend.trend.overnight_hrv_ms.mean, 61);
    assert.equal(trend.heart_rate_days, 1);
    const activityInput = { activityId: 77, activity_date: date, sport_type: "running" };
    const activityGarmin = {
      getActivity: () => null, getActivityHrInTimezones: () => [], getActivityWeather: () => null,
      getActivityDetails: () => null
    };
    const activity = await syncGarminActivity(db, activityGarmin, activityInput);
    assert.equal(db.prepare("SELECT json_array_length(samples_json) n FROM activity_heart_rate WHERE activity_id = ?").get(activity.activity_id).n, 0);
    await syncGarminActivity(db, {
      ...activityGarmin, getActivityDetails: () => ({
        metricDescriptors: [{ key: "directTimestamp", metricsIndex: 0 }, { key: "directHeartRate", metricsIndex: 1 }],
        activityDetailMetrics: [{ metrics: [time, 145] }]
      })
    }, activityInput, { reuseExisting: true });
    assert.equal(db.prepare("SELECT json_array_length(samples_json) n FROM activity_heart_rate WHERE activity_id = ?").get(activity.activity_id).n, 1);
  } finally {
    db.close();
  }
});

test("review cutoff excludes future records and requires comparable samples", () => {
  withTempDb((db) => {
    const end = "2026-11-28";
    logWorkout(db, { activity_date: "2026-11-26", start_time: "2026-11-26T09:00:00-10:00",
      sets: [{ exercise: "深蹲", reps: 5, phase_type: "warmup_mobility", rpe: 3 }] });
    logWorkout(db, { activity_date: "2026-11-27", start_time: "2026-11-27T08:00:00-10:00",
      sport_type: "cycling", duration_min: 10, session_rpe: 3 });
    logWorkout(db, { activity_date: "2026-11-30", sets: [{ exercise: "深蹲", reps: 5, weight_kg: 100 }] });
    logBodyMeasurement(db, { measure_date: "2026-11-14", arm_left_cm: 33, waist_cm: 80 });
    logBodyMeasurement(db, { measure_date: end, arm_right_cm: 36, waist_cm: 80 });
    logBodyMeasurement(db, { measure_date: "2026-11-30", weight_kg: 80 });
    for (const log_date of ["2026-11-27", end]) {
      logPainMobility(db, { log_date, pain_reactions: [{ body_part: "knee", pain_score: 4, timing: "next_morning_24h" }] });
    }
    db.prepare("INSERT INTO daily_readiness (stat_date, training_readiness, updated_at) VALUES (?, 80, ?)").run(end, end);
    const review = runSixDimensionReview(db, { end_date: end });
    assert.equal(review.hypertrophy.effective_sets_total, 0);
    assert.equal(review.performance_and_concurrent.concurrent_lower_cardio_overlap_events, 0);
    assert.equal(review.load_and_override.lower_body_48h_override_alert, null);
    assert.equal(review.pt_safety_and_mobility.pt_red_flags.length, 0);
    assert.equal(review.body_composition.current_weight_avg_kg, null);
    assert.equal(review.body_composition.circumference_trend.arm_avg_delta_cm, null);
    const size = () => db.prepare("SELECT COUNT(*) n FROM exercises").get().n;
    const before = size();
    assert.equal(queryHistory(db, { topic: "exercise", exercise: "synthetic unknown exercise" }).found, false);
    assert.equal(size(), before);
  });
});

test("edit counts, split sessions, and undo exactly one receipt without recreating it on retry", () => {
  withTempDb((db) => {
    const input = { request_id: "fast-1", sets: [{ exercise: "卧推", reps: 8, sets_count: 2, weight_kg: 60, rpe: 8 }] };
    const first = logWorkout(db, input);
    assert.equal(first.session_action, "created");
    assert.equal(first.added_sets[0].last_set, 2);
    const second = logWorkout(db, { activity_id: first.activity_id, request_id: "fast-2",
      sets: [{ exercise: "俯卧撑", reps: 12 }] });
    assert.equal(second.session_action, "appended");
    assert.throws(() => correctWorkout(db, { action: "undo", receipt_id: first.receipt_id }), /session changed/);
    assert.equal(correctWorkout(db, { action: "undo", receipt_id: second.receipt_id }).removed_sets, 1);
    assert.equal(correctWorkout(db, { action: "undo", receipt_id: second.receipt_id }).session_action, "already_undone");
    assert.equal(logWorkout(db, { ...input, request_id: "fast-2" }).undone, true);
    const edit = correctWorkout(db, { action: "edit_set", activity_id: first.activity_id, set_index: 2, reps: 6, rpe: null });
    assert.equal(edit.session_total_workload_kg, 840);
    assert.equal(runSixDimensionReview(db).hypertrophy.unknown_effort_sets, 1);
    const split = correctWorkout(db, { action: "split_sets", activity_id: first.activity_id, set_indexes: [2] });
    assert.notEqual(split.new_activity_id, first.activity_id);
    const sessions = queryHistory(db).activities;
    assert.equal(sessions.length, 2);
    assert.equal(sessions.find((a) => a.id === split.new_activity_id).sets[0].reps, 6);

    const third = logWorkout(db, { ...input, request_id: "fast-3", merge_same_day: false });
    assert.equal(correctWorkout(db, { action: "undo", receipt_id: third.receipt_id }).removed_sets, 2);
    assert.equal(logWorkout(db, { ...input, request_id: "fast-3" }).undone, true);
    assert.equal(queryHistory(db).activities.length, 2);
  });
});

test("undo only manual additions to a Garmin activity and restores the original cardio data", () => {
  withTempDb((db) => {
    const day = "2026-11-24";
    const watch = ingestGarminActivity(db, { activityId: 81, activity_date: day, sport_type: "running",
      start_time: day + "T08:00:00-10:00", distance_m: 4000, duration_sec: 1200,
      heart_rate_samples: [[1795543200000, 120]] });
    const added = logWorkout(db, { activity_id: watch.activity_id, title: "edited", cardio: { distance_m: 4500 },
      pain_reactions: [{ body_part: "knee", pain_score: 2 }] });
    assert.equal(added.session_action, "linked_garmin");
    correctWorkout(db, { action: "undo", receipt_id: added.receipt_id });
    const row = db.prepare("SELECT source,distance_m FROM activities JOIN cardio_metrics ON activities.id=cardio_metrics.activity_id").get();
    assert.equal(row.source, "garmin");
    assert.equal(row.distance_m, 4000);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM pain_reaction_logs").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM activity_heart_rate").get().n, 1);
  });
});

test("link one next-morning observation to the reported discomfort and distinguish zero from missing", () => {
  withTempDb((db) => {
    const day = "2026-11-24";
    const outing = logWorkout(db, { activity_date: day, sets: [{ exercise: "深蹲", reps: 10 }],
      pain_reactions: [{ body_part: "knee", side: "left", pain_score: 2, trigger_exercise: "深蹲", adjustment: "减少深度" }] });
    const pending = () => queryHistory(db, { topic: "pain_followups", end_date: "2026-11-25" }).due;
    assert.equal(pending()[0].pain_id, outing.pain_ids[0]);
    const observation = { log_date: "2026-11-25", pain_reactions: [{ followup_to_id: outing.pain_ids[0],
      pain_score: 0, function_impact: "走路不受影响" }] };
    const result = logPainMobility(db, observation);
    assert.equal(logPainMobility(db, observation).pain_ids[0], result.pain_ids[0]);
    assert.equal(pending().length, 0);
    const rows = runSixDimensionReview(db, { end_date: "2026-11-25" }).pt_safety_and_mobility.discomfort_timeline;
    assert.deepEqual(rows.map((r) => [r.activity_id, r.score]), [[outing.activity_id, 2], [outing.activity_id, 0]]);
    assert.equal(rows[1].trigger_exercise, "深蹲");
    assert.equal(rows[1].function_impact, "走路不受影响");
    assert.throws(() => correctWorkout(db, { action: "undo", receipt_id: outing.receipt_id }), /FOREIGN KEY/);
    assert.equal(pending().length, 0);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM workout_sets").get().n, 1);
  });
});

test("look up the latest exercise variant and keep comparable runs and coached sets separate", () => {
  withTempDb((db) => {
    manageProfile(db, { action: "update_profile", weekly_focus: { exercise: "徒手深蹲", target_working_sets: 4 } });
    logWorkout(db, { activity_date: "2026-11-24", sets: [{ exercise: "杠铃深蹲", reps: 5, rpe: 8, weight_kg: 100 }] });
    const activity = logWorkout(db, { activity_date: "2026-11-25", sets: [{ exercise: "徒手深蹲", reps: 12, sets_count: 2 }] });
    const last = queryHistory(db, { topic: "last_exercise", exercise: "自重深蹲", end_date: "2026-11-25" });
    assert.equal(last.equipment, "bodyweight");
    assert.equal(last.session.id, activity.activity_id);
    assert.equal(last.sets.length, 2);
    for (const [index, context] of ["treadmill", "outdoor", "outdoor"].entries()) {
      logWorkout(db, { activity_date: "2026-11-25", merge_same_day: false, sport_type: "running",
        running_context: context, route_label: context === "outdoor" ? "训练路线 A" : undefined,
        cardio: { distance_km: 5, avg_pace_sec_km: 400 - index * 10, avg_hr: 130 } });
    }
    const r = runSixDimensionReview(db, { end_date: "2026-11-25" });
    assert.equal(r.hypertrophy.effective_sets_total, 1);
    assert.equal(r.hypertrophy.unknown_effort_sets, 2);
    assert.equal(r.hypertrophy.weekly_focus.recorded_working_sets, 2);
    assert.equal(r.performance_and_concurrent.avg_aerobic_efficiency, null);
    const groups = r.performance_and_concurrent.running_by_context;
    assert.equal(groups.find((g) => g.context === "treadmill").comparison, null);
    assert.equal(groups.find((g) => g.route === "训练路线 A").comparison.latest.pace_sec_km, 380);
    assert.equal(groups.find((g) => g.route === "训练路线 A").comparison.latest.avg_hr, 130);
    assert.match(r.next_action.evidence, /2\/4/);
  });
});

test("OpenClaw plugin registers all 8 tools cleanly", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fitness-plugin-"));
  const dbPath = path.join(dir, "plugin.db");
  const tools = [];
  let cleanupFn = null;

  try {
    plugin.register({
      pluginConfig: { dbPath },
      lifecycle: {
        registerRuntimeLifecycle: (entry) => {
          cleanupFn = entry.cleanup;
        }
      },
      registerTool: (tool) => tools.push(tool)
    });

    assert.equal(tools.length, 8);
    const logTool = tools.find((t) => t.name === "fitness_log_workout");
    const reviewTool = tools.find((t) => t.name === "fitness_analyze_review");
    const r1 = await logTool.execute("c1", { sets: [{ exercise: "引体向上", weight_kg: 0, reps: 10, sets_count: 3, rpe: 8 }] });
    assert.equal(r1.details.added_working_sets, 3);

    const r2 = await reviewTool.execute("c2", { days: 7 });
    assert.equal(r2.details.hypertrophy.effective_sets_total, 3);
  } finally {
    if (cleanupFn) cleanupFn();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
