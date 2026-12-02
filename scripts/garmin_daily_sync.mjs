/** Standalone daily Garmin Fenix 7 Pro sync runner for NAS cron / CLI. */

import { seedExercises } from "../src/catalog.js";
import { resolveFitnessConfig } from "../src/config.js";
import { openFitnessDb } from "../src/db.js";
import { syncGarminData } from "../src/garmin_sync.js";

const config = resolveFitnessConfig();
const days = Number(process.env.GARMIN_SYNC_DAYS || 2);

const db = openFitnessDb(config.dbPath, seedExercises);
try {
  const result = await syncGarminData(db, { days }, config);
  console.log(JSON.stringify({
    status: result.status,
    start_date: result.start_date,
    end_date: result.end_date,
    days: result.synced_days?.length ?? 0,
    activities: result.synced_activities?.length ?? 0,
    no_data_days: result.no_data_days,
    problems: result.problems,
    message: result.message
  }));
  process.exitCode = result.status === "ok" ? 0 : result.status === "partial" ? 2 : 1;
} finally {
  db.close();
}
