/** Bilingual exercise catalog with kinesiology movement patterns, planes, and sub-muscle targets. */

import { safeJsonParse } from "./db.js";

export const SEED_EXERCISES = [
  // Horizontal Push
  {
    name: "杠铃平板卧推",
    aliases: ["平板卧推", "卧推", "barbell bench press", "bench press", "flat bench"],
    primary_muscle: "chest",
    sub_muscle: "mid_chest",
    secondary_muscles: ["shoulders", "arms"],
    movement_pattern: "horizontal_push",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "barbell"
  },
  {
    name: "上斜哑铃卧推",
    aliases: ["上斜卧推", "上斜哑铃", "incline dumbbell press", "incline db press"],
    primary_muscle: "chest",
    sub_muscle: "upper_chest",
    secondary_muscles: ["shoulders", "arms"],
    movement_pattern: "horizontal_push",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "dumbbell"
  },
  {
    name: "上斜杠铃卧推",
    aliases: ["incline barbell press", "incline bench press"],
    primary_muscle: "chest",
    sub_muscle: "upper_chest",
    secondary_muscles: ["shoulders", "arms"],
    movement_pattern: "horizontal_push",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "barbell"
  },
  {
    name: "双杠臂屈伸",
    aliases: ["臂屈伸", "双杠", "dips", "chest dips"],
    primary_muscle: "chest",
    sub_muscle: "lower_chest",
    secondary_muscles: ["arms", "shoulders"],
    movement_pattern: "horizontal_push",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "bodyweight"
  },
  {
    name: "器械坐姿推胸",
    aliases: ["坐姿推胸", "器械推胸", "chest press machine"],
    primary_muscle: "chest",
    sub_muscle: "mid_chest",
    secondary_muscles: ["arms", "shoulders"],
    movement_pattern: "horizontal_push",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "machine"
  },
  {
    name: "绳索夹胸",
    aliases: ["龙门架夹胸", "飞鸟夹胸", "cable fly"],
    primary_muscle: "chest",
    sub_muscle: "mid_chest",
    secondary_muscles: [],
    movement_pattern: "horizontal_push",
    motion_plane: "transverse",
    is_unilateral: 0,
    equipment: "cable"
  },
  {
    name: "俯卧撑",
    aliases: ["push up", "pushup", "push-up"],
    primary_muscle: "chest",
    sub_muscle: "mid_chest",
    secondary_muscles: ["arms", "shoulders", "core"],
    movement_pattern: "horizontal_push",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "bodyweight"
  },

  // Vertical Push & Shoulder Isolation
  {
    name: "站姿杠铃推举",
    aliases: ["杠铃推举", "军事推举", "overhead press", "ohp", "barbell ohp"],
    primary_muscle: "shoulders",
    sub_muscle: "front_delt",
    secondary_muscles: ["arms", "core"],
    movement_pattern: "vertical_push",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "barbell"
  },
  {
    name: "坐姿哑铃推举",
    aliases: ["哑铃推举", "肩推", "dumbbell shoulder press", "db shoulder press"],
    primary_muscle: "shoulders",
    sub_muscle: "front_delt",
    secondary_muscles: ["arms"],
    movement_pattern: "vertical_push",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "dumbbell"
  },
  {
    name: "单臂哑铃推举",
    aliases: ["单臂肩推", "single arm db press"],
    primary_muscle: "shoulders",
    sub_muscle: "front_delt",
    secondary_muscles: ["core", "arms"],
    movement_pattern: "vertical_push",
    motion_plane: "sagittal",
    is_unilateral: 1,
    equipment: "dumbbell"
  },
  {
    name: "哑铃侧平举",
    aliases: ["侧平举", "dumbbell lateral raise", "lateral raise"],
    primary_muscle: "shoulders",
    sub_muscle: "side_delt",
    secondary_muscles: [],
    movement_pattern: "vertical_push",
    motion_plane: "frontal",
    is_unilateral: 0,
    equipment: "dumbbell"
  },
  {
    name: "绳索单臂侧平举",
    aliases: ["绳索侧平举", "cable lateral raise"],
    primary_muscle: "shoulders",
    sub_muscle: "side_delt",
    secondary_muscles: [],
    movement_pattern: "vertical_push",
    motion_plane: "frontal",
    is_unilateral: 1,
    equipment: "cable"
  },

  // Horizontal Pull & Rear Delt
  {
    name: "杠铃俯身划船",
    aliases: ["杠铃划船", "俯身划船", "barbell row", "bent over row"],
    primary_muscle: "back",
    sub_muscle: "mid_back",
    secondary_muscles: ["arms", "shoulders"],
    movement_pattern: "horizontal_pull",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "barbell"
  },
  {
    name: "坐姿绳索划船",
    aliases: ["坐姿划船", "绳索划船", "seated cable row", "cable row"],
    primary_muscle: "back",
    sub_muscle: "mid_back",
    secondary_muscles: ["arms"],
    movement_pattern: "horizontal_pull",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "cable"
  },
  {
    name: "单臂哑铃划船",
    aliases: ["单臂划船", "哑铃划船", "single arm dumbbell row", "one arm db row"],
    primary_muscle: "back",
    sub_muscle: "lats",
    secondary_muscles: ["arms", "core"],
    movement_pattern: "horizontal_pull",
    motion_plane: "sagittal",
    is_unilateral: 1,
    equipment: "dumbbell"
  },
  {
    name: "胸部支撑划船",
    aliases: ["胸托划船", "T杠划船", "chest supported row", "t-bar row"],
    primary_muscle: "back",
    sub_muscle: "mid_back",
    secondary_muscles: ["arms", "shoulders"],
    movement_pattern: "horizontal_pull",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "machine"
  },
  {
    name: "绳索面拉",
    aliases: ["面拉", "face pull", "face pulls"],
    primary_muscle: "shoulders",
    sub_muscle: "rear_delt",
    secondary_muscles: ["back"],
    movement_pattern: "horizontal_pull",
    motion_plane: "transverse",
    is_unilateral: 0,
    equipment: "cable"
  },
  {
    name: "俯身哑铃反向飞鸟",
    aliases: ["反向飞鸟", "后束飞鸟", "rear delt fly", "reverse fly"],
    primary_muscle: "shoulders",
    sub_muscle: "rear_delt",
    secondary_muscles: ["back"],
    movement_pattern: "horizontal_pull",
    motion_plane: "transverse",
    is_unilateral: 0,
    equipment: "dumbbell"
  },

  // Vertical Pull
  {
    name: "引体向上",
    aliases: ["正手引体", "负重引体", "pull up", "pull-up", "pullup"],
    primary_muscle: "back",
    sub_muscle: "lats",
    secondary_muscles: ["arms", "core"],
    movement_pattern: "vertical_pull",
    motion_plane: "frontal",
    is_unilateral: 0,
    equipment: "bodyweight"
  },
  {
    name: "宽握高位下拉",
    aliases: ["高位下拉", "下拉", "lat pulldown", "pulldown"],
    primary_muscle: "back",
    sub_muscle: "lats",
    secondary_muscles: ["arms"],
    movement_pattern: "vertical_pull",
    motion_plane: "frontal",
    is_unilateral: 0,
    equipment: "cable"
  },
  {
    name: "对握高位下拉",
    aliases: ["反握下拉", "对握下拉", "neutral grip pulldown"],
    primary_muscle: "back",
    sub_muscle: "lats",
    secondary_muscles: ["arms"],
    movement_pattern: "vertical_pull",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "cable"
  },
  {
    name: "直臂下压",
    aliases: ["绳索直臂下压", "straight arm pulldown"],
    primary_muscle: "back",
    sub_muscle: "lats",
    secondary_muscles: ["core"],
    movement_pattern: "vertical_pull",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "cable"
  },

  // Scapular Stability & Rotator Cuff
  {
    name: "弹力带肩外旋",
    aliases: ["肩外旋", "外旋", "band external rotation", "external rotation"],
    primary_muscle: "shoulders",
    sub_muscle: "rotator_cuff_er",
    secondary_muscles: [],
    movement_pattern: "scapular_stability",
    motion_plane: "transverse",
    is_unilateral: 1,
    equipment: "band"
  },
  {
    name: "YTWL肩胛激活",
    aliases: ["YTWL", "俯卧Y字伸展", "prone ytwl", "y-raise"],
    primary_muscle: "back",
    sub_muscle: "lower_trap",
    secondary_muscles: ["shoulders"],
    movement_pattern: "scapular_stability",
    motion_plane: "multi",
    is_unilateral: 0,
    equipment: "bodyweight"
  },
  {
    name: "前锯肌俯卧撑Plus",
    aliases: ["肩胛前伸", "push up plus", "scapular pushup", "serratus punch"],
    primary_muscle: "shoulders",
    sub_muscle: "serratus",
    secondary_muscles: ["chest"],
    movement_pattern: "scapular_stability",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "bodyweight"
  },

  // Squat
  {
    name: "徒手深蹲",
    aliases: ["自重深蹲", "air squat", "bodyweight squat", "body weight squat"],
    primary_muscle: "quads",
    sub_muscle: "quads_overall",
    secondary_muscles: ["glutes", "core"],
    movement_pattern: "squat",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "bodyweight"
  },
  {
    name: "杠铃深蹲",
    aliases: ["深蹲", "高杠深蹲", "back squat", "barbell squat", "squat"],
    primary_muscle: "quads",
    sub_muscle: "quads_overall",
    secondary_muscles: ["glutes", "core"],
    movement_pattern: "squat",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "barbell"
  },
  {
    name: "高脚杯深蹲",
    aliases: ["哑铃高脚杯深蹲", "goblet squat"],
    primary_muscle: "quads",
    sub_muscle: "quads_overall",
    secondary_muscles: ["glutes", "core"],
    movement_pattern: "squat",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "dumbbell"
  },
  {
    name: "杠铃前蹲",
    aliases: ["前蹲", "front squat"],
    primary_muscle: "quads",
    sub_muscle: "quads_overall",
    secondary_muscles: ["core", "glutes"],
    movement_pattern: "squat",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "barbell"
  },
  {
    name: "倒蹬腿举",
    aliases: ["腿举", "倒蹬", "leg press"],
    primary_muscle: "quads",
    sub_muscle: "quads_overall",
    secondary_muscles: ["glutes"],
    movement_pattern: "squat",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "machine"
  },
  {
    name: "坐姿腿屈伸",
    aliases: ["腿屈伸", "leg extension"],
    primary_muscle: "quads",
    sub_muscle: "rectus_femoris",
    secondary_muscles: [],
    movement_pattern: "squat",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "machine"
  },

  // Hinge
  {
    name: "传统硬拉",
    aliases: ["硬拉", "杠铃硬拉", "deadlift", "conventional deadlift"],
    primary_muscle: "hamstrings",
    sub_muscle: "posterior_chain",
    secondary_muscles: ["glutes", "back", "core"],
    movement_pattern: "hinge",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "barbell"
  },
  {
    name: "罗马尼亚硬拉",
    aliases: ["直腿硬拉", "RDL", "romanian deadlift", "stiff leg deadlift"],
    primary_muscle: "hamstrings",
    sub_muscle: "hamstring_lengthened",
    secondary_muscles: ["glutes", "back"],
    movement_pattern: "hinge",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "barbell"
  },
  {
    name: "杠铃臀推",
    aliases: ["臀推", "臀桥", "hip thrust", "barbell hip thrust"],
    primary_muscle: "glutes",
    sub_muscle: "glute_max",
    secondary_muscles: ["hamstrings"],
    movement_pattern: "hinge",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "barbell"
  },
  {
    name: "俯卧腿弯举",
    aliases: ["腿弯举", "坐姿腿弯举", "leg curl", "hamstring curl"],
    primary_muscle: "hamstrings",
    sub_muscle: "hamstring_shortened",
    secondary_muscles: [],
    movement_pattern: "hinge",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "machine"
  },

  // Lunge / Unilateral / Frontal Lower Body
  {
    name: "保加利亚分腿蹲",
    aliases: ["分腿蹲", "单腿蹲", "bulgarian split squat", "split squat"],
    primary_muscle: "quads",
    sub_muscle: "quads_unilateral",
    secondary_muscles: ["glutes", "core"],
    movement_pattern: "lunge_unilateral",
    motion_plane: "sagittal",
    is_unilateral: 1,
    equipment: "dumbbell"
  },
  {
    name: "行走箭步蹲",
    aliases: ["箭步蹲", "弓步蹲", "walking lunge", "lunge"],
    primary_muscle: "quads",
    sub_muscle: "quads_unilateral",
    secondary_muscles: ["glutes"],
    movement_pattern: "lunge_unilateral",
    motion_plane: "sagittal",
    is_unilateral: 1,
    equipment: "dumbbell"
  },
  {
    name: "单腿罗马尼亚硬拉",
    aliases: ["单腿RDL", "单腿硬拉", "single leg rdl", "sl rdl"],
    primary_muscle: "hamstrings",
    sub_muscle: "hamstring_lengthened",
    secondary_muscles: ["glutes", "core"],
    movement_pattern: "lunge_unilateral",
    motion_plane: "sagittal",
    is_unilateral: 1,
    equipment: "dumbbell"
  },
  {
    name: "侧向箭步蹲",
    aliases: ["哥萨克蹲", "侧弓步", "lateral lunge", "cossack squat"],
    primary_muscle: "glutes",
    sub_muscle: "glute_med",
    secondary_muscles: ["quads"],
    movement_pattern: "lunge_unilateral",
    motion_plane: "frontal",
    is_unilateral: 1,
    equipment: "dumbbell"
  },
  {
    name: "弹力带侧步走",
    aliases: ["怪兽走", "髋外展", "band lateral walk", "monster walk", "hip abduction"],
    primary_muscle: "glutes",
    sub_muscle: "glute_med",
    secondary_muscles: [],
    movement_pattern: "lunge_unilateral",
    motion_plane: "frontal",
    is_unilateral: 1,
    equipment: "band"
  },
  {
    name: "单腿提踵",
    aliases: ["提踵", "站姿提踵", "calf raise", "single leg calf raise"],
    primary_muscle: "quads",
    sub_muscle: "calves",
    secondary_muscles: [],
    movement_pattern: "lunge_unilateral",
    motion_plane: "sagittal",
    is_unilateral: 1,
    equipment: "bodyweight"
  },

  // Power / RFD
  {
    name: "壶铃摆荡",
    aliases: ["壶铃摇摆", "kettlebell swing", "kb swing"],
    primary_muscle: "glutes",
    sub_muscle: "posterior_chain",
    secondary_muscles: ["hamstrings", "core"],
    movement_pattern: "power_rfd",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "kettlebell"
  },
  {
    name: "箱跳",
    aliases: ["跳箱", "纵跳", "box jump", "vertical jump"],
    primary_muscle: "quads",
    sub_muscle: "power_lower",
    secondary_muscles: ["glutes"],
    movement_pattern: "power_rfd",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "bodyweight"
  },
  {
    name: "药球抛投",
    aliases: ["药球砸球", "旋转抛药球", "medicine ball slam", "med ball throw"],
    primary_muscle: "core",
    sub_muscle: "rotational_power",
    secondary_muscles: ["shoulders", "back"],
    movement_pattern: "power_rfd",
    motion_plane: "transverse",
    is_unilateral: 0,
    equipment: "other"
  },
  {
    name: "冲刺跑",
    aliases: ["短距离冲刺", "上坡冲刺", "sprint", "hill sprint"],
    primary_muscle: "hamstrings",
    sub_muscle: "power_lower",
    secondary_muscles: ["glutes", "quads"],
    movement_pattern: "power_rfd",
    motion_plane: "sagittal",
    is_unilateral: 1,
    equipment: "bodyweight"
  },

  // Carry & Core (Frontal / Transverse)
  {
    name: "农夫行走",
    aliases: ["负重行走", "farmer walk", "farmers carry"],
    primary_muscle: "core",
    sub_muscle: "grip_core",
    secondary_muscles: ["back", "glutes"],
    movement_pattern: "carry",
    motion_plane: "frontal",
    is_unilateral: 0,
    equipment: "dumbbell"
  },
  {
    name: "单手行李箱行走",
    aliases: ["单侧农夫走", "行李箱走", "suitcase carry"],
    primary_muscle: "core",
    sub_muscle: "obliques",
    secondary_muscles: ["glutes"],
    movement_pattern: "carry",
    motion_plane: "frontal",
    is_unilateral: 1,
    equipment: "dumbbell"
  },
  {
    name: "Pallof抗旋转推",
    aliases: ["绳索抗旋转", "pallof press", "anti rotation press"],
    primary_muscle: "core",
    sub_muscle: "obliques",
    secondary_muscles: [],
    movement_pattern: "rotation_core",
    motion_plane: "transverse",
    is_unilateral: 1,
    equipment: "cable"
  },
  {
    name: "悬垂举腿",
    aliases: ["垂悬举腿", "举腿", "hanging leg raise"],
    primary_muscle: "core",
    sub_muscle: "abs",
    secondary_muscles: [],
    movement_pattern: "rotation_core",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "bodyweight"
  },
  {
    name: "死虫核心训练",
    aliases: ["死虫", "dead bug", "deadbug"],
    primary_muscle: "core",
    sub_muscle: "deep_core",
    secondary_muscles: [],
    movement_pattern: "rotation_core",
    motion_plane: "sagittal",
    is_unilateral: 1,
    equipment: "bodyweight"
  },
  {
    name: "侧平板支撑",
    aliases: ["侧桥", "侧支撑", "side plank"],
    primary_muscle: "core",
    sub_muscle: "obliques",
    secondary_muscles: ["glutes"],
    movement_pattern: "rotation_core",
    motion_plane: "frontal",
    is_unilateral: 1,
    equipment: "bodyweight"
  },

  // Arms
  {
    name: "哑铃二头弯举",
    aliases: ["哑铃弯举", "二头弯举", "弯举", "dumbbell curl", "bicep curl"],
    primary_muscle: "arms",
    sub_muscle: "biceps",
    secondary_muscles: [],
    movement_pattern: "horizontal_pull",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "dumbbell"
  },
  {
    name: "锤式弯举",
    aliases: ["哑铃锤式弯举", "hammer curl"],
    primary_muscle: "arms",
    sub_muscle: "brachialis",
    secondary_muscles: [],
    movement_pattern: "horizontal_pull",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "dumbbell"
  },
  {
    name: "绳索三头下压",
    aliases: ["三头下压", "绳索下压", "tricep pushdown", "cable pushdown"],
    primary_muscle: "arms",
    sub_muscle: "triceps_lateral",
    secondary_muscles: [],
    movement_pattern: "horizontal_push",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "cable"
  },
  {
    name: "过头绳索臂屈伸",
    aliases: ["过头臂屈伸", "三头长头", "overhead tricep extension"],
    primary_muscle: "arms",
    sub_muscle: "triceps_long_head",
    secondary_muscles: [],
    movement_pattern: "vertical_push",
    motion_plane: "sagittal",
    is_unilateral: 0,
    equipment: "cable"
  }
];

