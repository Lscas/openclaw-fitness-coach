/** Garmin Fenix 7 Pro ingestion, live Connect sync (garminconnect-js), and session merging. */

import { FileTokenStore, Garmin, GarminClient } from "garminconnect-js";
import { resolveFitnessConfig } from "./config.js";
import { isoNow, safeJsonParse, todayDate, validateDate, writeTransaction } from "./db.js";
import { findTimedSession, shiftDate, upsertCardioMetrics } from "./logger.js";

function mapGarminSportType(garminTypeKey) {
  const key = String(garminTypeKey || "").toLowerCase();
  if (key.includes("strength") || key.includes("weight")) return "strength";
  if (key.includes("run") || key.includes("treadmill") || key.includes("trail")) return "running";
  if (key.includes("cycl") || key.includes("bik")) return "cycling";
  if (key.includes("swim")) return "swimming";
  if (key.includes("walk")) return "walking";
  if (key.includes("hik")) return "hiking";
  if (key.includes("hiit") || key.includes("cardio") || key.includes("jump_rope")) return "hiit";
  if (key.includes("yoga") || key.includes("stretch") || key.includes("mobility") || key.includes("breathwork")) {
    return "mobility_session";
  }
  return "other";
}

function buildHrZonesJson(act) {
  if (Array.isArray(act.hr_zones_sec) && act.hr_zones_sec.length >= 5) {
    return JSON.stringify(act.hr_zones_sec.slice(0, 5));
  }
  if (Array.isArray(act.hrZones)) {
    const zones = new Map(act.hrZones.map((zone) => [Number(zone.zoneNumber), zone.secsInZone]));
    if ([1, 2, 3, 4, 5].some((zone) => zones.has(zone))) {
      return JSON.stringify([1, 2, 3, 4, 5].map((zone) => Number(zones.get(zone) ?? 0)));
    }
  }
  const zones = [
    act.hrTimeInZone_1,
    act.hrTimeInZone_2,
    act.hrTimeInZone_3,
    act.hrTimeInZone_4,
    act.hrTimeInZone_5
  ];
  if (zones.some((z) => z != null)) {
    return JSON.stringify(zones.map((z) => Number(z || 0)));
  }
  return null;
}

function actVo2(tStatus) {
  return tStatus?.mostRecentVO2Max?.generic?.vo2MaxPreciseValue ?? tStatus?.mostRecentVO2Max?.generic?.vo2MaxValue ?? null;
}

function secToMin(sec) {
  return sec != null ? Math.round(Number(sec) / 60) : null;
}

