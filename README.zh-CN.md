# Fitness Coach for OpenClaw

[English](README.md)

在 OpenClaw 的聊天里一句话记训练，记错后直接更正，再结合 Garmin 心率和恢复数据复盘。适合个人部署，训练和原始健康样本保存在 Gateway 主机的 SQLite 里。

## 安装

在运行 OpenClaw Gateway 的机器上使用 Node.js 22.13 或更高版本。

```sh
git clone https://github.com/Lscas/openclaw-fitness-coach.git
cd openclaw-fitness-coach
npm ci
openclaw plugins install --link .
openclaw plugins enable fitness-coach
```

按你现有的方式重新加载 Gateway，然后运行 `openclaw plugins info fitness-coach`。如果代理配置了工具白名单，把插件或对应工具加入白名单。

## 可以这样说

- 「新开一场，记两组俯卧撑，每组 12 下。」
- 「同一场再加一组 10 下」「第 2 组改成 10 下」「撤销刚才那条」。撤销依据录入回执，场次有后续变动时可按组更正。
- 「上次徒手深蹲怎么练的？」「这周徒手深蹲目标 4 个工作组。」
- 「深蹲时左膝不适 2/10，我缩小了幅度。」次晨观察可以接在原记录上。明确没有不适记 0，没有反馈保留为待补。

复盘区分工作组、已确认有效组和强度未知组。跑步按环境与明确命名的路线分别比较。周报展示健康数据覆盖率，并给出一个有记录依据的下周动作。

## Garmin 与定时任务

Garmin 为可选功能。用运行 Gateway 的账号在部署机器上运行授权和同步命令。中国区账号授权时加 `--cn`，同步时设置 `GARMIN_REGION=cn`。

```sh
node scripts/garmin_login.mjs
node scripts/garmin_daily_sync.mjs
node scripts/garmin_backfill.mjs --days=90
node scripts/fitness_weekly_report.mjs
```

数据库默认位于 OpenClaw 状态目录下的 `data/fitness/fitness.db`，授权文件在同级 `garmin_tokens` 目录。健康样本覆盖取决于设备和 Garmin Connect 的返回。自定义路径、历史回填及 Telegram 周报配置见 [英文说明](README.md#connect-garmin)。

使用 `npm test` 运行本地测试，测试仅使用合成数据。项目采用 [MIT 许可证](LICENSE)。
