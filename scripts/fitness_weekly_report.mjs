import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { runSixDimensionReview } from "../src/analytics.js";
import { resolveFitnessConfig } from "../src/config.js";

const settings = resolveFitnessConfig();
const db = new DatabaseSync(settings.dbPath, { readOnly: true });
try {
  const r = runSixDimensionReview(db);
  const h = r.hypertrophy;
  const p = r.performance_and_concurrent;
  const mobility = r.pt_safety_and_mobility;
  const health = mobility.readiness_summary;
  const body = r.body_composition;
  const lines = [
    `${process.env.FITNESS_REPORT_TEST === "1" ? "测试周报（合成数据）" : "训练周报"} ${r.window.start_date} 至 ${r.window.end_date}`,
    "",
    "本周完成",
    h.working_sets_total || h.warmup_sets_total
      ? `力量：${h.working_sets_total} 个工作组，其中已确认有效 ${h.effective_sets_total} 组、强度未知 ${h.unknown_effort_sets} 组。热身 ${h.warmup_sets_total} 组。`
      : "本周没有手填组数。Garmin 力量活动仍保留在历史中。",
    `跑步：${p.running_sessions} 次，共 ${p.running_distance_km} km。` +
      (p.zone_1_2_share_pct == null ? "" : ` 有心率区间的 ${p.running_sessions_with_zones} 次跑步中，Z1–Z2 占 ${p.zone_1_2_share_pct}%。`)
  ];
  const focus = h.weekly_focus;
  if (focus) lines.push(`本周重点：${focus.exercise} ${focus.recorded_working_sets}/${focus.target_working_sets} 个工作组。`);
  if (body.current_weight_days) lines.push(`晨起体重均值 ${body.current_weight_avg_kg} kg（${body.current_weight_days} 天）。`);
  lines.push("", "值得留意", r.next_action.evidence + "。");
  const hrv = health.trend.overnight_hrv_ms;
  if (hrv.days) lines.push(`夜间 HRV 均值 ${hrv.mean} ms（${hrv.days}/7 天）` +
    (hrv.delta != null ? `，较上一周期 ${hrv.delta > 0 ? "+" : ""}${hrv.delta} ms（前期 ${hrv.previous_days} 天）。` : "。"));
  lines.push(`样本覆盖：全天心率 ${health.heart_rate_days}/7 天、夜间 HRV ${health.hrv_series_days}/7 天、血氧 ${health.spo2_series_days}/7 天。`);
  lines.push("", "下周验证一件事", r.next_action.action);
  const message = lines.join("\n");
  if (process.argv.includes("--send")) sendPrivateReport(message);
  else console.log(message);
} finally {
  db.close();
}

function sendPrivateReport(message) {
  const target = process.env.FITNESS_TELEGRAM_TO;
  const config = JSON.parse(readFileSync(settings.openclawConfigPath, "utf8"));
  if (!/^[1-9]\d*$/.test(target || "") || !config.channels?.telegram?.allowFrom?.map(String).includes(target)) {
    throw new Error("The configured Telegram private destination is no longer allowlisted");
  }
  try {
    const json = execFileSync(process.env.OPENCLAW_BIN || "openclaw",
      ["message", "send", "--channel", "telegram", "--target", target, "--message", message, "--json"],
      { encoding: "utf8", timeout: 45000, stdio: ["ignore", "pipe", "pipe"] });
    const outcome = JSON.parse(json);
    if (outcome.dryRun || outcome.result?.dryRun || outcome.payload?.dryRun ||
        outcome.ok === false || outcome.payload?.ok === false || outcome.result?.ok === false) {
      throw new Error("Telegram did not confirm the message");
    }
    console.log("Fitness weekly report submitted to the configured private Telegram chat");
  } catch {
    throw new Error("OpenClaw could not deliver the fitness weekly report");
  }
}