/** Normalize raw Garmin Connect API responses for a single calendar date into our daily_readiness shape. */
export function normalizeGarminDailyBundle(statDate, bundle = {}) {
  const summary = bundle.summary || {};
  const sleep = bundle.sleep?.dailySleepDTO || {};
  const hrv = bundle.hrv?.hrvSummary || {};
  const readinessArr = Array.isArray(bundle.readiness) ? bundle.readiness : [];
  const readinessTop = readinessArr[0] || {};
  const tStatus = bundle.trainingStatus || {};
  const latestStatus = tStatus.mostRecentTrainingStatus?.latestTrainingStatusData || {};
  const firstDeviceStatus = Object.values(latestStatus)[0] || {};
  const acLoad = firstDeviceStatus.acuteTrainingLoadDTO || {};
  const loadBalance = tStatus.mostRecentTrainingLoadBalance?.metricsTrainingLoadBalanceDTOMap || {};
  const firstBalance = Object.values(loadBalance)[0] || {};
  const maxMetrics = (Array.isArray(bundle.maxMetrics) ? bundle.maxMetrics[0] : bundle.maxMetrics) || {};
  const endurance = bundle.endurance || {};
  const hill = bundle.hill || {};
  const latestThreshold = bundle.lactateThreshold?.speed_and_heart_rate;
  const lt = latestThreshold?.calendarDate === statDate ? latestThreshold : {};

  return {
    stat_date: statDate,
    resting_hr: bundle.heartRates?.restingHeartRate ?? summary.restingHeartRate ?? null,
    hrv_last_night: hrv.lastNightAvg ?? null,
    hrv_7d_avg: hrv.weeklyAvg ?? null,
    hrv_status: hrv.status ?? null,
    sleep_score: sleep.sleepScores?.overall?.value ?? null,
    sleep_total_min: secToMin(sleep.sleepTimeSeconds),
    sleep_deep_min: secToMin(sleep.deepSleepSeconds),
    sleep_rem_min: secToMin(sleep.remSleepSeconds),
    sleep_light_min: secToMin(sleep.lightSleepSeconds),
    sleep_awake_min: secToMin(sleep.awakeSleepSeconds),
    training_readiness: readinessTop.score ?? null,
    body_battery_high: summary.bodyBatteryHighestValue ?? null,
    body_battery_low: summary.bodyBatteryLowestValue ?? null,
    body_battery_charged: summary.bodyBatteryChargedValue ?? null,
    body_battery_drained: summary.bodyBatteryDrainedValue ?? null,
    stress_avg: summary.averageStressLevel ?? null,
    stress_max: summary.maxStressLevel ?? null,
    respiration_avg: summary.avgWakingRespirationValue ?? sleep.averageRespirationValue ?? bundle.sleep?.averageRespirationValue ?? null,
    spo2_avg: bundle.spo2?.averageSpO2 ?? summary.averageSpo2 ?? sleep.averageSpO2Value ?? null,
    skin_temp_delta: bundle.sleep?.avgSkinTempDeviationC ?? bundle.sleep?.skinTempData?.avgSkinTempDeviation ?? sleep.avgSkinTempDeviation ?? null,
    steps: summary.totalSteps ?? null,
    floors_climbed: summary.floorsAscended ?? null,
    intensity_mod_min: summary.moderateIntensityMinutes ?? null,
    intensity_vig_min: summary.vigorousIntensityMinutes ?? null,
    vo2_max_run: maxMetrics.generic?.vo2MaxPreciseValue ?? maxMetrics.generic?.vo2MaxValue ?? actVo2(tStatus),
    vo2_max_bike: maxMetrics.cycling?.vo2MaxPreciseValue ?? maxMetrics.cycling?.vo2MaxValue ?? null,
    training_status: firstDeviceStatus.trainingStatusFeedbackPhrase ?? null,
    acute_load: acLoad.dailyTrainingLoadAcute ?? readinessTop.acuteLoad ?? null,
    chronic_load: acLoad.dailyTrainingLoadChronic ?? null,
    load_focus_low_aerobic: firstBalance.monthlyLoadAerobicLow ?? null,
    load_focus_high_aerobic: firstBalance.monthlyLoadAerobicHigh ?? null,
    load_focus_anaerobic: firstBalance.monthlyLoadAnaerobic ?? null,
    endurance_score: endurance.overallScore ?? endurance.enduranceScore ?? null,
    hill_score: hill.overallScore ?? hill.hillScore ?? null,
    lt_hr: lt.heartRate ?? null,
    lt_pace_sec: lt.speed > 0 ? Number((1000 / Number(lt.speed)).toFixed(1)) : null,
    raw_bundle: bundle
  };
}

