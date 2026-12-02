/** Deterministic 6-dimension fitness, kinesiology, PT safety, and body composition review engine. */

import { safeJsonParse, todayDate, validateDate } from "./db.js";
import { queryDailyHealth, queryPainFollowups, shiftDate } from "./logger.js";

function round2(n) {
  return n == null || Number.isNaN(n) ? null : Number(n.toFixed(2));
}

function avg(nums) {
  const valid = nums.filter((n) => n != null && !Number.isNaN(n));
  if (valid.length === 0) return null;
  return valid.reduce((a, b) => a + b, 0) / valid.length;
}

function analyzeHypertrophy(db, { startDate, endDate, prevStartDate, prevEndDate, trainingPhase, targetSets, weeklyFocus }) {
  const curSets = db
    .prepare(
      `SELECT ws.*, e.name AS exercise_name, e.primary_muscle, e.sub_muscle
       FROM workout_sets ws
       JOIN activities a ON a.id = ws.activity_id
       JOIN exercises e ON e.id = ws.exercise_id
       WHERE a.activity_date BETWEEN ? AND ?`
    )
    .all(startDate, endDate);

  const prevSets = db
    .prepare(
      `SELECT ws.workload, ws.is_effective_hypertrophy
       FROM workout_sets ws
       JOIN activities a ON a.id = ws.activity_id
       WHERE a.activity_date >= ? AND a.activity_date <= ?`
    )
    .all(prevStartDate, prevEndDate);

  const effectiveByMuscle = {};
  const effectiveBySubMuscle = {};
  const exerciseBestE1rm = {};
  let totalWorkload = 0;
  let effectiveSetCount = 0;
  let warmupSetCount = 0;
  let unknownEffort = 0;
  const unknownByMuscle = {};

  for (const s of curSets) {
    totalWorkload += Number(s.workload || 0);
    if (s.is_warmup) {
      warmupSetCount += 1;
      continue;
    }
    if (s.rpe == null && s.rir == null) {
      unknownEffort += 1;
      unknownByMuscle[s.primary_muscle] = (unknownByMuscle[s.primary_muscle] || 0) + 1;
    } else if (s.is_effective_hypertrophy) {
      effectiveSetCount += 1;
      effectiveByMuscle[s.primary_muscle] = (effectiveByMuscle[s.primary_muscle] || 0) + 1;
      if (s.sub_muscle) {
        effectiveBySubMuscle[s.sub_muscle] = (effectiveBySubMuscle[s.sub_muscle] || 0) + 1;
      }
    }
    if (s.e1rm != null) {
      const curBest = exerciseBestE1rm[s.exercise_name] || 0;
      if (s.e1rm > curBest) exerciseBestE1rm[s.exercise_name] = s.e1rm;
    }
  }

  const prevWorkload = prevSets.reduce((acc, s) => acc + Number(s.workload || 0), 0);
  const workloadDeltaPct =
    prevWorkload > 0 ? round2(((totalWorkload - prevWorkload) / prevWorkload) * 100) : null;

  const muscleGaps = [];
  for (const [muscle, target] of Object.entries(targetSets)) {
    const actual = effectiveByMuscle[muscle] || 0;
    const unknown = unknownByMuscle[muscle] || 0;
    if (effectiveSetCount && actual + unknown < target * 0.7) {
      muscleGaps.push({ muscle, actual_effective_sets: actual, unknown_effort_sets: unknown, target_sets: target });
    }
  }

  const baselineStart = shiftDate(startDate, -28);
  const sessions = db
    .prepare(
      `SELECT e.name AS exercise_name, a.activity_date, MAX(ws.e1rm) AS e1rm
       FROM workout_sets ws
       JOIN activities a ON a.id = ws.activity_id
       JOIN exercises e ON e.id = ws.exercise_id
       WHERE a.activity_date BETWEEN ? AND ? AND ws.e1rm IS NOT NULL AND ws.is_warmup = 0
       GROUP BY e.name, a.id ORDER BY a.activity_date, a.start_time, a.id`
    )
    .all(baselineStart, endDate);

  const strengthSignals = [];
  for (const [name, curE1rm] of Object.entries(exerciseBestE1rm)) {
    const history = sessions.filter((row) => row.exercise_name === name);
    const base = Math.max(0, ...history.filter((row) => row.activity_date < startDate).map((row) => row.e1rm));
    const recent = history.slice(-4);
    const pct = base ? round2(((curE1rm - base) / base) * 100) : null;
    let status = "insufficient_baseline";
    if (trainingPhase === "cut" && base) status = pct >= -5 ? "cut_retention_ok" : "strength_below_baseline";
    else if (trainingPhase === "hypertrophy" && recent.length === 4 &&
      recent.slice(1).every((row) => row.e1rm <= recent[0].e1rm)) status = "three_sessions_without_progress";
    else if (base) status = pct > 0 ? "progressing" : "comparing_e1rm";
    strengthSignals.push({ exercise: name, current_e1rm: curE1rm, baseline_e1rm: base || null, delta_pct: pct, status });
  }

  const missingSubMuscles = effectiveSetCount ? ["rear_delt", "rotator_cuff_er", "glute_med", "lower_trap", "upper_chest"].filter(
    (sub) => !effectiveBySubMuscle[sub]
  ) : [];

  return {
    training_phase: trainingPhase,
    working_sets_total: curSets.length - warmupSetCount,
    effective_sets_total: effectiveSetCount,
    unknown_effort_sets: unknownEffort,
    weekly_focus: weeklyFocus ? {
      ...weeklyFocus, recorded_working_sets: curSets.filter((set) => set.exercise_id === weeklyFocus.exercise_id && !set.is_warmup).length
    } : null,
    warmup_sets_total: warmupSetCount,
    total_workload_kg: round2(totalWorkload),
    prev_period_workload_kg: round2(prevWorkload),
    workload_delta_pct: workloadDeltaPct,
    effective_sets_by_muscle: effectiveByMuscle,
    effective_sets_by_sub_muscle: effectiveBySubMuscle,
    under_target_muscles: muscleGaps,
    missing_priority_sub_muscles: missingSubMuscles,
    strength_signals: strengthSignals
  };
}