/** Seed built-in exercises idempotently. */
export function seedExercises(db) {
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO exercises
     (name, aliases, primary_muscle, sub_muscle, secondary_muscles, movement_pattern, motion_plane, is_unilateral, equipment)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const ex of SEED_EXERCISES) {
    stmt.run(
      ex.name,
      JSON.stringify(ex.aliases),
      ex.primary_muscle,
      ex.sub_muscle ?? null,
      JSON.stringify(ex.secondary_muscles ?? []),
      ex.movement_pattern,
      ex.motion_plane ?? "sagittal",
      ex.is_unilateral ? 1 : 0,
      ex.equipment ?? "barbell"
    );
  }
}

/** Look up a known exercise without modifying the catalog. */
export function findExercise(db, rawName) {
  const norm = String(rawName || "").trim().toLowerCase();
  if (!norm) return null;
  const rows = db.prepare("SELECT * FROM exercises").all();

  const exact = rows.find((r) => r.name.toLowerCase() === norm);
  if (exact) return exact;

  const byAlias = rows.find((r) => {
    const aliases = safeJsonParse(r.aliases, []);
    return aliases.some((a) => String(a).toLowerCase() === norm);
  });
  if (byAlias) return byAlias;

  const byContains = rows.find((r) => {
    if (r.name.toLowerCase().includes(norm) || norm.includes(r.name.toLowerCase())) {
      return true;
    }
    const aliases = safeJsonParse(r.aliases, []);
    return aliases.some((a) => {
      const al = String(a).toLowerCase();
      return al.length >= 2 && (al.includes(norm) || norm.includes(al));
    });
  });
  return byContains || null;
}

