/** Resume Garmin activity and daily health history into the same SQLite database as the plugin. */

import { setTimeout as delay } from "node:timers/promises";
import { seedExercises } from "../src/catalog.js";
import { resolveFitnessConfig } from "../src/config.js";
import { openFitnessDb, todayDate, validateDate } from "../src/db.js";
import { connectGarmin, syncGarminActivity, syncGarminDay } from "../src/garmin_sync.js";
import { shiftDate } from "../src/logger.js";

const config = resolveFitnessConfig();
const args = process.argv.slice(2);
const option = (name) => args.find((arg) => arg.startsWith(name + "="))?.slice(name.length + 1);
const force = args.includes("--force");
const endDate = validateDate(option("--end") || todayDate());
const requestedDays = option("--days");
const days = requestedDays == null ? null : Number(requestedDays);
if (days != null && (!Number.isInteger(days) || days < 1 || days > 3660)) throw new Error("--days must be 1–3660");

const db = openFitnessDb(config.dbPath, seedExercises);
try {
  const garmin = await connectGarmin(config.garminTokenDir, config.garminRegion === "cn");
  if (!garmin) throw new Error("Garmin authorization is unavailable");
  const counts = { account_activities: null, scanned_activities: 0, synced_activities: 0, skipped_activities: 0,
    synced_days: 0, skipped_days: 0, no_data_days: 0, failed_activities: 0, failed_days: 0 };

  if (!args.includes("--health-only")) {
    counts.account_activities = await garmin.countActivities();
    const complete = new Set(db.prepare(
      `SELECT a.garmin_activity_id FROM activities a JOIN activity_heart_rate h ON h.activity_id = a.id
        WHERE a.raw_garmin_json IS NOT NULL AND json_array_length(h.samples_json) > 0`
    ).all().map((row) => row.garmin_activity_id));
    for (let offset = 0; offset < counts.account_activities; offset += 50) {
      const batch = await garmin.getActivities(offset, 50);
      if (!batch?.length) break;
      for (const act of batch) {
        counts.scanned_activities += 1;
        if (!force && complete.has(String(act.activityId))) {
          counts.skipped_activities += 1;
          continue;
        }
        const result = await syncGarminActivity(db, garmin, act, { reuseExisting: !force });
        counts.synced_activities += 1;
        if (Object.keys(result.errors).length) counts.failed_activities += 1;
        if (counts.synced_activities % 25 === 0) console.log("Garmin activities processed:", counts.synced_activities);
        await delay(100);
      }
    }
  }

  const oldest = db.prepare(
    `SELECT MIN(date) AS date FROM (
      SELECT MIN(activity_date) AS date FROM activities WHERE garmin_activity_id IS NOT NULL
      UNION ALL SELECT MIN(stat_date) FROM daily_readiness WHERE raw_garmin_json IS NOT NULL
    )`
  ).get().date;
  const first = validateDate(option("--from") || (days == null ? oldest || shiftDate(endDate, -89) : shiftDate(endDate, 1 - days)));
  if (first > endDate) throw new Error("--from is later than --end");
  console.log("Garmin health history:", first, "to", endDate);

  const completeDays = new Set(db.prepare("SELECT stat_date FROM daily_health WHERE pending_sources = '[]'").all().map((row) => row.stat_date));
  let threshold;
  try {
    threshold = await garmin.getLactateThreshold(true);
  } catch (error) {
    console.warn("Garmin lactate-threshold snapshot unavailable:", error.name);
  }
  for (let date = endDate; date >= first; date = shiftDate(date, -1)) {
    if (!force && date < shiftDate(endDate, -1) && completeDays.has(date)) {
      counts.skipped_days += 1;
      continue;
    }
    const result = await syncGarminDay(db, garmin, date, threshold);
    if (result.saved) counts.synced_days += 1;
    if (Object.keys(result.errors).length) {
      counts.failed_days += 1;
      if (counts.failed_days <= 5 || counts.failed_days % 20 === 0) console.warn("Garmin day partially unavailable:", date, result.errors);
    } else if (!result.saved) {
      counts.no_data_days += 1;
    }
    if (counts.synced_days && counts.synced_days % 15 === 0 && result.saved) console.log("Garmin health dates saved:", counts.synced_days);
    await delay(125);
  }

  const partial = counts.failed_days || counts.failed_activities ||
    (counts.account_activities != null && counts.scanned_activities !== counts.account_activities);
  console.log(JSON.stringify({ status: partial ? "partial" : "ok", first, end_date: endDate, ...counts }));
  process.exitCode = partial ? 2 : 0;
} finally {
  db.close();
}