function analyzeKinesiology(db, startDate, endDate, mobilityLogs) {
  const sets = db
    .prepare(
      `SELECT ws.is_warmup, e.movement_pattern, e.motion_plane, e.is_unilateral
       FROM workout_sets ws
       JOIN activities a ON a.id = ws.activity_id
       JOIN exercises e ON e.id = ws.exercise_id
       WHERE a.activity_date BETWEEN ? AND ? AND ws.is_warmup = 0`
    )
    .all(startDate, endDate);

  const byPattern = {};
  const byPlane = { sagittal: 0, frontal: 0, transverse: 0, multi: 0 };
  let unilateralCount = 0;

  for (const s of sets) {
    byPattern[s.movement_pattern] = (byPattern[s.movement_pattern] || 0) + 1;
    if (s.motion_plane in byPlane) {
      byPlane[s.motion_plane] += 1;
    }
    if (s.is_unilateral) unilateralCount += 1;
  }

  const hPush = byPattern.horizontal_push || 0;
  const hPull = byPattern.horizontal_pull || 0;
  const vPush = byPattern.vertical_push || 0;
  const vPull = byPattern.vertical_pull || 0;
  const squat = byPattern.squat || 0;
  const hinge = byPattern.hinge || 0;
  const totalWorking = sets.length;

  const warnings = [];
  if (hPull > 0 && hPush / hPull > 1.3) {
    warnings.push(`水平推:水平拉比值偏高 (${hPush}:${hPull})，注意圆肩与肩前侧过度紧张`);
  } else if (hPush > 3 && hPull === 0) {
    warnings.push("有水平推训练但零水平拉，严重推拉失衡");
  }
  if (vPush > 3 && vPull === 0) {
    warnings.push("有垂直推训练但零垂直拉");
  }
  if (squat > 3 && hinge === 0) {
    warnings.push("膝主导(Squat)有训练但零髋主导(Hinge)，注意前后链失衡");
  }
  if (totalWorking > 0 && byPlane.frontal === 0) {
    const recentPlanes = db.prepare(
      `SELECT COUNT(DISTINCT CASE WHEN a.activity_date >= ? THEN 1 ELSE 0 END) AS weeks,
              SUM(e.motion_plane = 'frontal') AS frontal
         FROM workout_sets ws JOIN activities a ON a.id = ws.activity_id JOIN exercises e ON e.id = ws.exercise_id
        WHERE a.activity_date BETWEEN ? AND ? AND ws.is_warmup = 0`
    ).get(shiftDate(endDate, -6), shiftDate(endDate, -13), endDate);
    if (recentPlanes.weeks === 2 && recentPlanes.frontal === 0) warnings.push("过去两周的已记录正式组中缺少额状面动作");
  }
  if (totalWorking > 0 && (byPattern.scapular_stability || 0) === 0) {
    warnings.push("缺少肩胛稳定/肩袖外旋动作");
  }

  // Check Garmin GCT Balance multi-run trend over last 28d
  const gctRuns = db
    .prepare(
      `SELECT a.activity_date, cm.gct_balance_left_pct
       FROM cardio_metrics cm
       JOIN activities a ON a.id = cm.activity_id
       WHERE a.sport_type = 'running' AND a.activity_date BETWEEN ? AND ? AND cm.gct_balance_left_pct IS NOT NULL
       ORDER BY a.activity_date DESC, a.start_time DESC, a.id DESC LIMIT 5`
    )
    .all(shiftDate(endDate, -27), endDate);

  let gctSymmetryAlert = null;
  if (gctRuns.length >= 3) {
    const diffs = gctRuns.map((r) => r.gct_balance_left_pct - 50);
    const sameSideLeft = diffs.every((d) => d > 1.5);
    const sameSideRight = diffs.every((d) => d < -1.5);
    if (sameSideLeft || sameSideRight) {
      const avgLeft = round2(avg(gctRuns.map((r) => r.gct_balance_left_pct)));
      gctSymmetryAlert = `最近 ${gctRuns.length} 次跑步触地平衡持续偏向${sameSideLeft ? "左侧" : "右侧"} (均值 L=${avgLeft}%)，建议排查单侧下肢力量与髋活动度`;
      warnings.push(gctSymmetryAlert);
    }
  }

  // Check L/R mobility asymmetry
  const paired = new Map();
  for (const row of mobilityLogs) {
    if (row.rom_score == null || row.side === "both") continue;
    const key = [row.joint_area, row.drill_name, row.control_type].join("|");
    if (!paired.has(key)) paired.set(key, { joint_area: row.joint_area, drill: row.drill_name, left: [], right: [] });
    paired.get(key)[row.side]?.push(row.rom_score);
  }
  const mobilitySymmetry = Array.from(paired.values()).filter((row) => row.left.length && row.right.length)
    .map((row) => ({ joint_area: row.joint_area, drill: row.drill, left: round2(avg(row.left)), right: round2(avg(row.right)) }));

  return {
    sets_by_pattern: byPattern,
    sets_by_plane: byPlane,
    unilateral_share_pct: totalWorking > 0 ? round2((unilateralCount / totalWorking) * 100) : null,
    ratios: {
      horizontal_push_pull: hPull > 0 ? round2(hPush / hPull) : null,
      vertical_push_pull: vPull > 0 ? round2(vPush / vPull) : null,
      squat_hinge: hinge > 0 ? round2(squat / hinge) : null
    },
    gct_recent_runs: gctRuns,
    mobility_left_right: mobilitySymmetry,
    warnings
  };
}

