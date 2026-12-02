/** OpenClaw plugin entry for fitness-coach. */

import { runSixDimensionReview } from "./src/analytics.js";
import { seedExercises } from "./src/catalog.js";
import { resolveFitnessConfig } from "./src/config.js";
import { openFitnessDb } from "./src/db.js";
import { syncGarminData } from "./src/garmin_sync.js";
import { correctWorkout, logBodyMeasurement, logPainMobility, logWorkout, manageProfile, queryHistory } from "./src/logger.js";

const painFields = {
  body_part: { type: "string", description: "The reported body part, absent only when following up on a pain ID." },
  side: { type: "string", enum: ["left", "right", "center"] },
  pain_type: { type: "string", enum: ["unspecified", "doms", "tendon_ache", "sharp_joint", "nerve_radiating"] },
  pain_score: { type: "integer", minimum: 0, maximum: 10 },
  timing: { type: "string", enum: ["warmup_improves", "during", "worsens_during", "next_morning_24h"] },
  notes: { type: "string" },
  trigger_exercise: { type: "string", description: "Activity or movement the user actually reported." },
  adjustment: { type: "string", description: "What the user changed or stopped, if reported." },
  function_impact: { type: "string", description: "Reported effect on walking, stairs or the corresponding movement, including none." }
};

function toResult(payload) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    details: payload
  };
}

