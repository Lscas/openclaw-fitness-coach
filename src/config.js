import { homedir } from "node:os";
import { dirname, join } from "node:path";

export function resolveFitnessConfig(config = {}, env = process.env) {
  const stateDir = env.OPENCLAW_STATE_DIR || join(homedir(), ".openclaw");
  const dataDir = join(stateDir, "data", "fitness");
  return {
    dbPath: config.dbPath?.trim() || env.FITNESS_DB_PATH || join(dataDir, "fitness.db"),
    garminTokenDir: config.garminTokenDir?.trim() ||
      (config.garminTokenPath?.trim() ? dirname(config.garminTokenPath) : null) ||
      env.GARMIN_TOKEN_DIR || join(dataDir, "garmin_tokens"),
    garminRegion: config.garminRegion || env.GARMIN_REGION || "global",
    openclawConfigPath: env.OPENCLAW_CONFIG_PATH || join(stateDir, "openclaw.json")
  };
}