function analyzePtAndMobility(db, startDate, endDate, prevStartDate, prevEndDate, mobilityLogs) {
  const pains = db
    .prepare("SELECT * FROM pain_reaction_logs WHERE log_date BETWEEN ? AND ? ORDER BY log_date, id")
    .all(shiftDate(startDate, -28), endDate);

  const redFlags = [];
  const painById = new Map(pains.map((row) => [row.id, row]));
  const timeline = [];
  const previousReaction = new Map();
  for (const p of pains) {
    const key = JSON.stringify([p.body_part, p.side]);
    const previous = painById.get(p.followup_to_id) ?? previousReaction.get(key);
    const increase = previous && previous.log_date < p.log_date ? p.pain_score - previous.pain_score : null;
    if (p.timing === "next_morning_24h") previousReaction.set(key, p);
    if (
      p.log_date >= startDate && (
        p.pain_type === "sharp_joint" ||
        p.pain_type === "nerve_radiating" ||
        p.timing === "worsens_during" ||
        (p.timing === "next_morning_24h" && p.pain_score > 3 && increase >= 2)
      )
    ) {
      redFlags.push({
        log_date: p.log_date,
        body_part: p.body_part,
        side: p.side,
        pain_type: p.pain_type,
        pain_score: p.pain_score,
        timing: p.timing,
        previous_next_morning_score: p.timing === "next_morning_24h" && increase != null ? previous.pain_score : null,
        activity_id: p.activity_id,
        pain_id: p.id,
        trigger_exercise: p.trigger_exercise,
        function_impact: p.function_impact,
        action: "核对这次不适记录和相关动作"
      });
    }
    if (p.log_date >= startDate) timeline.push({ id: p.id, activity_id: p.activity_id,
      date: p.log_date, body_part: p.body_part, side: p.side, score: p.pain_score, timing: p.timing,
      trigger_exercise: p.trigger_exercise, adjustment: p.adjustment, function_impact: p.function_impact,
      followup_to_id: p.followup_to_id });
  }

  const byJoint = {};
  let passiveCount = 0;
  let activeCount = 0;
  for (const m of mobilityLogs) {
    byJoint[m.joint_area] = (byJoint[m.joint_area] || 0) + 1;
    if (m.control_type === "passive_stretch") passiveCount += 1;
    else activeCount += 1;
  }

  const missingJoints = mobilityLogs.length ? ["thoracic", "shoulder", "hip", "ankle"].filter((j) => !byJoint[j]) : [];
  const readinessRows = queryDailyHealth(db, startDate, endDate);
  const previousHealth = queryDailyHealth(db, prevStartDate, prevEndDate);
  const trend = {};
  for (const [label, metric] of Object.entries({
    resting_hr_bpm: "resting_hr", daily_mean_hr_bpm: "mean_heart_rate", overnight_hrv_ms: "hrv_last_night",
    spo2_pct: "spo2_avg", sleep_score: "sleep_score", training_readiness: "training_readiness"
  })) {
    const current = readinessRows.map((row) => row[metric]).filter((n) => n != null);
    const prior = previousHealth.map((row) => row[metric]).filter((n) => n != null);
    trend[label] = { mean: round2(avg(current)), days: current.length, previous_mean: round2(avg(prior)), previous_days: prior.length,
      delta: current.length && prior.length ? round2(avg(current) - avg(prior)) : null };
  }

  return {
    pain_logs_count: pains.filter((row) => row.log_date >= startDate).length,
    pt_red_flags: redFlags,
    discomfort_timeline: timeline.slice(-20),
    due_discomfort_followups: queryPainFollowups(db, endDate),
    mobility_by_joint: byJoint,
    missing_priority_joints: missingJoints,
    mobility_control_split: { passive_stretch: passiveCount, active_end_range: activeCount },
    mobility_control_note: passiveCount && !activeCount ? "本期只记录了被动拉伸，暂无主动末端控制记录" : null,
    readiness_summary: {
      days_recorded: readinessRows.length,
      avg_hrv: round2(avg(readinessRows.map((r) => r.hrv_last_night))),
      avg_rhr: round2(avg(readinessRows.map((r) => r.resting_hr))),
      avg_sleep_score: round2(avg(readinessRows.map((r) => r.sleep_score))),
      avg_training_readiness: round2(avg(readinessRows.map((r) => r.training_readiness))),
      latest_garmin_sync: readinessRows.find((row) => row.garmin_synced_at)?.garmin_synced_at ?? null,
      trend,
      heart_rate_days: readinessRows.filter((row) => row.heart_rate_sample_count > 0).length,
      hrv_series_days: readinessRows.filter((row) => row.hrv_sample_count > 0).length,
      spo2_series_days: readinessRows.filter((row) => row.spo2_sample_count > 0).length,
      latest: readinessRows[0]
        ? {
            stat_date: readinessRows[0].stat_date,
            training_readiness: readinessRows[0].training_readiness,
            hrv_last_night: readinessRows[0].hrv_last_night,
            hrv_7d_avg: readinessRows[0].hrv_7d_avg,
            hrv_status: readinessRows[0].hrv_status,
            sleep_score: readinessRows[0].sleep_score,
            training_status: readinessRows[0].training_status
          }
        : null
    }
  };
}