export default {
  id: "fitness-coach",
  name: "Fitness Coach",
  description:
    "Local-first training log, Garmin Connect sync, discomfort follow-ups and performance reviews.",
  register(api) {
    const cfg = resolveFitnessConfig(api.pluginConfig && typeof api.pluginConfig === "object" ? api.pluginConfig : {});
    let dbInstance = null;

    function getDb() {
      if (!dbInstance) {
        dbInstance = openFitnessDb(cfg.dbPath, seedExercises);
      }
      return dbInstance;
    }

    if (api.lifecycle?.registerRuntimeLifecycle) {
      api.lifecycle.registerRuntimeLifecycle({
        id: "fitness-coach",
        description: "Close fitness SQLite database.",
        cleanup: () => {
          if (dbInstance) {
            dbInstance.close();
            dbInstance = null;
          }
        }
      });
    }

    api.registerTool({
      name: "fitness_log_workout",
      label: "Fitness Log Workout",
      description:
        "Save training immediately, including brief work-break and bodyweight sets. Preserve warm-ups and omit missing RPE/RIR. When continuing attach with activity_id; for a new work break or separate session use merge_same_day=false. Ask only about ambiguous workout, units or exercises. Read back whether it created or appended, the exercises and recorded set numbers. Use fitness_correct_workout for corrections.",
      parameters: {
        type: "object",
        properties: {
          activity_date: { type: "string", description: "YYYY-MM-DD (defaults to today)." },
          activity_id: { type: "integer", description: "Activity ID returned by an earlier log for this same session." },
          start_time: { type: "string", description: "Actual workout start as ISO 8601 with timezone offset, only when known." },
          request_id: { type: "string", description: "Stable original message ID, with a sport suffix if split into multiple writes. Reuse only when retrying that same write." },
          sport_type: {
            type: "string",
            enum: ["strength", "running", "cycling", "swimming", "walking", "hiit", "hiking", "ball_sport", "mobility_session", "other"]
          },
          title: { type: "string" },
          duration_min: { type: "number" },
          session_rpe: { type: "number" },
          merge_same_day: { type: "boolean", description: "Continue a recent matching session if identifiable. Set false for a separate workout." },
          soreness_notes: { type: "string" },
          running_context: { type: "string", enum: ["treadmill", "outdoor", "trail"] },
          route_label: { type: "string", description: "Only a route label explicitly supplied by the user." },
          raw_input: { type: "string" },
          sets: {
            type: "array",
            items: {
              type: "object",
              required: ["exercise", "reps"],
              properties: {
                exercise: { type: "string", description: "Keep the actual equipment. Use 徒手深蹲 for a bodyweight squat; do not infer a barbell." },
                weight_kg: { type: "number", minimum: 0, description: "External weight only. Omit for bodyweight." },
                reps: { type: "integer", minimum: 1 },
                sets_count: { type: "integer", minimum: 1, maximum: 100, description: "Number of identical sets." },
                rpe: { type: "number", minimum: 0, maximum: 10 },
                rir: { type: "number", minimum: 0 },
                tempo: { type: "string" },
                phase_type: { type: "string", enum: ["warmup_mobility", "working", "drop_cluster"] },
                is_warmup: { type: "boolean" },
                notes: { type: "string" }
              }
            }
          },
          mobility: {
            type: "array",
            items: {
              type: "object",
              required: ["joint_area", "drill_name"],
              properties: {
                joint_area: { type: "string", enum: ["thoracic", "shoulder", "hip", "ankle", "wrist", "neck_spine", "other"] },
                side: { type: "string", enum: ["left", "right", "both"] },
                control_type: { type: "string", enum: ["passive_stretch", "active_end_range"] },
                drill_name: { type: "string" },
                duration_min: { type: "number" },
                rom_score: { type: "integer" },
                notes: { type: "string" }
              }
            }
          },
          pain_reactions: {
            type: "array",
            items: {
              type: "object",
              required: ["body_part", "pain_score"],
              properties: painFields
            }
          },
          cardio: {
            type: "object",
            properties: {
              distance_km: { type: "number" },
              distance_m: { type: "number" },
              avg_pace_sec_km: { type: "number" },
              avg_hr: { type: "integer" },
              avg_power_w: { type: "number" }
            }
          }
        },
        additionalProperties: false
      },
      execute: async (id, params) => toResult(logWorkout(getDb(), {
        ...params, request_id: params?.request_id || (id ? `tool:${id}` : undefined)
      }))
    });

    api.registerTool({
      name: "fitness_correct_workout",
      label: "Fitness Correct Workout",
      description: "Undo a specific training-message receipt, edit one numbered set, or split selected sets into another session. Use recent_receipt to identify the latest receipt across chats. Use the current chat receipt for 'undo that' if available. Use history to resolve set numbers; ask if the target is ambiguous. Undo applies only to unchanged recorded sessions and is idempotent.",
      parameters: {
        type: "object",
        required: ["action"],
        properties: {
          action: { type: "string", enum: ["undo", "edit_set", "split_sets"] },
          receipt_id: { type: "string", description: "The exact receipt ID returned for the message to undo." },
          activity_id: { type: "integer", description: "Required for editing or splitting sets." },
          set_index: { type: "integer", minimum: 1 },
          set_indexes: { type: "array", items: { type: "integer", minimum: 1 } },
          title: { type: "string", description: "Optional title for a split session." },
          exercise: { type: "string" },
          reps: { type: "integer", minimum: 1 },
          weight_kg: { type: "number", minimum: 0 },
          phase_type: { type: "string", enum: ["working", "warmup_mobility", "drop_cluster"] },
          rpe: { type: ["number", "null"], minimum: 0, maximum: 10 },
          rir: { type: ["number", "null"], minimum: 0 }
        },
        additionalProperties: false
      },
      execute: async (_id, params) => toResult(correctWorkout(getDb(), params || {}))
    });

    api.registerTool({
      name: "fitness_log_pain_mobility",
      label: "Fitness Log Pain & Mobility",
      description: "Log discomfort as reported, movement, change made, and effect on function. For next-morning follow-up use the prior pain_id as followup_to_id, with 0 only if the user reports no discomfort. Missing observations remain pending. This tool records observations for review.",
      parameters: {
        type: "object",
        properties: {
          log_date: { type: "string" },
          activity_id: { type: "integer" },
          mobility: { type: "array", items: { type: "object" } },
          pain_reactions: { type: "array", items: { type: "object", required: ["pain_score"], properties: {
            ...painFields, followup_to_id: { type: "integer", description: "Episode pain_id from the prior day's record." }
          } } }
        },
        additionalProperties: false
      },
      execute: async (_id, params) => toResult(logPainMobility(getDb(), params || {}))
    });

    api.registerTool({
      name: "fitness_log_body",
      label: "Fitness Log Body Measurements",
      description: "Log body weight, waist circumference, left/right arm circumferences, body fat, and optional daily nutrition/stress tags.",
      parameters: {
        type: "object",
        properties: {
          measure_date: { type: "string" },
          measure_state: { type: "string", enum: ["fasted_morning", "post_workout", "normal"] },
          arm_flex_state: { type: "string", enum: ["relaxed", "flexed"] },
          weight_kg: { type: "number" },
          body_fat_pct: { type: "number" },
          muscle_mass_kg: { type: "number" },
          waist_cm: { type: "number" },
          arm_left_cm: { type: "number" },
          arm_right_cm: { type: "number" },
          chest_cm: { type: "number" },
          thigh_left_cm: { type: "number" },
          thigh_right_cm: { type: "number" },
          protein_hit: { type: "boolean" },
          calorie_bias: { type: "string", enum: ["surplus", "maintenance", "deficit"] },
          subjective_stress: { type: "integer" },
          notes: { type: "string" }
        },
        additionalProperties: false
      },
      execute: async (_id, params) => toResult(logBodyMeasurement(getDb(), params || {}))
    });

    api.registerTool({
      name: "fitness_sync_garmin",
      label: "Fitness Sync Garmin",
      description:
        "Pull Garmin Connect activities and daily heart-rate/pulse, HRV, Pulse Ox, sleep and training readiness into the local database. Match watch and phone sessions by their actual times. Report partial or failed sync explicitly.",
      parameters: {
        type: "object",
        properties: {
          days: { type: "integer", minimum: 1, maximum: 30, description: "Recent days to sync, including the end date (default 2)." },
          end_date: { type: "string", description: "YYYY-MM-DD (defaults to today)." },
          payload: {
            type: "object",
            description: "Optional manual normalized Garmin payload containing daily_readiness and/or activities."
          }
        },
        additionalProperties: false
      },
      execute: async (_id, params) => toResult(await syncGarminData(getDb(), params || {}, cfg))
    });

    api.registerTool({
      name: "fitness_query_history",
      label: "Fitness Query History",
      description: "Read history. Use last_exercise for '上次怎么练' by exact exercise/equipment, recent_receipt for the latest undo receipt, health for Garmin freshness and HRV, or pain_followups for yesterday's explicitly logged discomfort still awaiting next-morning feedback. Only ask a brief follow-up when relevant to the user's training.",
      parameters: {
        type: "object",
        properties: {
          days: { type: "integer", description: "Lookback days (default 14)." },
          topic: { type: "string", enum: ["summary", "exercise", "last_exercise", "health", "recent_receipt", "pain_followups"] },
          exercise: { type: "string", description: "Actual exercise/equipment name or alias for exercise or last_exercise." },
          start_date: { type: "string", description: "Inclusive YYYY-MM-DD. Overrides days." },
          end_date: { type: "string", description: "Inclusive YYYY-MM-DD. Defaults to today." },
          sport_type: { type: "string", description: "Optional sport filter for workouts." },
          muscle: { type: "string", description: "Optional primary or sub-muscle key, such as chest or upper_chest." },
          limit: { type: "integer", minimum: 1, maximum: 90, description: "Maximum rows per result group (default 30)." }
        },
        additionalProperties: false
      },
      execute: async (_id, params) => toResult(queryHistory(getDb(), params || {}))
    });

    api.registerTool({
      name: "fitness_analyze_review",
      label: "Fitness Analyze Review",
      description:
        "Review training and recovery with coverage, verified versus unknown effort, weekly focus and one evidence-backed next action. May surface recorded discomfort and a possible training conflict; report the underlying records without diagnosing or predicting injury.",
      parameters: {
        type: "object",
        properties: {
          days: { type: "integer", description: "Review window in days (default 7)." },
          end_date: { type: "string", description: "End date YYYY-MM-DD (default today)." }
        },
        additionalProperties: false
      },
      execute: async (_id, params) => toResult(runSixDimensionReview(getDb(), params || {}))
    });

    api.registerTool({
      name: "fitness_manage_profile",
      label: "Fitness Manage Profile",
      description: "Read or update training phase (hypertrophy/strength/cut/endurance/deload), injury history, weekly targets, or exercise catalog.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["get", "update_profile", "upsert_exercise"] },
          training_phase: { type: "string", enum: ["hypertrophy", "strength", "cut", "endurance", "maintenance", "deload"] },
          injury_history: { type: "array", items: { type: "object" } },
          weekly_target_sets: { type: "object" },
          weekly_focus: { type: ["object", "null"], required: ["exercise", "target_working_sets"], properties: {
            exercise: { type: "string" }, target_working_sets: { type: "integer", minimum: 1, maximum: 200 }
          }, description: "One seven-day target for recorded working sets; null clears it." },
          exercise: { type: "object" }
        },
        additionalProperties: false
      },
      execute: async (_id, params) => toResult(manageProfile(getDb(), params || {}))
    });
  }
};
