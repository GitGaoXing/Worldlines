// world_v1.mjs — 世界模型原型 v1：周步长，对隐藏的「世界线参数」做蒙特卡洛。
// 用法：node prototype/world_v1.mjs [条数=5000] [种子=20270101] [--json 输出文件] [--trace] [--no-energy-cap] [--ar-threshold horizon] [--model v1.5|v1.4]
// 单位：时间为年；算力、软件、电力用相对 2027-01-01 的自然对数；G 是有效算力高出 2026 年底前沿的量级数（OOM）。
// 方程、先验和来源见 `WORLD_MODEL.md` 与 `START_2027.md`。这里的先验区间一律是 90% 区间（5%–95%）。
//
// v0 → v1 的三处改动（起因：2019→2026 回测有 4 个指标落在 80% 区间外，两处结构原因都在下面 1、2）：
// 1. 基线算力需求增速不再按日历时间衰减（v0：gKinf + (gK0 − gKinf)·0.5^((t − T0)/tauK)），改为按 AI 装机相对世界产出的
//    饱和程度衰减（logistic 扩散）：ψ = c_W·P / Y（AI 数据中心 IT 装机的重置价值占世界年产出的比例），
//    head = clamp((ψmax − ψ)/(ψmax − ψ0), 0, 1)，基线 = gKinf + (gK0 − gKinf)·head。
//    理由：衰减的物理原因是 AI 投资不可能永远快过经济，应由装机规模相对经济的大小驱动，而不是由离起点的年数驱动；
//    从 2019 起跑时按日历衰减会让 2019–2026 的增速一路放慢，而现实中没有放慢。先验 psiMax 取代 tauK（同一位置、同为对数正态）。
// 2. AR 之前，AI 在它已经能做的研究任务上的劳动力供给取 AR 时的值：supply = 1 + ν·10^max(0, G − G_AR)/L_h
//    （v0：10^(G − G_AR)）。ν 是 AI 在当时能做的最难任务上的供给；更容易的任务更多，所以同样的算力能供给更多，
//    v0 按每 OOM 10 倍往回外推是错的。AR 之后与 v0 完全相同；AR 处连续。
// 3. 整数时钟：v0 用 t += DT，52 步后时钟读 2027.99999999，t ≥ 2028 等年初快照晚一周。v1 记整数周数 k，t = T0 + k/52。
// 4. 六类工作的工资份额 w 按劳动统计重新校准（见 CATS 上方的注释）；off、lag、can0、done0 不变。起点认知类在用份额因此从约 2.9% 变为约 2.45%。
//
// v1.3：研究投入里人力与实验算力的替代弹性不再固定为 1（柯布-道格拉斯），改成逐世界线抽样的先验 σ_R，研究投入写成在 2027 年初归一的
// CES（researchRateLn），起点的研究速度不变；σ_R < 1 时 AI 研究员远多于实验算力之后研究被算力卡住（WORLD_MODEL.md「研究与软件」「局限」）。
// σ_R 从派生子流抽（auxRng），不消耗主发生器的随机数，其余参数与 v1.2 逐条相同；σ_R 取 1 时输出与 v1.2 逐位相同。
//
// v1.3.1（WORLD_MODEL.md「研究与软件」「世界产出」「局限」）：两处方程、一处输出。
// 1. 观测量“研究提速倍数”改成 CES 口径：同样的人、同样的实验算力，有 AI 助力的研究速度 ÷ 没有 AI 助力的（researchSpeedup）；σ_R = 1 时就是 m_L^α_L。
// 2. 工业复制按能源封顶：lnRep 对水平量做逻辑斯蒂，上限是（地面上限 10¹⁵ W + 当时的太空功率）÷ 起点全球一次能源使用 E_WORLD0_W；
//    run(p, { noEnergyCap: true })（命令行 --no-energy-cap）关掉它，世界线与 v1.3 逐位相同。
// 3. 敏感度的参数清单在 AR、COG50、ASI 三组加 σ_R。
//
// v1.4（WORLD_MODEL.md「方程」「参数与先验」；分析见世界模型审核 AR.md 的候选 B，用户 2026-12-07 定）：AR 门槛改成研究自动化份额的斜率。
// 1. AR 仍定义为研究自动化份额 a_R 到 0.997。去掉“H_AR 定门槛”，每条世界线抽一个斜率 v（份额的 logit 每个量级有效算力涨多少）：
//    G_AR = max(0.3, (logit 0.997 − logit a_R0)/v)·stall。a_R(G) 的式子不变，未封底时 a_R 的 logit 斜率就是 v/stall；G_AGI = G_AR + dAGI 等下游不动。
//    时间跨度只当速度计用。v 的先验：对数正态，中位 0.95，90% 区间 0.58–1.47（从 ChatGPT 之后起算；推导见 prototype/ar_slope_prior.mjs）。
// 2. v 从新的派生子流 'priorAR' 第一个抽（种子 = deriveStreamSeed(抽这条世界线之前主发生器的状态, 'priorAR')），与分析试算逐位相同；
//    H_AR 照旧在主发生器里抽（只为随机流对齐，不再参与计算），其余参数与 v1.3.1 逐条配对。'priorAux' 子流（σ_R）不动。
// 3. 同一子流在 v 之后抽 λ_AL（Anthropic AL4+ 份额读数的口径映射，只用于观测，不影响推演；中位 1.5，90% 区间 0.75–3.0）。
// 4. 旧式开关：sampleParams(rng, over, 'horizon')（命令行 --ar-threshold horizon）时 G_AR 用 v1.3.1 的 log10(H_AR/H0)/κ，
//    条件推演与敏感度清单也换回 v1.3.1 的，输出与 v1.3.1 逐位相同。
// 5. 条件推演的门槛三行换成 v = 0.6 / 0.95 / 1.5；敏感度清单 H_AR 换成 v，a_R0 进 COG50、ASI、PHYS50 三组（它现在直接进 G_AR）。
//
// v1.5（世界模型原理 session 的改模型提案“能力偏慢、部署偏快”，用户 2026-12-08 同意；快尾权重 W 用户 2026-12-08 定为 0，即不加快尾）：
// 1. v 的先验：对数正态，中位 0.95 → 1.2，90% 区间 0.58–1.47 → 0.7–2.0，证据等级 C（依据见 priors.ts 的 v 一项）。抽法不变：
//    'priorAR' 子流第一个抽、同一个高斯数做分位映射，λ_AL 第二个抽，不动。
// 2. 部署候选 A（只用于认知四类，CATS 的 bass 为真）：dâ/dt = [θ + (1 − θ)·min(1, â/c)]·(c − â)/τ（Bass 形：θ 是“自发采用”的份额，
//    其余随已在用的份额 â/c 加速；θ = 1 就是 v1.4 的一阶追赶，逐位相同）。θ = min(1, 对数正态(中位 0.07，90% 区间 0.02–0.25))，证据等级 D，
//    从新派生子流 'priorDep' 抽（种子 = deriveStreamSeed(抽这条世界线之前主发生器的状态, 'priorDep')）。体力两类 θ 恒为 1（不改）。
//    主发生器和 'priorAux'、'priorAR' 两条子流都不动，其余参数与 v1.4 逐条配对。
// 3. 旧式开关：sampleParams(rng, over, arMode, 'v1.4')（命令行 --model v1.4）用 v1.4 的 v 先验、θ = 1，条件推演与敏感度清单也换回 v1.4 的，
//    输出与 v1.4 逐位相同；arMode 'horizon'（--ar-threshold horizon）照旧是 v1.3.1，先验自动取 v1.4 那套（θ = 1），输出与 v1.3.1 逐位相同。
// 4. 条件推演的 v 三行换成 0.8 / 1.2 / 2.0，加一行“θ = 1”；敏感度加 ROUTINE50、COG90 两组，θ 进 ROUTINE50、COG50、COG90。
// 5. 里程碑多记一个 A2027（第一步，即 2027.0 的认知类在用份额），命令行打印 2027 年内认知在用份额的增量（部署增速检验；JSON 不变）。
//
// v1.6（修订草案 sync/drafts/pre-ar-acceleration.md，用户 2026-12-18 采纳方案一）：AR 之前加第三个进步来源——范式跃迁 Π(t)。
// 1. 泊松到达（速率 λ = 0.3/年），每次到达 i 在 [tᵢ, tᵢ+Tᵢ] 上线性加 Aᵢ 个 OOM（恒速，结束即停）；A、T 是两段对数正态（logn2，
//    中位 1.0 OOM、90% 0.3–2.0；中位 1.5 年、90% 0.7–3.0）。2027 起点带一个进行中的追赶：剩余速率 R（中位 0.7 OOM/年，0.25–1.6）、
//    剩余时长 T_init（中位 1.0 年，0.4–2.5），起点数据。AR 之后到达照旧（日历 λ，用户定）。Π 不占 Smax 的额度。
// 2. κ 的标定口径修正：G ← c·(G_CS + Π)，c = base/(base + λ·E[A]) ≈ 0.708（base 是 κ 标定所隐含的 G_CS 年增速）。κ、v、各门槛、
//    各间距的数值都不动。
// 3. R、T_init 与到达调度从第四条派生子流 'priorPar' 抽（种子 = deriveStreamSeed(抽这条世界线之前主发生器的状态, 'priorPar')），
//    在表抽样和派生量之后：R、T_init，然后到达循环（间隔 −ln u/λ，到 PAR_SPAN 为止；每次到达再抽 A、T）。主发生器和其余子流不动。
// 4. 旧式开关：sampleParams(rng, over, arMode, 'v1.5')（命令行 --model v1.5）不开范式轴，输出与 v1.5.1 逐位相同；'v1.4'、'horizon' 照旧。
// 5. 参考线（--trace）的范式轴取约定：没有泊松到达，起点追赶取中位（MEDIAN_V16）。