function heavyLowerSessions(db, startDate, endDate) {
  return db.prepare(
    `SELECT a.id, a.activity_date, a.start_time, a.duration_sec, a.title
       FROM activities a JOIN workout_sets s ON s.activity_id = a.id JOIN exercises e ON e.id = s.exercise_id
      WHERE a.activity_date BETWEEN ? AND ? AND a.sport_type = 'strength' AND s.is_warmup = 0
        AND e.primary_muscle IN ('quads', 'hamstrings', 'glutes')
        AND e.movement_pattern IN ('squat', 'hinge', 'lunge_unilateral')
        AND COALESCE(s.rpe, CASE WHEN s.rir IS NOT NULL THEN 10 - s.rir END, a.session_rpe) >= 8
      GROUP BY a.id HAVING COUNT(*) >= 3 ORDER BY a.activity_date DESC, a.start_time DESC`
  ).all(startDate, endDate).filter((row) => Number.isFinite(Date.parse(row.start_time)));
}

function analyzePerformanceAndConcurrent(db, startDate, endDate, lowerSessions) {
  const runs = db
    .prepare(
      `SELECT a.id, a.activity_date, a.start_time, a.duration_sec, a.sport_type, a.sub_sport, a.route_label,
              a.session_rpe, a.avg_hr, a.hr_zones_sec_json,
              cm.distance_m, cm.avg_pace_sec_km, cm.avg_power_w, cm.aerobic_efficiency
       FROM activities a
       LEFT JOIN cardio_metrics cm ON cm.activity_id = a.id
       WHERE a.activity_date BETWEEN ? AND ? AND a.sport_type IN ('running', 'cycling', 'swimming', 'hiit')
       ORDER BY a.activity_date ASC, a.start_time ASC, a.id ASC`
    )
    .all(startDate, endDate);

  let totalDistanceKm = 0;
  let zLowSec = 0;
  let zHighSec = 0;
  const runGroups = new Map();
  const concurrent = [];
  let runningDistanceKm = 0;
  let zoneDays = 0;

  for (const r of runs) {
    if (r.distance_m) totalDistanceKm += r.distance_m / 1000;
    if (r.sport_type !== "running") continue;
    runningDistanceKm += (r.distance_m || 0) / 1000;
    const context = runningContext(r.sub_sport);
    const key = JSON.stringify([context, r.route_label]);
    if (!runGroups.has(key)) runGroups.set(key, { context, route: r.route_label, count: 0, distance: 0, comparable: [] });
    const group = runGroups.get(key);
    group.count += 1;
    group.distance += (r.distance_m || 0) / 1000;
    if (r.aerobic_efficiency != null) group.comparable.push(r);
    const zones = safeJsonParse(r.hr_zones_sec_json, null);
    let zoneTotal = 0;
    let high = 0;
    if (Array.isArray(zones) && zones.length >= 5) {
      zLowSec += Number(zones[0] || 0) + Number(zones[1] || 0);
      zHighSec += Number(zones[2] || 0) + Number(zones[3] || 0) + Number(zones[4] || 0);
      zoneTotal = zones.reduce((sum, sec) => sum + Number(sec || 0), 0);
      high = Number(zones[3] || 0) + Number(zones[4] || 0);
      if (zoneTotal > 0) zoneDays += 1;
    }
    const runTime = Date.parse(r.start_time);
    if (!Number.isFinite(runTime) || !(r.session_rpe >= 8 || (high >= 300 && high / zoneTotal >= 0.2))) continue;
    for (const strength of lowerSessions) {
      const lowerTime = Date.parse(strength.start_time);
      const firstEnd = lowerTime <= runTime
        ? lowerTime + (strength.duration_sec || 0) * 1000
        : runTime + (r.duration_sec || 0) * 1000;
      const gapHours = (Math.max(lowerTime, runTime) - firstEnd) / 3600000;
      if (gapHours < 24) concurrent.push({
        running_id: r.id, strength_id: strength.id, gap_hours: round2(Math.max(0, gapHours)),
        first: lowerTime <= runTime ? "strength" : "running"
      });
    }
  }

  const totalZSec = zLowSec + zHighSec;
  const lowZonePct = totalZSec > 0 ? round2((zLowSec / totalZSec) * 100) : null;

  const power = db
    .prepare(
      `SELECT COUNT(*) AS sets, COUNT(DISTINCT a.id) AS sessions FROM workout_sets ws
       JOIN activities a ON a.id = ws.activity_id
       JOIN exercises e ON e.id = ws.exercise_id
       WHERE a.activity_date BETWEEN ? AND ? AND ws.is_warmup = 0 AND e.movement_pattern = 'power_rfd'`
    )
    .get(startDate, endDate);

  const garminPerf = db
    .prepare(
      `SELECT stat_date, vo2_max_run, endurance_score, hill_score, lt_hr, lt_pace_sec,
              load_focus_low_aerobic, load_focus_high_aerobic, load_focus_anaerobic
       FROM daily_readiness
       WHERE stat_date BETWEEN ? AND ?
         AND (vo2_max_run IS NOT NULL OR endurance_score IS NOT NULL OR hill_score IS NOT NULL OR load_focus_low_aerobic IS NOT NULL)
       ORDER BY stat_date DESC LIMIT 1`
    )
    .get(startDate, endDate);

  const runningByContext = Array.from(runGroups.values(), ({ context, route, count, distance, comparable }) => {
    const first = comparable[0];
    const last = comparable.at(-1);
    const summarize = (run) => ({ activity_id: run.id, date: run.activity_date, pace_sec_km: run.avg_pace_sec_km, avg_hr: run.avg_hr });
    return { context, route, sessions: count, distance_km: round2(distance), pace_hr_samples: comparable.length,
      comparison: context !== "unknown" && comparable.length >= 2 ? { first: summarize(first), latest: summarize(last) } : null };
  });
  const comparableSeries = runGroups.size === 1 && runningByContext[0].context !== "unknown"
    ? Array.from(runGroups.values())[0].comparable.map((run) => run.aerobic_efficiency) : [];
  return {
    cardio_sessions: runs.length,
    total_distance_km: round2(totalDistanceKm),
    running_distance_km: round2(runningDistanceKm),
    running_sessions: runs.filter((row) => row.sport_type === "running").length,
    avg_aerobic_efficiency: round2(avg(comparableSeries)),
    running_efficiency_first: comparableSeries[0] ?? null,
    running_efficiency_latest: comparableSeries.at(-1) ?? null,
    running_by_context: runningByContext,
    running_sessions_with_zones: zoneDays,
    zone_1_2_share_pct: lowZonePct,
    power_rfd_sets: power.sets,
    power_rfd_sessions: power.sessions,
    concurrent_lower_cardio_overlap_events: concurrent.length,
    concurrent_examples: concurrent.slice(0, 10),
    garmin_performance_snapshot: garminPerf || null
  };
}