/** Upsert daily physiological metrics from Garmin Connect payload. */
export function ingestGarminDailyReadiness(db, payload = {}) {
  const statDate = validateDate(payload.stat_date || payload.calendarDate || todayDate());
  const now = isoNow();

  db.prepare(
    `INSERT INTO daily_readiness (
       stat_date, resting_hr, hrv_last_night, hrv_7d_avg, hrv_status,
       sleep_score, sleep_total_min, sleep_deep_min, sleep_rem_min, sleep_light_min, sleep_awake_min,
       training_readiness, body_battery_high, body_battery_low, body_battery_charged, body_battery_drained,
       stress_avg, stress_max, respiration_avg, spo2_avg, skin_temp_delta,
       steps, floors_climbed, intensity_mod_min, intensity_vig_min,
       vo2_max_run, vo2_max_bike, training_status, acute_load, chronic_load,
       load_focus_low_aerobic, load_focus_high_aerobic, load_focus_anaerobic,
       endurance_score, hill_score, lt_hr, lt_pace_sec, raw_garmin_json, updated_at
     ) VALUES (
       ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
     )
     ON CONFLICT(stat_date) DO UPDATE SET
       resting_hr = COALESCE(excluded.resting_hr, daily_readiness.resting_hr),
       hrv_last_night = COALESCE(excluded.hrv_last_night, daily_readiness.hrv_last_night),
       hrv_7d_avg = COALESCE(excluded.hrv_7d_avg, daily_readiness.hrv_7d_avg),
       hrv_status = COALESCE(excluded.hrv_status, daily_readiness.hrv_status),
       sleep_score = COALESCE(excluded.sleep_score, daily_readiness.sleep_score),
       sleep_total_min = COALESCE(excluded.sleep_total_min, daily_readiness.sleep_total_min),
       sleep_deep_min = COALESCE(excluded.sleep_deep_min, daily_readiness.sleep_deep_min),
       sleep_rem_min = COALESCE(excluded.sleep_rem_min, daily_readiness.sleep_rem_min),
       sleep_light_min = COALESCE(excluded.sleep_light_min, daily_readiness.sleep_light_min),
       sleep_awake_min = COALESCE(excluded.sleep_awake_min, daily_readiness.sleep_awake_min),
       training_readiness = COALESCE(excluded.training_readiness, daily_readiness.training_readiness),
       body_battery_high = COALESCE(excluded.body_battery_high, daily_readiness.body_battery_high),
       body_battery_low = COALESCE(excluded.body_battery_low, daily_readiness.body_battery_low),
       body_battery_charged = COALESCE(excluded.body_battery_charged, daily_readiness.body_battery_charged),
       body_battery_drained = COALESCE(excluded.body_battery_drained, daily_readiness.body_battery_drained),
       stress_avg = COALESCE(excluded.stress_avg, daily_readiness.stress_avg),
       stress_max = COALESCE(excluded.stress_max, daily_readiness.stress_max),
       respiration_avg = COALESCE(excluded.respiration_avg, daily_readiness.respiration_avg),
       spo2_avg = COALESCE(excluded.spo2_avg, daily_readiness.spo2_avg),
       skin_temp_delta = COALESCE(excluded.skin_temp_delta, daily_readiness.skin_temp_delta),
       steps = COALESCE(excluded.steps, daily_readiness.steps),
       floors_climbed = COALESCE(excluded.floors_climbed, daily_readiness.floors_climbed),
       intensity_mod_min = COALESCE(excluded.intensity_mod_min, daily_readiness.intensity_mod_min),
       intensity_vig_min = COALESCE(excluded.intensity_vig_min, daily_readiness.intensity_vig_min),
       vo2_max_run = COALESCE(excluded.vo2_max_run, daily_readiness.vo2_max_run),
       vo2_max_bike = COALESCE(excluded.vo2_max_bike, daily_readiness.vo2_max_bike),
       training_status = COALESCE(excluded.training_status, daily_readiness.training_status),
       acute_load = COALESCE(excluded.acute_load, daily_readiness.acute_load),
       chronic_load = COALESCE(excluded.chronic_load, daily_readiness.chronic_load),
       load_focus_low_aerobic = COALESCE(excluded.load_focus_low_aerobic, daily_readiness.load_focus_low_aerobic),
       load_focus_high_aerobic = COALESCE(excluded.load_focus_high_aerobic, daily_readiness.load_focus_high_aerobic),
       load_focus_anaerobic = COALESCE(excluded.load_focus_anaerobic, daily_readiness.load_focus_anaerobic),
       endurance_score = COALESCE(excluded.endurance_score, daily_readiness.endurance_score),
       hill_score = COALESCE(excluded.hill_score, daily_readiness.hill_score),
       lt_hr = COALESCE(excluded.lt_hr, daily_readiness.lt_hr),
       lt_pace_sec = COALESCE(excluded.lt_pace_sec, daily_readiness.lt_pace_sec),
       raw_garmin_json = json_patch(COALESCE(daily_readiness.raw_garmin_json, '{}'), excluded.raw_garmin_json),
       updated_at = excluded.updated_at`
  ).run(
    statDate,
    payload.resting_hr ?? payload.restingHeartRate ?? null,
    payload.hrv_last_night ?? payload.lastNightAvg ?? null,
    payload.hrv_7d_avg ?? payload.weeklyAvg ?? null,
    payload.hrv_status ?? payload.status ?? null,
    payload.sleep_score ?? null,
    payload.sleep_total_min ?? null,
    payload.sleep_deep_min ?? null,
    payload.sleep_rem_min ?? null,
    payload.sleep_light_min ?? null,
    payload.sleep_awake_min ?? null,
    payload.training_readiness ?? payload.score ?? null,
    payload.body_battery_high ?? payload.bodyBatteryHighestValue ?? null,
    payload.body_battery_low ?? payload.bodyBatteryLowestValue ?? null,
    payload.body_battery_charged ?? payload.bodyBatteryChargedValue ?? null,
    payload.body_battery_drained ?? payload.bodyBatteryDrainedValue ?? null,
    payload.stress_avg ?? payload.averageStressLevel ?? null,
    payload.stress_max ?? payload.maxStressLevel ?? null,
    payload.respiration_avg ?? payload.avgWakingRespirationValue ?? null,
    payload.spo2_avg ?? payload.averageSpo2 ?? null,
    payload.skin_temp_delta ?? null,
    payload.steps ?? payload.totalSteps ?? null,
    payload.floors_climbed ?? payload.floorsAscended ?? null,
    payload.intensity_mod_min ?? payload.moderateIntensityMinutes ?? null,
    payload.intensity_vig_min ?? payload.vigorousIntensityMinutes ?? null,
    payload.vo2_max_run ?? null,
    payload.vo2_max_bike ?? null,
    payload.training_status ?? null,
    payload.acute_load ?? null,
    payload.chronic_load ?? null,
    payload.load_focus_low_aerobic ?? null,
    payload.load_focus_high_aerobic ?? null,
    payload.load_focus_anaerobic ?? null,
    payload.endurance_score ?? null,
    payload.hill_score ?? null,
    payload.lt_hr ?? null,
    payload.lt_pace_sec ?? null,
    JSON.stringify(Object.fromEntries(Object.entries(payload).filter(([, value]) => value != null))),
    now
  );

  return statDate;
}