const LN10 = Math.log(10), LN2 = Math.log(2);
const T0 = 2027.0, T_END = 2200.0, STEPS_PER_YEAR = 52, DT = 1 / STEPS_PER_YEAR;

// ---- 起点观测值
// 2027 年初前沿模型 50% 时间跨度的估计，小时（v1.1）。METR 2026-11-20 实测的是 9 月发布的两款（GPT-6 Astra 40 h、Opus 5.5 39 h）；
// 到年底前沿已是 11 月发布的 Fable 5.2、GPT-6.2 Astra、Gemini 4 Neon，Epoch ECI 比 9 月那批高 2.5–4 分（约每 5 分一次翻倍，折 56–70 h），
// METR 自己的趋势线（110 天翻倍、2027 年 7 月到 200 h）在 2027 年初约 53–63 h。取 60。
const H0_MEDIAN = 60;
const P0_GW = 35;                 // 全球 AI 数据中心 IT 功率，GW（由 Epoch 2026-12 数据推算）
const Y0_USD = 128.0e12;          // 世界年产出（名义），美元/年（IMF《世界经济展望》2026 年 10 月）
const AI_CAPEX_USD_PER_W = 38;    // AI 数据中心每瓦 IT 功率的全部造价（含芯片），美元/W（Epoch 造价拆分，2026；其他估计约 35–60）
const PSI0 = P0_GW * 1e9 * AI_CAPEX_USD_PER_W / Y0_USD;   // 起点 AI 装机重置价值占世界年产出的比例 ψ0 ≈ 0.0104
const P_EARTH_W = 1e15;           // 地面废热上限，W（约全球平均 2 W/m²）；AI 用电上限和 v1.3.1 的工业复制上限共用
const LN_P_EARTH = Math.log(P_EARTH_W / 1e9 / P0_GW);   // 地面 AI 用电上限，相对 P0（1e15/1e9 = 1e6 精确，与 v1.3 的 Math.log(1e6 / P0_GW) 逐位相同）
// v1.3.1：起点的全球一次能源使用（平均功率），W。Energy Institute《Statistical Review of World Energy 2026》（2026-06-30）
// 第 23 页「Total energy supply」表，2025 年世界合计 600.31 EJ（物理能量含量法；只含商品能源与发电用的现代可再生能源，不含传统生物质），
// 按 1 EJ/年 = 3.169×10¹⁰ W 换算 ≈ 1.902×10¹³ W。与 src/data/start2027.ts 的 START.world.primaryEnergyUseW 相同。
const E_WORLD0_W = 600.31 * 3.169e10;
const G_L_HIST = 0.35;            // 前沿实验室研究人力的历史增速，nat/年
const G_X_HIST = Math.log(3.0);   // 实验算力的历史增速，约 3 倍/年