function runningContext(subSport) {
  if (subSport?.includes("treadmill")) return "treadmill";
  if (subSport?.includes("trail")) return "trail";
  if (["running", "outdoor", "track_running", "street_running"].includes(subSport)) return "outdoor";
  return "unknown";
}

function analyzeLoadAndOverride(db, endDate, cutoff, lowerSessions) {
  const start7 = shiftDate(endDate, -6);
  const start28 = shiftDate(endDate, -27);
  const acts28 = db
    .prepare(
      `SELECT activity_date, source, training_load, tissue_impact_tags,
              COALESCE(json_extract(raw_garmin_json, '$.training_load'),
                       json_extract(raw_garmin_json, '$.activityTrainingLoad'),
                       json_extract(raw_garmin_json, '$.summaryDTO.activityTrainingLoad')) AS epoc
       FROM activities WHERE activity_date BETWEEN ? AND ?`
    )
    .all(start28, endDate);

  let load7 = 0;
  let load28 = 0;
  let manual7 = 0;
  let manualMeasured = 0;
  let manualUnknown = 0;
  let epocCount = 0;
  const localLoad7 = { lower_impact: 0, axial_spine: 0, upper_push: 0, upper_pull: 0 };

  for (const a of acts28) {
    if (a.epoc != null) epocCount += 1;
    const tl = Number(a.epoc || 0);
    load28 += tl;
    if (a.activity_date >= start7) {
      load7 += tl;
      if (a.source === "manual") {
        if (a.training_load == null) manualUnknown += 1;
        else {
          manual7 += a.training_load;
          manualMeasured += 1;
        }
      }
      const tags = safeJsonParse(a.tissue_impact_tags, []);
      for (const tag of tags) {
        if (tag in localLoad7) localLoad7[tag] += tl;
      }
    }
  }

  const firstGarmin = db.prepare("SELECT MIN(activity_date) AS date FROM activities WHERE garmin_activity_id IS NOT NULL").get().date;
  const chronicWeeklyAvg = epocCount && firstGarmin <= start28 ? load28 / 4 : null;
  const acwr = chronicWeeklyAvg > 0 ? round2(load7 / chronicWeeklyAvg) : null;

  const latestReadiness = db
    .prepare("SELECT training_readiness FROM daily_readiness WHERE stat_date = ?")
    .get(endDate);

  const recentHeavyLower = lowerSessions.find((row) => {
    const end = Date.parse(row.start_time) + (row.duration_sec || 0) * 1000;
    return end <= cutoff && cutoff - end < 48 * 3600000;
  });
  const lowerBodyOverrideAlert = recentHeavyLower && latestReadiness?.training_readiness >= 75
    ? `过去48小时内记录到高负荷下肢训练（${recentHeavyLower.activity_date}，场次 #${recentHeavyLower.id}）。安排高强度间歇前，结合这场训练和当前感受核对计划。` : null;

  return {
    garmin_epoc_7d: epocCount ? round2(load7) : null,
    manual_estimated_load_7d: manualMeasured ? round2(manual7) : null,
    manual_load_unknown_sessions: manualUnknown,
    chronic_weekly_avg_28d: round2(chronicWeeklyAvg),
    acwr,
    acwr_status: acwr == null ? "insufficient_baseline" : "garmin_epoc_ratio",
    garmin_epoc_by_tissue_tag_7d: Object.fromEntries(Object.entries(localLoad7).map(([k, v]) => [k, round2(v)])),
    lower_body_48h_override_alert: lowerBodyOverrideAlert
  };
}