function utcMillis(value) {
  if (typeof value === "number") return value;
  if (typeof value !== "string" || !value) return NaN;
  const stamp = value.replace(" ", "T");
  return Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(stamp) ? stamp : stamp + "Z");
}

function timedSamples(values) {
  return Array.from(new Map((values || []).map(([time, value]) => [utcMillis(time), value])
    .filter(([time, value]) => Number.isFinite(time) && Number.isFinite(value) && value > 0)))
    .sort((a, b) => a[0] - b[0]);
}

function recordDailyHealth(db, date, bundle, pending) {
  const heartRates = timedSamples(bundle.heartRates?.heartRateValues);
  const hrv = timedSamples(bundle.hrv?.hrvReadings?.map((row) => [row.readingTimeGMT, row.hrvValue]));
  const spo2 = timedSamples(bundle.spo2?.spO2HourlyAverages);
  const counts = heartRates.map((row) => row[1]);
  const mean = counts.length ? counts.reduce((sum, value) => sum + value, 0) / counts.length : null;
  const sampleJson = (series) => series.length ? JSON.stringify(series) : null;

  db.prepare(
    `INSERT INTO daily_health (stat_date, heart_rate_json, hrv_json, spo2_json,
                               mean_heart_rate, min_heart_rate, max_heart_rate, pending_sources, synced_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(stat_date) DO UPDATE SET
        heart_rate_json = COALESCE(excluded.heart_rate_json, daily_health.heart_rate_json),
        hrv_json = COALESCE(excluded.hrv_json, daily_health.hrv_json),
        spo2_json = COALESCE(excluded.spo2_json, daily_health.spo2_json),
        mean_heart_rate = COALESCE(excluded.mean_heart_rate, daily_health.mean_heart_rate),
        min_heart_rate = COALESCE(excluded.min_heart_rate, daily_health.min_heart_rate),
        max_heart_rate = COALESCE(excluded.max_heart_rate, daily_health.max_heart_rate),
        pending_sources = excluded.pending_sources,
        synced_at = excluded.synced_at`
  ).run(date, sampleJson(heartRates), sampleJson(hrv), sampleJson(spo2),
    mean == null ? null : Math.round(mean * 10) / 10,
    bundle.heartRates?.minHeartRate ?? (counts.length ? Math.min(...counts) : null),
    bundle.heartRates?.maxHeartRate ?? (counts.length ? Math.max(...counts) : null),
    JSON.stringify(pending), isoNow());
}

function activityHeartSamples(detail) {
  const descriptors = detail?.metricDescriptors || [];
  const time = descriptors.find((field) => field.key === "directTimestamp")?.metricsIndex;
  const heart = descriptors.find((field) => field.key === "directHeartRate")?.metricsIndex;
  if (time == null || heart == null) return [];
  return timedSamples(detail.activityDetailMetrics?.map((row) => [row.metrics[time], row.metrics[heart]]));
}

