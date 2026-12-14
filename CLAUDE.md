# 世界线（Worldlines）

一个可以单独运行的世界模型（推演模式）：从 2027 年的真实起点抽几千条世界线，推演智能起飞之后的情景分布。同一个模型上还建了一个移动优先的网页模拟游戏（游戏模式）。

## 规格文件（动手前先读）

- `PLAN.md`：设计与里程碑 M0–M6。`WORLD_MODEL.md`：方程、先验、原型结果。`START_2027.md`：起点数据与来源。
- 这三份是从设计文档导出的，不要手改。设计有变，先改文档再重新导出。
- `prototype/world_v1.mjs`：世界模型的可运行原型（当前版本；`world_v0.mjs` 留作历史）。方程以它为准；文档和原型不一致时以原型为准，并报告差异。改方程或先验时，原型和 `src/` 两边一起改，重新生成 `prototype/forecast_v1.json`，并提升 `src/data/priors.ts` 里的 `MODEL_VERSION`。
- `PROGRESS.md`：每个里程碑一条进展记录（做了什么、验收结果、文档没定义而自行决定的设计、文档与原型的差异）。进展写在这里，不追加到 `PLAN.md`，免得重新导出时被覆盖。

## 命令

- `npm test`：Vitest 全部测试。`npm run typecheck`：`tsc --noEmit`。
- `npm run forecast -- [条数] [种子] [--json 文件]`：无头推演。
- `npm run check:forecast`：与 `prototype/forecast_v1.json` 逐键比较。`npm run check:calibrate`：观测加权对照原型的路标分组表。
- `npm run backtest`：2019 → 2026 回测；退出码只看观测检验。`npm run simulate`：无头平衡模拟（自动玩家）。
- `npm run dev`：开发服务器。`npm run build`：构建。

## 硬规则

1. 三类数分开放。起点数据在 `src/data/start2027.ts`，每项带 `value`、`asOf`、`source`。世界线先验在 `src/data/priors.ts`。游戏性常数在 `src/data/balance.ts`。物理常数在 `src/sim/physics.ts`。其他代码里不写魔法数。调节奏只改 `balance.ts`，不许动现实参数。
2. `src/sim` 和 `src/forecast` 是纯 TypeScript：没有 DOM，没有 `Date.now()`，没有 `Math.random()`。随机数只走 `src/sim/rng.ts` 的带种子 PRNG。同一输入必须得到逐位相同的输出。
3. 推演模式、游戏模式、离线推进和自动玩家调用同一个 `step`，不写第二套方程。
4. 单位：世界层的时间用小数年（2027.0 = 2027-01-01），周步长 1/52。功率 W，质量 kg，金额美元，算力 FLOP/s。换了单位的变量在名字或注释里写明。
5. 界面文字用简体中文。移动优先：每个 UI 改动都在 390×844 视口下检查。
6. 推演结果是情景分布，不是预测。界面和报告里不出现投资建议。
7. 每个里程碑结束时跑测试和对应的 `tools/` 脚本，满足 `PLAN.md` 里的验收标准再进入下一个。
8. 多个 agent 并行干活时，只由调度方提交 git，subagent 不要 commit，也不要改自己任务之外的文件。