function analyzeBodyComposition(db, startDate, endDate, prevStartDate, prevEndDate) {
  const curRows = db
    .prepare("SELECT * FROM body_measurements WHERE measure_date BETWEEN ? AND ? ORDER BY measure_date DESC, id DESC")
    .all(startDate, endDate);
  const prevRows = db
    .prepare("SELECT * FROM body_measurements WHERE measure_date BETWEEN ? AND ? ORDER BY measure_date DESC, id DESC")
    .all(prevStartDate, prevEndDate);

  const currWeights = dailyFastedWeights(curRows);
  const prevWeights = dailyFastedWeights(prevRows);
  const curWeightAvg = round2(avg(currWeights));
  const prevWeightAvg = round2(avg(prevWeights));
  const weightDeltaKg = curWeightAvg != null && prevWeightAvg != null ? round2(curWeightAvg - prevWeightAvg) : null;

  // Compare circumferences across wider 28d baseline using matching state
  const latestCirc = curRows.find((r) => r.waist_cm != null || r.arm_left_cm != null || r.arm_right_cm != null);
  let circDelta = null;
  let armSymmetryDiffCm = null;

  if (latestCirc) {
    if (latestCirc.arm_left_cm != null && latestCirc.arm_right_cm != null) {
      armSymmetryDiffCm = round2(Math.abs(latestCirc.arm_left_cm - latestCirc.arm_right_cm));
    }
    const prevCirc = db
      .prepare(
        `SELECT * FROM body_measurements
         WHERE measure_date BETWEEN ? AND ?
           AND measure_state = ? AND arm_flex_state = ?
           AND ((? IS NOT NULL AND waist_cm IS NOT NULL)
             OR (? IS NOT NULL AND arm_left_cm IS NOT NULL) OR (? IS NOT NULL AND arm_right_cm IS NOT NULL))
         ORDER BY measure_date DESC, id DESC LIMIT 1`
      )
      .get(shiftDate(latestCirc.measure_date, -28), shiftDate(latestCirc.measure_date, -14),
        latestCirc.measure_state, latestCirc.arm_flex_state, latestCirc.waist_cm, latestCirc.arm_left_cm, latestCirc.arm_right_cm);

    if (prevCirc) {
      const delta = (key) => latestCirc[key] == null || prevCirc[key] == null ? null : round2(latestCirc[key] - prevCirc[key]);
      const left = delta("arm_left_cm");
      const right = delta("arm_right_cm");
      circDelta = {
        baseline_date: prevCirc.measure_date,
        latest_date: latestCirc.measure_date,
        state_protocol: `${latestCirc.measure_state}/${latestCirc.arm_flex_state}`,
        waist_delta_cm: delta("waist_cm"),
        arm_left_delta_cm: left,
        arm_right_delta_cm: right,
        arm_avg_delta_cm: left != null && right != null ? round2((left + right) / 2) : null
      };
    }
  }

  const nutrition = db.prepare(
    `SELECT COUNT(protein_hit) AS protein_logged_days, SUM(protein_hit = 1) AS protein_hit_days,
            SUM(calorie_bias = 'surplus') AS surplus_days, SUM(calorie_bias = 'maintenance') AS maintenance_days,
            SUM(calorie_bias = 'deficit') AS deficit_days, AVG(subjective_stress) AS mean_subjective_stress
       FROM daily_readiness WHERE stat_date BETWEEN ? AND ?`
  ).get(startDate, endDate);

  return {
    current_weight_avg_kg: curWeightAvg,
    current_weight_days: currWeights.length,
    prev_weight_avg_kg: prevWeightAvg,
    previous_weight_days: prevWeights.length,
    weight_delta_kg: weightDeltaKg,
    latest_measurements: latestCirc || null,
    arm_symmetry_diff_cm: armSymmetryDiffCm,
    circumference_trend: circDelta,
    nutrition_context: nutrition,
    body_comp_quality_signal: circDelta ? "comparable_measurements" : "need_more_measurements"
  };
}