export function mulberry32(a) {
  const next = function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.state = () => a | 0;   // v1.3：读出内部状态（有符号 32 位，同 src/sim/rng.ts 的 Rng.state），不推进
  return next;
}
// FNV-1a 加 murmur3 终结混合：由种子和名字得到 32 位种子（与 src/sim/random.ts 的 deriveStreamSeed 相同）。
function deriveStreamSeed(seed, id) {
  let h = (0x811c9dc5 ^ (seed | 0)) | 0;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h | 0;
}
// v1.3：v1.3 起新增的先验从这条派生子流抽：种子 = deriveStreamSeed(抽这条世界线之前主发生器的状态, 'priorAux')。
// 不推进主发生器，所以其余参数与 v1.2 逐条相同（src/data/priors.ts 的 auxPriorRng 同一办法）。
const AUX_PRIOR_STREAM_ID = 'priorAux';
const auxRng = (rng) => mulberry32(deriveStreamSeed(rng.state(), AUX_PRIOR_STREAM_ID));
// v1.4：AR 门槛的斜率 v（第一个抽）与 AL4+ 口径映射 λ_AL（第二个抽）从另一条派生子流抽，种子同样取自抽这条世界线之前主发生器的状态
// （src/data/priors.ts 的 arPriorRng 同一办法；与分析试算 lib_ar.mjs 的 drawNew 同一条流，所以 v 逐位相同）。
const AR_PRIOR_STREAM_ID = 'priorAR';
const arRng = (rng) => mulberry32(deriveStreamSeed(rng.state(), AR_PRIOR_STREAM_ID));
// v1.5：认知四类部署的 Bass 参数 θ 从第三条派生子流抽，种子同样取自抽这条世界线之前主发生器的状态（src/data/priors.ts 的 depPriorRng
// 同一办法；与实验副本 experiment_code/world_v1.mjs 的 variant.theta 同一条流，所以 θ 逐位相同）。
const DEP_PRIOR_STREAM_ID = 'priorDep';
const depRng = (rng) => mulberry32(deriveStreamSeed(rng.state(), DEP_PRIOR_STREAM_ID));
// v1.6：范式轴（起点追赶 R、T_init 与到达调度）从第四条派生子流抽，种子同样取自抽这条世界线之前主发生器的状态
// （src/data/priors.ts 的 parPriorRng 同一办法）。
const PAR_PRIOR_STREAM_ID = 'priorPar';
const parRng = (rng) => mulberry32(deriveStreamSeed(rng.state(), PAR_PRIOR_STREAM_ID));
function gauss(rng) {
  let u = 0, v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
const logn = (rng, med, lo, hi) => med * Math.exp((Math.log(hi / lo) / (2 * 1.645)) * gauss(rng));
const norm = (rng, mean, lo, hi) => mean + ((hi - lo) / (2 * 1.645)) * gauss(rng);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
// v1.6：两段对数正态——下半段 σ = ln(med/lo)/z95，上半段 σ = ln(hi/med)/z95，lo、hi 恰好是 90% 区间（src/data/priors.ts 的 drawParadigm）。
const PARADIGM_Z95 = 1.6448536269514722;
const logn2 = (rng, med, lo, hi) => { const z = gauss(rng); return med * Math.exp(((z < 0 ? Math.log(med / lo) : Math.log(hi / med)) / PARADIGM_Z95) * z); };
const sig = (x) => 1 / (1 + Math.exp(-x));
const logit = (p) => Math.log(p / (1 - p));

// 工资份额 w（v1 重新校准）：美国各 SOC 大类的工资总额（BLS OEWS 2025 年 5 月，https://www.bls.gov/news.release/ocwage.t01.htm）
// 按判断拆到六类；高收入国家约占世界劳动收入的 67%（ILO 劳动收入份额 × 世界银行 GDP，2024），其余国家按 ILO 2025 分职业、分收入组的就业
// 向体力类加权。需要身体在场的护理、餐饮、照护算体力类（与 WORLD_MODEL.md 把护理列入非结构化体力一致）。拆分比例是判断，各份额的合理范围约 ±0.04。
// 六类工作：工资份额、能力门槛的偏移（OOM，认知类相对 G_AGI，体力类相对 G_ROB）、部署时滞倍数、
// 起点 AI 已经能做的任务份额 can0、起点已经在用的份额 done0
// bass（v1.5）：部署走 Bass 形（θ 取这条世界线的 depTheta）；否则 θ 恒为 1（v1.4 的一阶追赶）。认知四类为真，体力两类为假。
export const CATS = [
  { key: 'remoteRoutine', w: 0.14, off: -1.0, lag: 0.7, phys: false, bass: true, can0: 0.20, done0: 0.06 },
  { key: 'remoteLongHorizon', w: 0.17, off: 0.0, lag: 1.0, phys: false, bass: true, can0: 0.06, done0: 0.02 },
  { key: 'inPersonRelational', w: 0.20, off: 0.3, lag: 2.0, phys: false, bass: true, can0: 0.03, done0: 0.01 },
  { key: 'licensedAccountable', w: 0.09, off: 0.0, lag: 3.0, phys: false, bass: true, can0: 0.04, done0: 0.01 },
  { key: 'physStructured', w: 0.18, off: -1.0, lag: 1.0, phys: true, bass: false, can0: 0.04, done0: 0.02 },
  { key: 'physUnstructured', w: 0.22, off: 0.0, lag: 1.5, phys: true, bass: false, can0: 0.01, done0: 0.005 },
];
const LOGIT95 = Math.log(0.95 / 0.05);
const LOGIT_AR = logit(0.997);   // v1.4：AR 处的研究自动化份额的 logit（run() 里的 logitA1 同值）

// v1.6 范式轴的常数（与 src/data/priors.ts 逐字面量相同；依据见那里和修订草案 sync/drafts/pre-ar-acceleration.md）
const PARADIGM_LAMBDA = 0.3;             // 到达率 /年，等级 D
const PARADIGM_A = [1.0, 0.3, 2.0];      // A：每次总增益，OOM（中位, p5, p95），等级 C
const PARADIGM_T = [1.5, 0.7, 3.0];      // T：追赶时长，年，等级 C
const PARADIGM_R = [0.7, 0.25, 1.6];     // R：起点进行中追赶的剩余速率，OOM/年（起点数据）
const PARADIGM_TINIT = [1.0, 0.4, 2.5];  // T_init：剩余时长，年，等级 D
// E[A]：两段对数正态的均值 = med·(e^{σlo²/2}Φ(−σlo) + e^{σhi²/2}Φ(σhi))，写成字面量保证与 src 逐位相同
const PARADIGM_E_A = 1.0282499751308722;
const PARADIGM_BASE_G = (365.25 / 196) * Math.log10(2) / 0.75;  // κ 标定所隐含的 G_CS 年增速 ≈ 0.748 OOM/年
const PARADIGM_C = PARADIGM_BASE_G / (PARADIGM_BASE_G + PARADIGM_LAMBDA * PARADIGM_E_A);  // κ 的口径修正 ≈ 0.708
const PAR_SPAN = 200;                    // 抽到达的时间跨度（年）

// v1.4：AR 门槛，未乘撞墙、未封底。'share'（v1.4）= (logit 0.997 − logit a_R0)/v；'horizon'（v1.3.1 旧式，只作对照）= log10(H_AR/H0)/κ。
export function arThresholdRaw(p, mode = 'share') {
  return mode === 'horizon' ? Math.log10(p.H_AR / p.H0) / p.kappa : (LOGIT_AR - logit(p.aR0)) / p.v;
}

// v1.5：先验的版本。'v1.5'：v ~ 对数正态(1.2; 0.7–2.0)，θ 从 'priorDep' 抽；'v1.4'（旧式开关）：v ~ 对数正态(0.95; 0.58–1.47)，θ = 1。
// arMode 'horizon'（v1.3.1 旧式）时默认取 'v1.4'（v 不进门槛，θ = 1），输出与 v1.3.1 逐位相同。
// v1.6（默认）：先验同 'v1.5'，另开范式轴；'v1.5' 退成旧式开关（不开范式轴，输出与 v1.5.1 逐位相同）。
export const PRIOR_MODELS = ['v1.6', 'v1.5', 'v1.4'];
const V_PRIOR = { 'v1.6': [1.2, 0.7, 2.0], 'v1.5': [1.2, 0.7, 2.0], 'v1.4': [0.95, 0.58, 1.47] };

export function sampleParams(rng, over = {}, arMode = 'share', model = arMode === 'horizon' ? 'v1.4' : 'v1.6') {
  if (!V_PRIOR[model]) throw new Error('sampleParams: 未知的先验版本 ' + model);
  const aux = auxRng(rng);   // v1.3：σ_R 的子流，取自抽这条世界线之前的状态
  const arR = arRng(rng);    // v1.4：v、λ_AL 的子流，同上
  const dep = depRng(rng);   // v1.5：θ 的子流，同上
  const par = model === 'v1.6' ? parRng(rng) : null;   // v1.6：范式轴的子流，同上（入口处、表抽样之前取）
  const [vMed, vLo, vHi] = V_PRIOR[model];
  const z = gauss(rng);
  const p = {
    // 能力与研发反馈
    H0: H0_MEDIAN * Math.pow(10, (z < 0 ? 0.25 : 0.4) * z),   // 起点时间跨度，测量误差上宽下窄（v1.1：90% 区间 23–273 h，上沿与 v1 的 265 h 基本不变）
    kappa: clamp(norm(rng, 0.75, 0.55, 0.95), 0.4, 1.2),      // 有效算力每涨 1 个量级，时间跨度涨多少量级
    H_AR: logn(rng, 20000, 800, 500000),                      // v1.4 起不用，只为随机流对齐（旧式开关 'horizon' 时才是 AR 门槛的 50% 时间跨度，小时）
    v: logn(arR, vMed, vLo, vHi),                             // 研究自动化份额的 logit 每个量级有效算力涨多少（v1.4 起；v1.5 先验 1.2，0.7–2.0；子流第一个抽；依据见 priors.ts）
    stall: rng() < 0.12 ? 1.5 + 1.5 * rng() : 1,              // 12% 的世界线里现有范式撞墙，门槛乘 1.5–3
    dAGI: logn(rng, 0.5, 0.1, 2),                             // 从 AR 到全部认知工作还差多少量级
    dROB: logn(rng, 1.0, 0.2, 3),                             // 从 AGI 到非结构化体力工作还差多少量级
    dASI: 3.0,                                                // ASI 定义为 G_AGI + 3
    gS0: logn(rng, 0.5, 0.3, 0.8),                            // 没有 AI 助力时的软件效率进步，OOM/年
    aL: clamp(norm(rng, 0.4, 0.15, 0.65), 0.05, 0.9),         // 研究投入里人力的指数
    aX: clamp(norm(rng, 0.35, 0.1, 0.6), 0.05, 0.9),          // 研究投入里实验算力的指数
    sigR: logn(aux, 0.8, 0.35, 1.8),                          // v1.3：研究投入里人力与实验算力的替代弹性 σ_R（子流抽；依据见 priors.ts）
    aR0: 0.5 + (0.9 - 0.5) * rng(),                                 // 起点已自动化的研究任务份额（v1.2：0.5–0.9，证据等级降到 C；依据见 priors.ts）
    nu: logn(rng, 1000, 30, 30000),                           // 到 AR 时 AI 研究员数量，相对起点人类研究队伍的倍数
    Smax: clamp(norm(rng, 10, 6, 14), 3, 16),                 // 软件效率的剩余空间，OOM
    // 算力、能效与电力
    gK0: logn(rng, 0.40, 0.28, 0.55),                         // 起点的算力需求增速，OOM/年
    gKinf: logn(rng, 0.15, 0.08, 0.25),                       // 没有自动化反馈时的长期增速，OOM/年
    psiMax: logn(rng, 0.08, 0.035, 0.18),                     // 基线下 AI 装机重置价值占世界年产出的上限（v1，取代 tauK；依据见 priors.ts）
    gEff0: logn(rng, 0.13, 0.08, 0.2),                        // 每瓦算力的进步，OOM/年
    effMax: clamp(norm(rng, 2.5, 1.5, 4), 1, 6),              // 每瓦算力的剩余空间，OOM
    b0: logn(rng, 25, 15, 45),                                // 起点每年能给 AI 新增的 IT 功率，GW/年
    gB: logn(rng, 1.4, 1.2, 1.7),                             // 这个建设速度每年的增长倍数
    // 部署、机器人与经济
    tauDep: logn(rng, 5, 2, 12),                              // 从「能做」到「在用」的部署时滞，年
    Tind: logn(rng, 1.0, 0.25, 3),                            // 体力工作自动化后工业体系的翻倍时间，年
    Tfloor: logn(rng, 0.15, 0.03, 0.5),                       // 这个翻倍时间在 ASI 下的下限，年
    gRob: logn(rng, 2.2, 1.5, 3.5),                           // 闭环前通用机器人年产量的增长倍数
    prod0: logn(rng, 8e4, 4e4, 2e5),                          // 起点通用机器人年产量，台
    sigma: 0.3 + 0.7 * rng(),                                 // 认知产出与体力产出之间的替代弹性
    // 太空
    Tsp: logn(rng, 0.5, 0.1, 2),                              // 太空工业的翻倍时间，年
    // 情景开关
    winter: rng() < 0.25, winterStart: 2027.5 + 3.5 * rng(), winterLen: 2 + rng(),   // 投资寒冬，只在 AR 之前生效
    gov: rng() < 0.15, govLen: 1 + 2 * rng(),                                         // 临近 AR 时的监管减速
    // 观测口径（v1.4，只用于观测加权，不进推演）
    lamAL: logn(arR, 1.5, 0.75, 3.0),                         // AL4+ 份额读数的 logit 斜率 ÷ a_R 的 logit 斜率（子流第二个抽）
    // 部署（v1.5）：认知四类 Bass 形的 θ（'priorDep' 子流；封顶 1；依据见 priors.ts）。旧式开关 'v1.4' 时恒为 1、不抽
    depTheta: model === 'v1.4' ? 1 : Math.min(1, logn(dep, 0.07, 0.02, 0.25)),
  };
  Object.assign(p, over);
  if (over.G_AR === undefined) p.G_AR = Math.max(0.3, arThresholdRaw(p, arMode)) * p.stall;
  p.G_AGI = p.G_AR + p.dAGI;
  p.G_ROB = p.G_AGI + p.dROB;
  p.G_ASI = p.G_AGI + p.dASI;
  p.rhoHist = p.aL * G_L_HIST + p.aX * G_X_HIST;   // 研究投入的历史增速，nat/年
  p.r = (p.gS0 * LN10) / p.rhoHist;                 // 研究回报，由历史校准得出，不是自由参数
  p.explosive = p.r * p.aL;                         // 大于 1：研究自动化后只靠软件就能自我加速
  // v1.6：范式轴（'priorPar' 子流；在表抽样和派生量之后，顺序 R、T_init、到达循环）。over 里已给的键不覆盖（抽样照常发生）
  if (par !== null) {
    const R = logn2(par, ...PARADIGM_R);
    const Tinit = logn2(par, ...PARADIGM_TINIT);
    const sched = [];
    let t = 0;
    for (;;) {
      const u = par();
      t += -Math.log(Math.max(u, 1e-12)) / PARADIGM_LAMBDA;
      if (t >= PAR_SPAN) break;
      const A = logn2(par, ...PARADIGM_A);
      const T = logn2(par, ...PARADIGM_T);
      sched.push(t, A, T);
    }
    if (over.parC === undefined) p.parC = PARADIGM_C;
    if (over.parInitA === undefined) p.parInitA = R * Tinit;
    if (over.parInitT === undefined) p.parInitT = Tinit;
    if (over.parSched === undefined) p.parSched = sched;
  }
  return p;
}

// 先验中位数组成的参考世界线，--trace 用（v1.5：v 1.2、θ 0.07）
export const MEDIAN = {
  H0: 60, kappa: 0.75, H_AR: 20000, v: 1.2, stall: 1, dAGI: 0.5, dROB: 1.0, gS0: 0.5, aL: 0.4, aX: 0.35, sigR: 0.8, aR0: 0.70, nu: 1000, Smax: 10,
  gK0: 0.40, gKinf: 0.15, psiMax: 0.08, gEff0: 0.13, effMax: 2.5, b0: 25, gB: 1.4,
  tauDep: 5, Tind: 1.0, Tfloor: 0.15, gRob: 2.2, prod0: 8e4, sigma: 0.65, Tsp: 0.5, winter: false, gov: false, lamAL: 1.5, depTheta: 0.07,
};
// 旧式开关 'v1.4'（及 'horizon'）的参考世界线：v1.4 的中位（v 0.95、θ = 1）
export const MEDIAN_V14 = { ...MEDIAN, v: 0.95, depTheta: 1 };
// v1.6 的参考世界线：范式轴取约定（没有泊松到达，起点追赶取中位 R·T_init = 0.7 OOM、T_init = 1.0 年）
export const MEDIAN_V16 = { ...MEDIAN, parC: PARADIGM_C, parInitA: PARADIGM_R[0] * PARADIGM_TINIT[0], parInitT: PARADIGM_TINIT[0], parSched: [] };
export const medianFor = (model) => (model === 'v1.4' ? MEDIAN_V14 : model === 'v1.6' ? MEDIAN_V16 : MEDIAN);

// v1.3：|ρ_R| 小于它时按柯布-道格拉斯算（v1.2 的原式，逐位不变）。两式之差约 ρ_R·方差/2，CES 式的舍入误差约 1e-16/ρ_R，
// 两者在 1e-9 附近相当（都约 1e-7）。与 src/data/priors.ts 的 RESEARCH_CES_RHO_EPS 相同。
const RESEARCH_CES_RHO_EPS = 1e-9;

// v1.3：研究速度的自然对数 ln dQ/dt（不含监管减速）。lnL = 研究人力（含 AI 放大）、lnX = 实验算力，都是相对 2027 年初的自然对数。
// 在 2027 年初归一的 CES：两个投入各除以起点值（人力是 m_L0 = 1/(1 − a_R0)，算力是 1），份额 α_L/(α_L+α_X)、α_X/(α_L+α_X)，
// ρ_R = (σ_R − 1)/σ_R：ln R = ln ρ_hist + α_L·ln m_L0 + ((α_L+α_X)/ρ_R)·ln(sh_L·e^{ρ_R(lnL − ln m_L0)} + sh_X·e^{ρ_R·lnX})（log-sum-exp）。
// 起点处与柯布-道格拉斯式相同，所以 ρ_hist 与 r 的历史校准不变。与 src/sim/world.ts 的 researchRateLn 相同。
export function researchRateLn(p, lnL, lnX) {
  const rho = (p.sigR - 1) / p.sigR;
  if (Math.abs(rho) < RESEARCH_CES_RHO_EPS) return Math.log(p.rhoHist) + p.aL * lnL + p.aX * lnX;   // v1.2 原式
  const sumA = p.aL + p.aX, lnmL0 = Math.log(1 / (1 - p.aR0));
  const xL = rho * (lnL - lnmL0), xC = rho * lnX, mx = Math.max(xL, xC);
  const lse = mx + Math.log((p.aL / sumA) * Math.exp(xL - mx) + (p.aX / sumA) * Math.exp(xC - mx));
  return Math.log(p.rhoHist) + p.aL * lnmL0 + (sumA / rho) * lse;
}

// v1.3.1：观测量“研究提速倍数”——同样的人（lnLh）、同样的实验算力（lnC），有 AI 助力（研究人力放大 mL）的研究速度 ÷ 没有 AI 助力的：
// exp(researchRateLn(p, lnLh + ln mL, lnC) − researchRateLn(p, lnLh, lnC))；监管减速两边相同，约掉。
// |ρ_R| < RESEARCH_CES_RHO_EPS（researchRateLn 按柯布-道格拉斯算）时两式之差就是 α_L·ln mL，直接写成 v1.3 的 mL^α_L（逐位不变）。
// 与 src/sim/world.ts 的 researchSpeedup 相同；所有用到这个读数的地方都调它。
export function researchSpeedup(p, lnLh, mL, lnC) {
  if (Math.abs((p.sigR - 1) / p.sigR) < RESEARCH_CES_RHO_EPS) return Math.pow(mL, p.aL);   // 柯布-道格拉斯：m_L^α_L
  return Math.exp(researchRateLn(p, lnLh + Math.log(mL), lnC) - researchRateLn(p, lnLh, lnC));
}

export function run(p, opts = {}) {
  const rec = opts.record ? [] : null;
  let k = 0, t = T0;    // 整数周数 k，t = T0 + k/52（v1）
  let lnC = 0;          // 物理算力（电力 × 能效）
  let lnP = 0;          // AI 用电（IT 功率）
  let eff = 0;          // 每瓦算力累计进步，OOM
  let lnB = Math.log(p.b0 / P0_GW);   // 每年可新增的 AI 功率，相对 P0
  let lnQ = 0;          // 累计研究投入
  let lnLh = 0;         // 人类研究人力
  let lnY = 0, lnYa = 0;              // GWP，以及其中已被经济吸收的 AI 增量
  const aHat = CATS.map((c) => c.done0);   // 各类工作已实现的自动化份额
  let prod = p.prod0, nRob = 1.5 * p.prod0;
  let lnPspace = null;  // 太空功率，相对 1 GW
  let govUntil = null, spaceStart = null;
  let weeks = 0, capWeeks = 0;
  const ms = {};
  const SmaxLn = p.Smax * LN10;
  const logitA0 = logit(p.aR0), logitA1 = logit(0.997);
  const mL0 = 1 / (1 - p.aR0);
  let gYsm = 0.03, lnMult0 = null, lnRep = 0;
  const theta = p.depTheta === undefined ? 1 : p.depTheta;   // v1.5：认知四类部署的 Bass 参数（缺省 1 = v1.4）
  const mark = (k) => { if (ms[k] === undefined) ms[k] = t; };

  while (t < T_END) {
    const lnS = SmaxLn * (1 - Math.exp(-(p.r * lnQ) / SmaxLn));
    let G = (lnC + lnS) / LN10;
    // v1.6 范式轴：G ← c·(G_CS + Π)。参数缺省时不走（v1.5.1 逐位不变）。原型只有 2027 起点，恒含起点追赶；偏移相对 T0。
    if (p.parC !== undefined) {
      let pi = 0;
      const age = t - T0;
      if (p.parInitT > 0 && age > 0) pi += p.parInitA * Math.min(1, age / p.parInitT);
      const sched = p.parSched;
      if (sched !== undefined) {
        for (let i = 0; i < sched.length; i += 3) {
          const x = age - sched[i];
          if (x <= 0) break;  // 偏移升序
          pi += sched[i + 1] * Math.min(1, x / sched[i + 2]);
        }
      }
      G = p.parC * (G + pi);
    }

    // ---- 研究自动化与研究投入
    const aR = sig(logitA0 + (logitA1 - logitA0) * (G / p.G_AR));
    const amdahl = G < p.G_AR ? 1 / (1 - aR) : 333 * Math.pow(10, 3 * (G - p.G_AR));
    const supply = 1 + (p.nu * Math.pow(10, Math.max(0, G - p.G_AR))) / Math.exp(lnLh);   // v1：AR 之前取 AR 时的供给
    const mL = Math.min(amdahl, Math.max(supply, mL0));
    const lnL = lnLh + Math.log(mL);                    // 起点的研究速度 = 历史速度 × 当前的 AI 助力
    let slow = 1;
    if (p.gov && govUntil === null && G >= p.G_AR - 0.5) govUntil = t + p.govLen;
    if (govUntil !== null && t < govUntil) slow = 0.5;
    const inWinter = p.winter && t >= p.winterStart && t < p.winterStart + p.winterLen && ms.AR === undefined;
    const lnR = researchRateLn(p, lnL, lnC) + Math.log(slow);   // v1.3：CES（σ_R = 1 时逐位等于 v1.2 的 ln ρ_hist + α_L·lnL + α_X·lnC + ln slow）
    const dlnQ = Math.exp(lnR - lnQ) * DT;

    // ---- 六类工作的自动化
    const cover = Math.min(1, (nRob * 2.5) / 2.2e9);   // 一台机器人顶 2.5 个人，全球体力劳动者约 22 亿
    let aCog = 0, wCog = 0, aPhys = 0, wPhys = 0, lnXc = 0, lnXp = 0;
    const speed = 1 + 2 * sig(2 * (G - p.G_AGI));      // AGI 之后部署最多快到 3 倍
    for (let j = 0; j < CATS.length; j++) {
      const c = CATS[j];
      const Gj = Math.max(0.3, (c.phys ? p.G_ROB : p.G_AGI) + c.off);
      const l0 = logit(c.can0);
      let target = sig(l0 + (LOGIT95 - l0) * (G / Gj));   // 从今天能做的份额出发，到门槛处达到 95%
      if (c.phys) target = Math.min(target, Math.max(cover, 0.02));
      const tau = (p.tauDep * c.lag) / speed;
      // v1.5：部署候选 A。Bass 形 dâ/dt = [θ + (1 − θ)·min(1, â/c)]·(c − â)/τ，只用于 bass 为真的认知四类；θ = 1 或体力两类走 v1.4 的原式
      // （逐位不变）。x = â/c 在 c = 0 时取 1（与实验副本相同）。运算顺序与实验副本 experiment_code/world_v1.mjs 相同。
      let next;
      if (theta === 1 || !c.bass) next = Math.min(0.98, aHat[j] + ((target - aHat[j]) / tau) * DT);
      else { const x = target > 0 ? Math.min(1, aHat[j] / target) : 1; next = Math.min(0.98, aHat[j] + ((target - aHat[j]) / tau) * (theta + (1 - theta) * x) * DT); }
      if (next > aHat[j]) aHat[j] = next;
      if (aHat[j] >= 0.5 && ms['C' + j] === undefined) ms['C' + j] = t;
      if (c.phys) { lnXp -= c.w * Math.log(1 - aHat[j]); aPhys += c.w * aHat[j]; wPhys += c.w; }
      else { lnXc -= c.w * Math.log(1 - aHat[j]); aCog += c.w * aHat[j]; wCog += c.w; }
    }
    aCog /= wCog; aPhys /= wPhys; lnXc /= wCog; lnXp /= wPhys;
    const rho = (p.sigma - 1) / p.sigma;
    const lnMult = Math.abs(rho) < 1e-6 ? wCog * lnXc + wPhys * lnXp
      : Math.log(wCog * Math.exp(rho * lnXc) + wPhys * Math.exp(rho * lnXp)) / rho;

    // ---- 机器人
    const capStruct = sig(2.0 * (G - (p.G_ROB - 1.0) + 1.5));
    const capUnstr = sig(2.0 * (G - p.G_ROB + 1.5));
    const TindEff = Math.max(p.Tfloor, p.Tind / (1 + 0.5 * Math.max(0, G - p.G_ROB)));
    const closed = capUnstr > 0.9 && G >= p.G_AGI;     // 机器人能造机器人，工业闭环
    let gRobNow = Math.log(p.gRob) * clamp(4 * capStruct, 0.25, 1);
    if (closed) gRobNow = Math.max(gRobNow, LN2 / TindEff);
    gRobNow *= Math.max(0, 1 - nRob / 4e9);
    if (inWinter) gRobNow *= 0.3;
    prod *= Math.exp(gRobNow * DT);
    nRob += (prod - nRob / 10) * DT;

    // ---- 算力：先算需求侧增速，再拆成能效和电力，电力受建设速度约束
    const psi = PSI0 * Math.exp(lnP - lnY);           // v1：AI 装机重置价值 / 世界年产出
    const head = p.psiMax > PSI0 ? clamp((p.psiMax - psi) / (p.psiMax - PSI0), 0, 1) : 0;   // 离饱和还剩多少
    let gC = LN10 * (p.gKinf + (p.gK0 - p.gKinf) * head);
    if (inWinter) gC = LN10 * p.gKinf * 0.5;
    gC += LN10 * 0.3 * aCog;                           // AI 收入和 AI 设计的芯片抬高投资
    gC = Math.min(gC, LN10 * 0.6);                     // 晶圆厂扩产的上限，机器人闭环前有效
    const gInd = (LN2 / TindEff) * aPhys * (closed ? 1 : 0.3);
    gC = (gC + gInd) * slow;
    const gEff = eff < p.effMax ? LN10 * p.gEff0 * (1 + aCog) * slow : 0;
    let gP = Math.max(0, gC - gEff);
    if (!opts.noPowerCap) {
      const gPmax = lnP >= LN_P_EARTH ? 0 : Math.exp(lnB - lnP);
      if (gP > gPmax) { gP = gPmax; if (ms.ASI === undefined) capWeeks++; }
    }
    if (ms.ASI === undefined) weeks++;
    const gB = (inWinter ? 0 : Math.log(p.gB)) + gInd;

    // ---- GWP：潜在增量经过一段吸收时滞才进入产出
    if (lnMult0 === null) lnMult0 = lnMult;
    // v1.3.1：工业复制按能源封顶——对水平量的逻辑斯蒂（在对数里写），上限 = (地面上限 + 当时的太空功率) / 起点全球一次能源使用。
    // 太空功率取上一步太空段更新后的值（太空扩张开始前为 0）。只封复制这一项；没闭环时这一项本来就是 0，不必算。
    // opts.noEnergyCap：不封顶（room = 1，乘 1 精确，世界线与 v1.3 逐位相同）。
    let room = 1;
    if (closed && !opts.noEnergyCap) {
      const lnRepMax = Math.log((P_EARTH_W + (lnPspace === null ? 0 : 1e9 * Math.exp(lnPspace))) / E_WORLD0_W);
      room = Math.max(0, 1 - Math.exp(lnRep - lnRepMax));
    }
    lnRep += (LN2 / TindEff) * aHat[4] * aHat[5] * (closed ? 1 : 0) * room * DT;
    const tauAbs = p.tauDep / (1 + 2 * sig(2 * (G - p.G_ASI)));   // ASI 之后经济调整最多快到 3 倍
    lnYa += (((lnMult - lnMult0) + lnRep - lnYa) / tauAbs) * DT;
    const lnYnew = 0.03 * (t - T0) + lnYa;
    gYsm += ((lnYnew - lnY) / DT - gYsm) * DT;         // 一年平滑

    // ---- 里程碑
    if (ms.A2027 === undefined) ms.A2027 = aCog;   // v1.5：第一步（2027.0）更新后的认知类在用份额（部署增速检验用；与实验副本同一口径）
    if (ms.G2028 === undefined && t >= 2028) { ms.G2028 = G; ms.S2028 = lnS / LN10; ms.P2028 = P0_GW * Math.exp(lnP); ms.A2028 = aCog; }
    if (ms.G2029 === undefined && t >= 2029) { ms.G2029 = G; ms.S2029 = lnS / LN10; }
    if (ms.P2030 === undefined && t >= 2030) { ms.P2030 = P0_GW * Math.exp(lnP); ms.A2030 = aCog; }
    if (ms.P2035 === undefined && t >= 2035) { ms.P2035 = P0_GW * Math.exp(lnP); ms.A2035 = aCog; }
    if (G >= p.G_AR) mark('AR');
    if (G >= p.G_AGI) mark('AGI');
    if (G >= p.G_ROB) mark('ROB');
    if (G >= p.G_ASI) { if (ms.ASI === undefined) ms.capShare = capWeeks / Math.max(1, weeks); mark('ASI'); }
    if (aHat[0] >= 0.5) mark('ROUTINE50');
    if (aCog >= 0.5) mark('COG50');
    if (aCog >= 0.9) mark('COG90');
    if (aPhys >= 0.5) mark('PHYS50');
    if (gYsm >= 0.1) mark('GWP10');
    if (gYsm >= 0.3) mark('GWP30');
    if (ms.AR !== undefined && ms.mAR === undefined) ms.mAR = researchSpeedup(p, lnLh, mL, lnC);   // v1.3.1：CES 口径
    if (nRob >= 1e9) mark('ROBOT1B');
    if (P0_GW * Math.exp(lnP) >= 1000) mark('P1TW');
    if (lnP >= LN_P_EARTH) mark('PEARTH');
    // 太空扩张：需要 ASI 加上一半体力工作自动化，再用 3 年铺开
    if (spaceStart === null && ms.ASI !== undefined && aPhys >= 0.5) spaceStart = t + 3;
    if (spaceStart !== null && t >= spaceStart) {
      if (lnPspace === null) lnPspace = 0;
      lnPspace += (LN2 / Math.max(p.Tsp, p.Tfloor)) * DT;
      if (lnPspace >= Math.log(1e16 / 1e9)) mark('K1');
      if (lnPspace >= Math.log(1e26 / 1e9)) mark('K2');
    }
    if (rec && Math.abs(t - Math.round(t)) < DT / 2) {
      rec.push({ t: Math.round(t), G: +G.toFixed(2), S: +(lnS / LN10).toFixed(2), C: +(lnC / LN10).toFixed(2), P_GW: +(P0_GW * Math.exp(lnP)).toPrecision(3),
        H_h: +(p.H0 * Math.pow(10, p.kappa * G)).toPrecision(3), aR: +aR.toFixed(3), aCog: +aCog.toFixed(2), aPhys: +aPhys.toFixed(2), gY: +gYsm.toFixed(3), nRob: +nRob.toPrecision(2) });
    }

    // ---- 积分
    lnQ += dlnQ;
    eff += (gEff / LN10) * DT;
    lnP += gP * DT;
    lnC += (gEff + gP) * DT;
    lnB += gB * DT;
    lnLh += (inWinter ? 0 : 0.2 * Math.pow(0.5, (t - T0) / 5)) * DT;
    lnY = lnYnew;
    k++;
    t = T0 + k / STEPS_PER_YEAR;
    if (ms.K2 !== undefined) break;
  }
  return { ms, rec };
}

// ---------- 统计工具
export function pct(arr, q) {
  const a = arr.slice().sort((x, y) => x - y);
  if (!a.length) return NaN;
  const i = (a.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return a[lo] + (a[hi] - a[lo]) * (i - lo);
}
// 中位数，未到达记作 +∞（v1，路标分组表用）：线性插值，上端是 +∞ 时结果是 +∞。
export function medianInf(arr) {
  const a = arr.slice().sort((x, y) => x - y);
  if (!a.length) return NaN;
  const i = (a.length - 1) * 0.5, lo = Math.floor(i), hi = Math.ceil(i);
  if (lo === hi || a[lo] === a[hi]) return a[lo];
  if (a[hi] === Infinity) return Infinity;
  return a[lo] + (a[hi] - a[lo]) * (i - lo);
}
function spearman(x, y) {
  const rank = (v) => { const idx = v.map((_, i) => i).sort((a, b) => v[a] - v[b]); const r = new Array(v.length); idx.forEach((k, i) => (r[k] = i)); return r; };
  const rx = rank(x), ry = rank(y), n = x.length, m = (n - 1) / 2;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { sxy += (rx[i] - m) * (ry[i] - m); sxx += (rx[i] - m) ** 2; syy += (ry[i] - m) ** 2; }
  return sxy / Math.sqrt(sxx * syy);
}

// ---------- 命令行
if (process.argv[1] && process.argv[1].endsWith('world_v1.mjs')) {
  const args = process.argv.slice(2);
  const flag = (name) => { const i = args.indexOf(name); return i < 0 ? null : (args[i + 1] ?? true); };
  const pos = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && (args[i - 1] === '--json' || args[i - 1] === '--ar-threshold' || args[i - 1] === '--model')));
  const N = +(pos[0] || 5000), seed = +(pos[1] || 20270101);
  const noEnergyCap = args.includes('--no-energy-cap');   // v1.3.1 对照：所有 run() 都不按能源封顶工业复制（输出与 v1.3 相同，只有研究提速两行不同）
  // v1.4 对照：--ar-threshold horizon 时 AR 门槛用 v1.3.1 的旧式，条件推演与敏感度清单也换回 v1.3.1 的（输出与 v1.3.1 逐位相同）
  const arMode = flag('--ar-threshold') === 'horizon' ? 'horizon' : 'share';
  const legacy = arMode === 'horizon';
  // v1.5 对照：--model v1.4 时用 v1.4 的先验（v 0.95，0.58–1.47；θ = 1），条件推演与敏感度清单也换回 v1.4 的（输出与 v1.4 逐位相同）。
  // --ar-threshold horizon 时先验自动取 v1.4 那套。v1.6 对照：--model v1.5 不开范式轴（输出与 v1.5.1 逐位相同），清单同 v1.6。
  const modelFlag = flag('--model');
  if (modelFlag !== null && !PRIOR_MODELS.includes(modelFlag)) throw new Error('--model 只认 ' + PRIOR_MODELS.join(' / '));
  const model = legacy ? 'v1.4' : (modelFlag ?? 'v1.6');
  const v14 = !legacy && model === 'v1.4';

  if (flag('--trace')) {
    const { ms, rec } = run(sampleParams(mulberry32(1), medianFor(model), arMode, model), { record: true, noEnergyCap });
    console.log('参考世界线（全部先验取中位数）');
    console.table(rec.filter((r) => r.t <= 2045));
    console.log(Object.fromEntries(Object.entries(ms).filter(([k]) => /^[A-Z]+\d*[A-Z]*$/.test(k) && !/^[GSPA]20/.test(k)).map(([k, v]) => [k, +v.toFixed(1)])));
    process.exit(0);
  }

  const rng = mulberry32(seed);
  const runs = [];
  for (let i = 0; i < N; i++) { const p = sampleParams(rng, {}, arMode, model); runs.push({ p, ms: run(p, { noEnergyCap }).ms }); }
  const date = (r, k) => (r.ms[k] === undefined ? T_END + 1 : r.ms[k]);
  const keys = ['AR', 'AGI', 'ROUTINE50', 'COG50', 'COG90', 'ROB', 'ASI', 'GWP10', 'GWP30', 'ROBOT1B', 'PHYS50', 'P1TW', 'K1', 'K2', 'C0', 'C1', 'C2', 'C3', 'C4', 'C5'];
  const out = { N, seed, milestones: {}, byYear: {} };
  console.log(`N=${N} seed=${seed}`);
  console.log('milestone   p10     p25     p50     p75     p90   | reached');
  for (const k of keys) {
    const v = runs.map((r) => date(r, k));
    const qs = [0.1, 0.25, 0.5, 0.75, 0.9].map((q) => pct(v, q));
    const reached = v.filter((x) => x <= T_END).length / N;
    out.milestones[k] = { p10: +qs[0].toFixed(1), p25: +qs[1].toFixed(1), p50: +qs[2].toFixed(1), p75: +qs[3].toFixed(1), p90: +qs[4].toFixed(1), reached: +reached.toFixed(3) };
    console.log(k.padEnd(10), qs.map((x) => x.toFixed(1).padStart(7)).join(' '), ' |', (reached * 100).toFixed(0) + '%');
  }
  const years = [2027, 2028, 2029, 2030, 2032, 2035, 2040, 2050];
  console.log('\nP(到该年年底):', years.join('   '));
  for (const k of ['AR', 'AGI', 'ROUTINE50', 'COG50', 'COG90', 'ASI', 'GWP10', 'GWP30', 'PHYS50', 'P1TW']) {
    const v = runs.map((r) => date(r, k));
    out.byYear[k] = Object.fromEntries(years.map((y) => [y, +(v.filter((x) => x < y + 1).length / N).toFixed(3)]));
    console.log(k.padEnd(10), years.map((y) => ((v.filter((x) => x < y + 1).length / N) * 100).toFixed(0).padStart(5) + '%').join(' '));
  }

  // 起飞速度
  const both = runs.filter((r) => r.ms.AR !== undefined && r.ms.ASI !== undefined);
  const q3 = (v) => [0.1, 0.5, 0.9].map((q) => pct(v, q).toFixed(1)).join(' / ');
  console.log('\nAR → ASI 间隔（年）p10/p50/p90:', q3(both.map((r) => r.ms.ASI - r.ms.AR)));
  console.log('  r·aL > 1:', q3(both.filter((r) => r.p.explosive > 1).map((r) => r.ms.ASI - r.ms.AR)), '   r·aL ≤ 1:', q3(both.filter((r) => r.p.explosive <= 1).map((r) => r.ms.ASI - r.ms.AR)));
  console.log('AGI → COG50 间隔（年）p10/p50/p90:', q3(runs.filter((r) => r.ms.AGI && r.ms.COG50).map((r) => r.ms.COG50 - r.ms.AGI)));
  console.log('r·aL > 1 的世界线占比: %s%%', ((runs.filter((r) => r.p.explosive > 1).length / N) * 100).toFixed(0));
  console.log('r p10/p50/p90:', q3(runs.map((r) => r.p.r)), '  G_AR:', q3(runs.map((r) => r.p.G_AR)), '  AR 时研究提速倍数:', q3(runs.filter((r) => r.ms.mAR).map((r) => r.ms.mAR)));
  // v1.3.1：CES 口径（researchSpeedup）；起点 lnLh = 0、lnC = 0、m_L = m_L0 = 1/(1 − a_R0)
  console.log('起点软件研究提速倍数 p10/p50/p90:', [0.1, 0.5, 0.9].map((q) => pct(runs.map((r) => researchSpeedup(r.p, 0, 1 / (1 - r.p.aR0), 0)), q).toFixed(2)).join(' / '));
  // v1.5：部署增速检验——2027 年内认知类在用份额的增量（2028.0 的值 − 2027.0 第一步的值），百分点；θ 的实现分位（只打印，JSON 不变）
  console.log('2027 年认知在用份额增量（百分点）p10/p50/p90:', [0.1, 0.5, 0.9].map((q) => pct(runs.map((r) => 100 * (r.ms.A2028 - r.ms.A2027)), q).toFixed(2)).join(' / '),
    '  θ p10/p50/p90:', [0.1, 0.5, 0.9].map((q) => pct(runs.map((r) => r.p.depTheta), q).toFixed(3)).join(' / '));

  // 路标：按 AR 年份分组，看 2027、2028 年底能观测到什么
  const hz = (r, k) => r.p.H0 * Math.pow(10, r.p.kappa * r.ms[k]);
  const dbl = (r) => (365 * Math.log10(2)) / (r.p.kappa * r.ms.G2028);   // 2027 年内时间跨度的翻倍天数
  const groups = [['全部', () => true], ['AR ≤ 2029', (r) => date(r, 'AR') < 2030], ['AR 2030–2032', (r) => date(r, 'AR') >= 2030 && date(r, 'AR') < 2033], ['AR ≥ 2033', (r) => date(r, 'AR') >= 2033]];
  out.signposts = {};
  console.log('\n路标（p25 / p50 / p75）');
  for (const [name, f] of groups) {
    const sub = runs.filter(f);
    const tri = (fn, d = 0) => [0.25, 0.5, 0.75].map((q) => +pct(sub.map(fn), q).toFixed(d));
    const row = { share: +(sub.length / N).toFixed(3), dblDays2027: tri(dbl), h2027: tri((r) => hz(r, 'G2028')), h2028: tri((r) => hz(r, 'G2029')), softOOM2027: tri((r) => r.ms.S2028, 2), power2028: tri((r) => r.ms.P2028), power2030: tri((r) => r.ms.P2030), cog2028: tri((r) => r.ms.A2028, 3), cog2030: tri((r) => r.ms.A2030, 2) };
    out.signposts[name] = row;
    console.log(`  [${name}，${(row.share * 100).toFixed(0)}%] 2027 年翻倍天数 ${row.dblDays2027.join(' / ')}；2027 年底跨度 ${row.h2027.join(' / ')} h；2028 年底 ${row.h2028.join(' / ')} h；2027 年软件进步 ${row.softOOM2027.join(' / ')} OOM；2028 年初 AI 用电 ${row.power2028.join(' / ')} GW；2030 年初 ${row.power2030.join(' / ')} GW；认知已替代份额 2028 年初 ${row.cog2028.join(' / ')}，2030 年初 ${row.cog2030.join(' / ')}`);
  }

  // 路标分组表（v1）：按 2027 年的读数分组 → 占世界线 / AR 在 2030 年前的概率 / AR 中位 / COG50 中位（未到达记作 +∞）
  const dateInf = (r, k) => (r.ms[k] === undefined ? Infinity : r.ms[k]);
  const tableGroups = [
    ['先验，不看读数', () => true],
    ['翻倍时间短于 120 天', (r) => dbl(r) < 120],
    ['翻倍时间 120–160 天', (r) => dbl(r) >= 120 && dbl(r) <= 160],
    ['翻倍时间长于 160 天', (r) => dbl(r) > 160],
    ['年底时间跨度超过 1,200 h', (r) => hz(r, 'G2028') > 1200],   // v1.1：门槛随起点中位（40 → 60 h）同比例上移，仍是起点的 20 倍
    ['年底时间跨度不到 225 h', (r) => hz(r, 'G2028') < 225],      // 起点的 3.75 倍
  ];
  out.signpostTable = {};
  console.log('\n路标分组表（2027 年的读数 → 占世界线 / AR 在 2030 年前的概率 / AR 中位 / COG50 中位）');
  for (const [name, f] of tableGroups) {
    const sub = runs.filter(f);
    const share = sub.length / N, pAR = sub.filter((r) => dateInf(r, 'AR') < 2030).length / sub.length;
    const arMed = medianInf(sub.map((r) => dateInf(r, 'AR'))), cogMed = medianInf(sub.map((r) => dateInf(r, 'COG50')));
    const yr = (x) => (x === Infinity ? null : +x.toFixed(3));
    out.signpostTable[name] = { share: +share.toFixed(4), pARbefore2030: +pAR.toFixed(4), arMedian: yr(arMed), cog50Median: yr(cogMed) };
    const ys = (x) => (x === Infinity ? '之后' : x.toFixed(2));
    console.log(`  ${name}：占 ${(share * 100).toFixed(1)}%；AR<2030 ${(pAR * 100).toFixed(1)}%；AR 中位 ${ys(arMed)}；COG50 中位 ${ys(cogMed)}`);
  }

  // 电力约束
  const capShare = runs.filter((r) => r.ms.capShare !== undefined).map((r) => r.ms.capShare);
  console.log('\nASI 之前电力约束生效的时间占比 p25/p50/p75: %s；占比超过一半的世界线: %s%%', [0.25, 0.5, 0.75].map((q) => pct(capShare, q).toFixed(2)).join(' / '), ((capShare.filter((x) => x > 0.5).length / N) * 100).toFixed(0));
  const M = Math.min(N, 2000), dAR = [], dASI = [];
  for (let i = 0; i < M; i++) { const m2 = run(runs[i].p, { noPowerCap: true, noEnergyCap }).ms; if (m2.AR && runs[i].ms.AR) dAR.push(runs[i].ms.AR - m2.AR); if (m2.ASI && runs[i].ms.ASI) dASI.push(runs[i].ms.ASI - m2.ASI); }
  console.log('电力约束造成的推迟（年，前 %d 条）AR p50/p90: %s / %s；ASI p50/p90: %s / %s', M, pct(dAR, 0.5).toFixed(2), pct(dAR, 0.9).toFixed(2), pct(dASI, 0.5).toFixed(2), pct(dASI, 0.9).toFixed(2));
  console.log('AI 用电 2030 年初 p10/p50/p90: %s GW；2035 年初: %s GW', q3(runs.map((r) => r.ms.P2030)), q3(runs.map((r) => r.ms.P2035)));
  out.power = { capShareMedian: +pct(capShare, 0.5).toFixed(2), delayASI: [+pct(dASI, 0.5).toFixed(2), +pct(dASI, 0.9).toFixed(2)] };

  // 条件推演：固定一个假设，其余照常抽样
  out.conditional = {};
  console.log('\n条件推演的中位数（各 1500 条）      AR      AGI     COG50   ASI');
  // v1.4：门槛三行换成 v（高 → AR 早）；旧式开关时用 v1.3.1 的 H_AR 三行。
  // v1.5：v 三行换成新先验的 0.8 / 1.2 / 2.0（约 p10、中位、p95），加一行 θ = 1（认知四类部署照 v1.4 的一阶追赶）；--model v1.4 时用 v1.4 的五行。
  const cases = legacy
    ? [['H_AR = 2,000 h', { H_AR: 2000 }], ['H_AR = 20,000 h', { H_AR: 20000 }], ['H_AR = 200,000 h', { H_AR: 200000 }], ['不设撞墙情景', { stall: 1 }], ['不设寒冬与监管', { winter: false, gov: false }]]
    : v14
      ? [['v = 0.6', { v: 0.6 }], ['v = 0.95', { v: 0.95 }], ['v = 1.5', { v: 1.5 }], ['不设撞墙情景', { stall: 1 }], ['不设寒冬与监管', { winter: false, gov: false }]]
      : [['v = 0.8', { v: 0.8 }], ['v = 1.2', { v: 1.2 }], ['v = 2.0', { v: 2.0 }], ['θ = 1（部署照 v1.4）', { depTheta: 1 }], ['不设撞墙情景', { stall: 1 }], ['不设寒冬与监管', { winter: false, gov: false }]];
  for (const [name, over] of cases) {
    const r2 = mulberry32(seed + 1), sub = [];
    for (let i = 0; i < 1500; i++) sub.push(run(sampleParams(r2, over, arMode, model), { noEnergyCap }).ms);
    const med = (k) => +pct(sub.map((m) => (m[k] === undefined ? T_END + 1 : m[k])), 0.5).toFixed(1);
    out.conditional[name] = { AR: med('AR'), AGI: med('AGI'), COG50: med('COG50'), ASI: med('ASI') };
    console.log(name.padEnd(28), Object.values(out.conditional[name]).map((x) => String(x).padStart(7)).join(' '));
  }

  // 敏感度
  const rankCorr = (target, names) => names.map((k) => [k, spearman(runs.map((r) => (typeof r.p[k] === 'boolean' ? +r.p[k] : r.p[k])), runs.map((r) => date(r, target)))]).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  out.sensitivity = {};
  // v1.4：H_AR 换成 v；a_R0 直接进 G_AR，加进 COG50、ASI、PHYS50 三组（AR 组本来就有）。旧式开关时用 v1.3.1 的清单。
  // v1.5：加 ROUTINE50、COG90 两组（清单同 COG50），θ（depTheta）进 ROUTINE50、COG50、COG90 三组；--model v1.4 时用 v1.4 的四组。
  const COG_SENS = ['v', 'aR0', 'kappa', 'dAGI', 'tauDep', 'depTheta', 'gS0', 'gK0', 'aL', 'sigR', 'stall'];
  const sensSets = legacy
    ? [['AR', ['H_AR', 'kappa', 'H0', 'stall', 'gS0', 'gK0', 'gKinf', 'psiMax', 'aL', 'aX', 'sigR', 'aR0', 'nu', 'winter', 'gov', 'b0', 'gB']], ['COG50', ['H_AR', 'kappa', 'dAGI', 'tauDep', 'gS0', 'gK0', 'aL', 'sigR', 'stall']], ['ASI', ['H_AR', 'kappa', 'gS0', 'aL', 'aX', 'sigR', 'Smax', 'b0', 'gB', 'gEff0', 'effMax', 'stall']], ['PHYS50', ['H_AR', 'dROB', 'tauDep', 'gRob', 'prod0', 'Tind', 'kappa']]]
    : v14
      ? [['AR', ['v', 'kappa', 'H0', 'stall', 'gS0', 'gK0', 'gKinf', 'psiMax', 'aL', 'aX', 'sigR', 'aR0', 'nu', 'winter', 'gov', 'b0', 'gB']], ['COG50', ['v', 'aR0', 'kappa', 'dAGI', 'tauDep', 'gS0', 'gK0', 'aL', 'sigR', 'stall']], ['ASI', ['v', 'aR0', 'kappa', 'gS0', 'aL', 'aX', 'sigR', 'Smax', 'b0', 'gB', 'gEff0', 'effMax', 'stall']], ['PHYS50', ['v', 'aR0', 'dROB', 'tauDep', 'gRob', 'prod0', 'Tind', 'kappa']]]
      : [['AR', ['v', 'kappa', 'H0', 'stall', 'gS0', 'gK0', 'gKinf', 'psiMax', 'aL', 'aX', 'sigR', 'aR0', 'nu', 'winter', 'gov', 'b0', 'gB']], ['ROUTINE50', COG_SENS], ['COG50', COG_SENS], ['COG90', COG_SENS], ['ASI', ['v', 'aR0', 'kappa', 'gS0', 'aL', 'aX', 'sigR', 'Smax', 'b0', 'gB', 'gEff0', 'effMax', 'stall']], ['PHYS50', ['v', 'aR0', 'dROB', 'tauDep', 'gRob', 'prod0', 'Tind', 'kappa']]];
  for (const [target, names] of sensSets) {
    const s = rankCorr(target, names);
    out.sensitivity[target] = Object.fromEntries(s.map(([k, v]) => [k, +v.toFixed(2)]));
    console.log(`\n与 ${target} 日期的 Spearman 秩相关: ` + s.slice(0, 8).map(([k, v]) => `${k} ${v.toFixed(2)}`).join('  '));
  }
  const jsonPath = flag('--json');
  if (typeof jsonPath === 'string') { const fs = await import('node:fs'); fs.writeFileSync(jsonPath, JSON.stringify(out, null, 1)); console.log('\n已写出 ' + jsonPath); }
}