export function findOrCreateExercise(db, rawName, hints = {}, update = false) {
  const query = String(rawName || "").trim();
  if (!query) throw new Error("Exercise name cannot be empty");
  const norm = query.toLowerCase();
  const existing = findExercise(db, query);
  if (existing) {
    if (update) {
      db.prepare(`UPDATE exercises
          SET aliases = COALESCE(?, aliases), primary_muscle = COALESCE(?, primary_muscle),
              sub_muscle = COALESCE(?, sub_muscle), movement_pattern = COALESCE(?, movement_pattern),
              motion_plane = COALESCE(?, motion_plane), is_unilateral = COALESCE(?, is_unilateral),
              equipment = COALESCE(?, equipment) WHERE id = ?`)
        .run(hints.aliases ? JSON.stringify(hints.aliases) : null, hints.primary_muscle ?? null,
          hints.sub_muscle ?? null, hints.movement_pattern ?? null, hints.motion_plane ?? null,
          hints.is_unilateral == null ? null : Number(Boolean(hints.is_unilateral)), hints.equipment ?? null, existing.id);
      return db.prepare("SELECT * FROM exercises WHERE id = ?").get(existing.id);
    }
    return existing;
  }

  const primary = hints.primary_muscle || inferMuscle(norm);
  const pattern = hints.movement_pattern || inferPattern(norm, primary);
  const plane = hints.motion_plane || "sagittal";
  const unilateral = hints.is_unilateral ?? (norm.includes("单") || norm.includes("single") ? 1 : 0);
  const equipment = hints.equipment || "other";

  db.prepare(
    `INSERT INTO exercises
     (name, aliases, primary_muscle, sub_muscle, secondary_muscles, movement_pattern, motion_plane, is_unilateral, equipment)
     VALUES (?, ?, ?, ?, '[]', ?, ?, ?, ?)`
  ).run(query, JSON.stringify(hints.aliases || []), primary, hints.sub_muscle ?? null,
    pattern, plane, unilateral ? 1 : 0, equipment);

  return db.prepare("SELECT * FROM exercises WHERE name = ?").get(query);
}