/** Associate overlapping activity times; preserve ambiguous sessions independently. */
export function ingestGarminActivity(db, act = {}) {
  return writeTransaction(db, () => recordGarminActivity(db, act));
}

function recordGarminActivity(db, act) {
  const garminId = String(act.garmin_activity_id || act.activityId || "");
  if (!garminId) {
    throw new Error("Garmin activity missing garmin_activity_id / activityId");
  }
  const summary = act.summaryDTO || {};
  const localStart = act.startTimeLocal || summary.startTimeLocal;
  const gmt = utcMillis(act.startTimeGMT || summary.startTimeGMT);
  const suppliedStart = act.start_time || (Number.isFinite(gmt) ? new Date(gmt).toISOString() : localStart?.replace(" ", "T"));
  const startMillis = Date.parse(suppliedStart);
  const rawStart = Number.isFinite(startMillis) ? new Date(startMillis).toISOString() : null;
  const activityDate = validateDate(act.activity_date || localStart?.slice(0, 10) ||
    (rawStart && todayDate(new Date(rawStart))));
  const typeKey = act.sport_type || act.activityType?.typeKey || act.activityTypeDTO?.typeKey || "other";
  const sportType = ["strength", "running", "cycling", "swimming", "walking", "hiit", "hiking", "ball_sport", "mobility_session"].includes(typeKey)
    ? typeKey
    : mapGarminSportType(typeKey);

  const durationSec =
    act.duration_sec ??
    (act.duration != null ? Math.round(Number(act.duration)) : summary.duration != null ? Math.round(Number(summary.duration)) : null);
  const movingSec =
    act.moving_sec ??
    (act.movingDuration != null
      ? Math.round(Number(act.movingDuration))
      : summary.movingDuration != null
        ? Math.round(Number(summary.movingDuration))
        : null);
  const avgHr = act.avg_hr ?? act.averageHR ?? summary.averageHR ?? null;
  const maxHr = act.max_hr ?? act.maxHR ?? summary.maxHR ?? null;
  const trainingLoad = act.training_load ?? act.activityTrainingLoad ?? summary.activityTrainingLoad ?? null;
  const hrZonesJson = buildHrZonesJson(act);
  const now = isoNow();

  const byGarmin = db.prepare("SELECT * FROM activities WHERE garmin_activity_id = ?").get(garminId);
  const manualMatch = byGarmin ? null : findTimedSession(db, {
    activityDate, sportType, startTime: rawStart, durationSec, source: "manual"
  });
  let targetId = byGarmin?.id ?? manualMatch?.id ?? null;
  const { heart_rate_samples, ...rawFields } = act;
  const rawJson = JSON.stringify({
    ...safeJsonParse(byGarmin?.raw_garmin_json, {}),
    ...Object.fromEntries(Object.entries(rawFields).filter(([, value]) => value != null))
  });

  if (targetId) {
    const existing = db.prepare("SELECT * FROM activities WHERE id = ?").get(targetId);
    const nextSource = existing.source === "manual" || existing.source === "merged" ? "merged" : "garmin";
    const tags = new Set(safeJsonParse(existing.tissue_impact_tags, []));
    if (sportType === "running" || sportType === "hiit") tags.add("lower_impact");

    db.prepare(
      `UPDATE activities SET
         garmin_activity_id = ?,
         activity_date = CASE WHEN source = 'garmin' THEN ? ELSE activity_date END,
         sport_type = CASE WHEN source = 'garmin' THEN ? ELSE sport_type END,
         start_time = COALESCE(?, start_time),
         sub_sport = COALESCE(?, sub_sport),
         source = ?,
         title = COALESCE(title, ?),
         duration_sec = COALESCE(?, duration_sec),
         moving_sec = COALESCE(?, moving_sec),
         calories = COALESCE(?, calories),
         avg_hr = COALESCE(?, avg_hr),
         max_hr = COALESCE(?, max_hr),
         hr_zones_sec_json = COALESCE(?, hr_zones_sec_json),
         training_load = COALESCE(?, training_load),
         aerobic_te = COALESCE(?, aerobic_te),
         anaerobic_te = COALESCE(?, anaerobic_te),
         recovery_time_hours = COALESCE(?, recovery_time_hours),
         tissue_impact_tags = ?,
         raw_garmin_json = ?,
         updated_at = ?
       WHERE id = ?`
    ).run(
      garminId,
       activityDate,
       sportType,
      rawStart,
      act.sub_sport ?? act.activityType?.typeKey ?? act.activityTypeDTO?.typeKey ?? null,
      nextSource,
      act.title ?? act.activityName ?? `${sportType} (Garmin)`,
      durationSec,
      movingSec,
      act.calories ?? summary.calories ?? null,
      avgHr,
      maxHr,
      hrZonesJson,
      trainingLoad,
      act.aerobic_te ?? act.aerobicTrainingEffect ?? summary.trainingEffect ?? null,
      act.anaerobic_te ?? act.anaerobicTrainingEffect ?? summary.anaerobicTrainingEffect ?? null,
      act.recovery_time_hours ?? null,
      JSON.stringify(Array.from(tags)),
       rawJson,
      now,
      targetId
    );
  } else {
    const tags = sportType === "running" || sportType === "hiit" ? ["lower_impact"] : [];
    const info = db
      .prepare(
        `INSERT INTO activities (
           garmin_activity_id, activity_date, start_time, sport_type, sub_sport, source, title,
           duration_sec, moving_sec, calories, avg_hr, max_hr, hr_zones_sec_json,
           training_load, aerobic_te, anaerobic_te, recovery_time_hours, tissue_impact_tags,
           raw_garmin_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'garmin', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        garminId,
        activityDate,
        rawStart,
        sportType,
        act.sub_sport ?? act.activityType?.typeKey ?? act.activityTypeDTO?.typeKey ?? null,
        act.title ?? act.activityName ?? `${sportType} (Garmin)`,
        durationSec,
        movingSec,
        act.calories ?? summary.calories ?? null,
        avgHr,
        maxHr,
        hrZonesJson,
        trainingLoad,
        act.aerobic_te ?? act.aerobicTrainingEffect ?? summary.trainingEffect ?? null,
        act.anaerobic_te ?? act.anaerobicTrainingEffect ?? summary.anaerobicTrainingEffect ?? null,
        act.recovery_time_hours ?? null,
        JSON.stringify(tags),
       rawJson,
        now,
        now
      );
    targetId = info.lastInsertRowid;
  }

  const dist = act.distance_m ?? act.distance ?? summary.distance ?? null;
  let pace = act.avg_pace_sec_km ?? null;
  if (pace == null && dist && dist > 0 && durationSec && durationSec > 0 && sportType === "running") {
    pace = Number((durationSec / (dist / 1000)).toFixed(1));
  }

  const avgPower = act.avg_power_w ?? act.avgPower ?? summary.averagePower ?? null;
  const gctBal = act.gct_balance_left_pct ?? act.groundContactBalanceLeft ?? act.avgGroundContactBalance ?? summary.groundContactBalanceLeft ?? null;
  const rawVoCm = act.verticalOscillation ?? act.avgVerticalOscillation ?? summary.verticalOscillation;
  const verticalOscMm = act.vertical_oscillation_mm ?? (rawVoCm != null ? Math.round(Number(rawVoCm) * 100) / 10 : null);
  const gapSpeed = act.avgGradeAdjustedSpeed ?? summary.avgGradeAdjustedSpeed;

  if (dist != null || avgPower != null || gctBal != null) {
    upsertCardioMetrics(db, targetId, {
      distance_m: dist,
      avg_pace_sec_km: pace,
      gap_pace_sec_km: act.gap_pace_sec_km ?? (gapSpeed > 0 ? Math.round(10000 / gapSpeed) / 10 : null),
      elevation_gain_m: act.elevation_gain_m ?? act.elevationGain ?? summary.elevationGain ?? null,
      elevation_loss_m: act.elevation_loss_m ?? act.elevationLoss ?? summary.elevationLoss ?? null,
      avg_power_w: avgPower,
      max_power_w: act.max_power_w ?? act.maxPower ?? summary.maxPower ?? null,
      avg_cadence: act.avg_cadence ?? act.averageRunningCadenceInStepsPerMinute ?? summary.averageRunCadence ?? null,
      avg_stride_cm: act.avg_stride_cm ?? act.strideLength ?? act.avgStrideLength ?? summary.strideLength ?? null,
      vertical_oscillation_mm: verticalOscMm,
      vertical_ratio_pct: act.vertical_ratio_pct ?? act.verticalRatio ?? act.avgVerticalRatio ?? summary.verticalRatio ?? null,
      ground_contact_time_ms: act.ground_contact_time_ms ?? act.groundContactTime ?? act.avgGroundContactTime ?? summary.groundContactTime ?? null,
      gct_balance_left_pct: gctBal,
      stamina_start_pct: act.stamina_start_pct ?? summary.beginPotentialStamina ?? null,
      stamina_end_pct: act.stamina_end_pct ?? summary.endPotentialStamina ?? null,
      weather_temp_c: act.weather_temp_c ?? act.weather?.temp ?? summary.averageTemperature ?? null,
      humidity_pct: act.humidity_pct ?? act.weather?.relativeHumidity ?? null,
      avg_hr: avgHr
    });
  }

  if (Array.isArray(heart_rate_samples)) {
    db.prepare(
      `INSERT INTO activity_heart_rate VALUES (?, ?)
       ON CONFLICT(activity_id) DO UPDATE SET samples_json = excluded.samples_json
       WHERE json_array_length(excluded.samples_json) > 0`
    ).run(targetId, JSON.stringify(timedSamples(heart_rate_samples)));
  }
  return { activity_id: targetId, garmin_activity_id: garminId, sport_type: sportType, merged_with_manual: Boolean(manualMatch) };
}

async function fetchSources(sources) {
  const requests = Object.entries(sources);
  const outcomes = await Promise.allSettled(requests.map(([, fetch]) => Promise.resolve().then(fetch)));
  const data = {};
  const errors = {};
  for (const [index, outcome] of outcomes.entries()) {
    const name = requests[index][0];
    if (outcome.status === "fulfilled") data[name] = outcome.value;
    else errors[name] = outcome.reason?.name || "Error";
  }
  return { data, errors };
}

export async function syncGarminDay(db, garmin, date, latestThreshold) {
  const { data, errors } = await fetchSources({
    summary: () => garmin.getUserSummary(date),
    heartRates: () => garmin.getHeartRates(date),
    sleep: () => garmin.getSleepData(date),
    hrv: () => garmin.getHrvData(date),
    spo2: () => garmin.getSpo2Data(date),
    readiness: () => garmin.getTrainingReadiness(date),
    trainingStatus: () => garmin.getTrainingStatus(date),
    maxMetrics: () => garmin.getMaxMetrics(date),
    endurance: () => garmin.getEnduranceScore(date),
    hill: () => garmin.getHillScore(date)
  });
  if (latestThreshold?.speed_and_heart_rate?.calendarDate === date) data.lactateThreshold = latestThreshold;
  const bundle = Object.fromEntries(Object.entries(data).filter(([, value]) => value != null));
  const row = normalizeGarminDailyBundle(date, bundle);
  const hasMetrics = Object.entries(row).some(([key, value]) => key !== "stat_date" && key !== "raw_bundle" && value != null);
  const hasSamples = bundle.heartRates?.heartRateValues?.some((sample) => sample[1] > 0) ||
    bundle.hrv?.hrvReadings?.length || bundle.spo2?.spO2HourlyAverages?.length;
  const pending = Object.keys(errors);
  if (!hasMetrics && !hasSamples) return { date, saved: false, errors };

  writeTransaction(db, () => {
    db.prepare(
      `UPDATE daily_readiness SET lt_hr = NULL, lt_pace_sec = NULL
        WHERE stat_date = ? AND json_extract(raw_garmin_json, '$.raw_bundle.lactateThreshold.speed_and_heart_rate.calendarDate') <> stat_date`
    ).run(date);
    ingestGarminDailyReadiness(db, row);
    recordDailyHealth(db, date, bundle, pending);
  });
  return { date, saved: true, errors };
}

export async function syncGarminActivity(db, garmin, act, { reuseExisting = false } = {}) {
  const id = String(act.activityId);
  const existing = db.prepare(
    `SELECT a.raw_garmin_json AS raw, json_array_length(h.samples_json) > 0 AS has_heart_rate
       FROM activities a LEFT JOIN activity_heart_rate h ON h.activity_id = a.id WHERE a.garmin_activity_id = ?`
  ).get(id);
  const prior = safeJsonParse(existing?.raw, {});
  const cached = reuseExisting && existing;
  const fetches = {};
  if (!cached || !prior.summaryDTO) fetches.detail = () => garmin.getActivity(id);
  if (!cached || !Array.isArray(prior.hrZones)) fetches.hrZones = () => garmin.getActivityHrInTimezones(id);
  if (!cached && !prior.weather) fetches.weather = () => garmin.getActivityWeather(id);
  if (!existing?.has_heart_rate) fetches.heartRate = () => garmin.getActivityDetails(id, 2000, 0);
  const { data, errors } = await fetchSources(fetches);
  const mergedRaw = {
    ...prior,
    ...act,
    summaryDTO: data.detail?.summaryDTO || prior.summaryDTO,
    activityTypeDTO: data.detail?.activityTypeDTO || prior.activityTypeDTO,
    hrZones: Array.isArray(data.hrZones) ? data.hrZones : prior.hrZones,
    weather: data.weather || prior.weather,
    heart_rate_samples: "heartRate" in data ? activityHeartSamples(data.heartRate) : undefined
  };
  return { ...ingestGarminActivity(db, mergedRaw), errors };
}

export async function connectGarmin(tokenDir, isCn) {
  const client = new GarminClient({ tokenStore: new FileTokenStore(tokenDir), isCn, timeoutMs: 15000 });
  return await client.loadTokens() ? new Garmin(client) : null;
}

/** Pull daily readiness and recent activities directly from Garmin Connect using saved OAuth tokens. */
export async function pullFromGarminConnect(db, { days = 2, endDate = todayDate(), tokenDir, isCn = false }) {
  validateDate(endDate);
  if (!Number.isInteger(days) || days < 1 || days > 30) throw new Error("Sync days must be between 1 and 30");
  const garmin = await connectGarmin(tokenDir, isCn);
  if (!garmin) {
    return {
      mode: "auth_required",
      status: "failed",
      message: "未找到 Garmin OAuth Token。请先运行一次 garmin_login.mjs 完成国际服登录授权（支持 MFA），之后即可全自动每日同步。"
    };
  }

  const syncedDays = [];
  const noDataDays = [];
  const startDate = shiftDate(endDate, -(days - 1));
  const { data, errors } = await fetchSources({
    lactateThreshold: () => garmin.getLactateThreshold(true),
    activities: () => garmin.getActivitiesByDate(startDate, endDate)
  });
  const problems = Object.entries(errors).map(([source, error]) => ({ source, error }));
  for (let i = 0; i < days; i += 1) {
    const result = await syncGarminDay(db, garmin, shiftDate(endDate, -i), data.lactateThreshold);
    if (result.saved) syncedDays.push(result.date);
    if (Object.keys(result.errors).length) problems.push({ date: result.date, sources: result.errors });
    else if (!result.saved) noDataDays.push(result.date);
  }

  const syncedActivities = [];
  for (const act of data.activities || []) {
    const { errors: activityErrors, ...result } = await syncGarminActivity(db, garmin, act);
    if (Object.keys(activityErrors).length) problems.push({ activity_id: result.activity_id, sources: activityErrors });
    syncedActivities.push(result);
  }

  return {
    mode: "live_garmin_sync",
    status: problems.length ? (syncedActivities.length || syncedDays.length ? "partial" : "failed") : "ok",
    region: isCn ? "cn" : "global",
    start_date: startDate,
    end_date: endDate,
    synced_days: syncedDays,
    synced_activities: syncedActivities,
    no_data_days: noDataDays,
    problems
  };
}

/** Sync Garmin data either from supplied payload or live Garmin Connect tokens. */
export async function syncGarminData(db, input = {}, config = {}) {
  if (input.payload && typeof input.payload === "object") {
    const syncedDays = [];
    const syncedActivities = [];

    const dailies = Array.isArray(input.payload.daily_readiness)
      ? input.payload.daily_readiness
      : input.payload.daily_readiness
        ? [input.payload.daily_readiness]
        : [];
    for (const d of dailies) {
      syncedDays.push(ingestGarminDailyReadiness(db, d));
    }

    for (const act of input.payload.activities || []) {
      syncedActivities.push(ingestGarminActivity(db, act));
    }

    return {
      mode: "payload_ingest",
      synced_days: syncedDays,
      synced_activities: syncedActivities
    };
  }

  const { garminTokenDir, garminRegion } = resolveFitnessConfig(config);

  return await pullFromGarminConnect(db, {
    days: input.days ?? 2,
    endDate: input.end_date || todayDate(),
    tokenDir: garminTokenDir,
    isCn: garminRegion === "cn"
  });
}