function dailyFastedWeights(rows) {
  const days = new Map();
  for (const { measure_date, measure_state, weight_kg } of rows) {
    if (measure_state === "fasted_morning" && weight_kg != null && !days.has(measure_date)) days.set(measure_date, weight_kg);
  }
  return [...days.values()];
}

/** Run the complete 6-dimension deterministic review. */
export function runSixDimensionReview(db, input = {}) {
  const days = input.days ?? 7;
  if (!Number.isInteger(days) || days < 1 || days > 90) throw new Error("Review days must be between 1 and 90");
  const endDate = validateDate(input.end_date || todayDate());
  const cutoff = input.end_date ? Date.parse(endDate + "T23:59:59.999") : Date.now();
  const startDate = shiftDate(endDate, -(days - 1));
  const prevEndDate = shiftDate(startDate, -1);
  const prevStartDate = shiftDate(prevEndDate, -(days - 1));

  const profile = db.prepare("SELECT * FROM user_profile WHERE id = 1").get();
  const trainingPhase = profile?.training_phase || "hypertrophy";
  const targetSets = safeJsonParse(profile?.weekly_target_sets_json, {});

  const mobilityLogs = db
    .prepare("SELECT * FROM mobility_logs WHERE log_date BETWEEN ? AND ? ORDER BY log_date DESC")
    .all(startDate, endDate);
  const lowerWindowStart = shiftDate(endDate, -Math.max(2, days));
  const lower = heavyLowerSessions(db, lowerWindowStart, endDate);

  const review = {
    window: { days, start_date: startDate, end_date: endDate },
    hypertrophy: analyzeHypertrophy(db, {
      startDate,
      endDate,
      prevStartDate,
      prevEndDate,
      trainingPhase,
      targetSets,
      weeklyFocus: days === 7 ? safeJsonParse(profile?.weekly_focus_json, null) : null
    }),
    kinesiology: analyzeKinesiology(db, startDate, endDate, mobilityLogs),
    pt_safety_and_mobility: analyzePtAndMobility(db, startDate, endDate, prevStartDate, prevEndDate, mobilityLogs),
    performance_and_concurrent: analyzePerformanceAndConcurrent(db, startDate, endDate, lower),
    load_and_override: analyzeLoadAndOverride(db, endDate, cutoff, lower),
    body_composition: analyzeBodyComposition(db, startDate, endDate, prevStartDate, prevEndDate)
  };
  review.next_action = nextReviewAction(review);
  return review;
}