function inferMuscle(norm) {
  if (/胸椎|泡沫轴|滚轴|拉伸|热身|thoracic|mobility|stretch|foam/.test(norm)) return "core";
  if (/胸|bench|chest|fly|夹胸|俯卧撑/.test(norm)) return "chest";
  if (/背|划船|下拉|引体|row|lat|pull/.test(norm)) return "back";
  if (/肩|推举|侧平举|外旋|delt|press|raise/.test(norm)) return "shoulders";
  if (/深蹲|腿举|屈伸|squat|quad/.test(norm)) return "quads";
  if (/硬拉|弯举腿|dl|deadlift|hamstring/.test(norm)) return "hamstrings";
  if (/臀|glute|thrust/.test(norm)) return "glutes";
  if (/二头|三头|弯举|臂|bicep|tricep|curl/.test(norm)) return "arms";
  if (/腹|核心|平板|死虫|plank|core|carry/.test(norm)) return "core";
  return "other";
}

function inferPattern(norm, primary) {
  if (/胸椎|泡沫轴|滚轴|拉伸|thoracic|mobility|stretch|foam/.test(norm)) return "mobility";
  if (/跳|冲刺|摆荡|药球|jump|sprint|swing|slam/.test(norm)) return "power_rfd";
  if (/行走|carry/.test(norm)) return "carry";
  if (/分腿|箭步|单腿|lunge|split/.test(norm)) return "lunge_unilateral";
  if (/硬拉|臀推|deadlift|rdl|hinge/.test(norm)) return "hinge";
  if (/深蹲|squat|leg press/.test(norm)) return "squat";
  if (/外旋|肩胛|ytwl|scapular/.test(norm)) return "scapular_stability";
  if (primary === "chest") return "horizontal_push";
  if (primary === "shoulders") return "vertical_push";
  if (primary === "back") return /下拉|引体|pulldown|pullup/.test(norm) ? "vertical_pull" : "horizontal_pull";
  if (primary === "core") return "rotation_core";
  return "other";
}