function nextReviewAction(review) {
  const mobility = review.pt_safety_and_mobility;
  const flag = mobility.pt_red_flags.at(-1);
  if (flag) return { evidence: `${flag.log_date} 的${flag.body_part}不适记录 #${flag.pain_id}`,
    action: "下次训练前回看相关动作、当时的调整和次晨反馈。" };
  const due = mobility.due_discomfort_followups[0];
  if (due) return { evidence: `${due.log_date} 的不适记录 #${due.pain_id} 还没有次晨反馈`,
    action: "补记现在的感受，以及走路、上下楼或对应动作有没有受影响。" };
  const h = review.hypertrophy;
  const focus = h.weekly_focus;
  if (focus && focus.recorded_working_sets < focus.target_working_sets) return {
    evidence: `${focus.exercise}记录了 ${focus.recorded_working_sets}/${focus.target_working_sets} 个计划工作组`,
    action: "核对有没有漏记，再决定下周保留或调整这个目标。"
  };
  if (h.unknown_effort_sets) return { evidence: `有 ${h.unknown_effort_sets} 个工作组的强度未知`,
    action: "下次给一个重点动作的最后一组补一句「还剩几下」。" };
  const running = review.performance_and_concurrent;
  if (running.running_sessions) return { evidence: `本期记录 ${running.running_sessions} 场跑步`,
    action: "下一次选相同跑步环境或路线，留下配速、心率和主观感受，方便比较。" };
  if (h.working_sets_total) return { evidence: `本期记录 ${h.working_sets_total} 个工作组`,
    action: "开练时先查一个重点动作的上次记录，再用同一动作变式做对比。" };
  return { evidence: "本期缺少工作组或跑步记录", action: "下一次训练先记一条完整记录，再比较趋势。" };
}
