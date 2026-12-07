// policy.ts — 默认策略：纯函数 (state) → Action[]。推演模式、离线推进和自动玩家共用（PLAN「技术方案」）。
//
// tick.advance 在每 POLICY_INTERVAL_DAYS 天和每次有待决决策时调用策略，把返回的行动依次 applyAction，
// 成功的记进回放日志。策略只能读状态，不能改（返回行动，由 advance 应用）。
//
// 【它是谁】一个“合理的普通玩家”，不是最优解：只看界面上看得到的数（不读 world.params、项目的 slip / trueDays、
// 并网的 gridReadyDay、合并的 reviewEndDay、Grok 的 releaseBonusOOM），按公开计划推进阶段一，并且优先补当前瓶颈。
// 阈值都在 balance.ts 的「策略与节奏（第二波）」小节（POLICY_*）。
//
// 【每次被询问时做的事】（顺序即优先级；每样只在状态和目标不一致时才发行动，避免空转）
//  1. 回答待决决策（answerFor，理由写在每个分支的注释里）；不认识的决策选默认选项。
//  2. 发射计划：年飞行目标 = 发射台能力上限（实际飞行只跟着目标走，不会自己涨）；有卫星产线以后运力优先给算力卫星
//     （装不满的余量自动给 Starlink，所以 Starlink 只吃剩下的运力）。
//  3. 卫星：质量配比调到三项（发电、散热、芯片）正好配平的最优点（单星约束）；年产目标跟到产线能力。
//  4. 项目：复飞、加注在钱不紧时开加急档（关键路径）；卫星产线按“门槛还差多少颗 ÷ 计划期”扩产；
//     发射台按“产线年产量需要多少次飞行”加；地面机房在钱、电、芯片都不卡时扩（自建电源）；芯片卡住时立 Terafab。
//  5. 芯片：订单 = 配额（芯片卡、钱不紧时加到超配额上限；阶段二起按净需求 = 需求 − Terafab 产出，见 chipOrders）；地面与在轨的份额
//     按各自的需求分；电力卡住时地面不再要芯片。
//  6. 资金：份额按各线需求重设；现金少而钱紧时先发债、借不到再增发。董事会的松紧档见 answerFor。
//  钱富余（资金利用率 < POLICY_CASH_RICH_UTIL 且现金超过 POLICY_CASH_RICH_DAYS 天的日预算）时，把钱花在关键路径上：
//  产线计划期缩到 POLICY_SAT_PLAN_YEARS_RICH，机房和发射台各多开 POLICY_RICH_EXTRA_CONCURRENT 个并行项目。
//  “钱紧”看的是资金压力的利用率（各投资线想花的 / 日预算，economy.ts），不是 想花 / 花到。
//
// 【不做的事】不做公开承诺（项目节点只在关键项目上选“加急”）；阶段一不调算力三分（开局的服务 / 训练各半；阶段二起见 computeAlloc）；
// 不设经营单元目标；不做关联交易（合并前两家各花各的）。
//
// 【M3：按业务域拆分】日常操作（上面第 2–5 项）拆成几段，每段属于一个业务域（oversight.DELEGATION_DOMAINS）：
//   launchOps    发射排程     launchPlan   第 2 项的发射计划
//   production   生产配置     satellites   第 3 项的质量配比与年产目标；chipOrders 第 5 项的芯片订单与份额
//   buildout     扩建立项     buildout     第 4 项的立项与资金档
//   computeAlloc 算力分配     computeAlloc 阶段一返回空（开局服务 / 训练各半，这个域阶段一也不开放委托）；阶段二起按出租、服务、
//                                          训练的边际价值调三分（M4-F，见该函数）
//   autoResearch 自动研究     autoResearch 按当前瓶颈和阶段门槛排研究队列（至多发一个 setResearchQueue，见下）
// ROUTINE 按 M2 默认策略原来的顺序列出这几段（发射计划 → 卫星 → 立项 → 芯片 → 算力分配 → 自动研究）。
// - defaultPolicy = 决策回答 + 按 ROUTINE 顺序拼接各段的结果 + 融资 + 研究支出 + 监督（预算与自动研究的委托）。没有委托时，
//   M2 的那几段与拆分前逐项相同（拆分时在一整段阶段一的每个询问点上逐项比对过；tests/dispatcher.test.ts 守着拼接关系，
//   tests/pacing.test.ts 守着节奏）。已委托的域由调度员在每日步进的第 0 步代做，defaultPolicy 跳过这些域，不重复做。
// - DOMAIN_POLICIES[域](s) = 这个域的各段按 ROUTINE 里的相对顺序拼接（在同一个状态上算）。调度员（dispatcher.ts）用它，
//   只放行 oversight.DOMAIN_ACTION_TYPES[域] 里的行动类型。调度员和自动玩家用的是同一套规则。
// 决策回答（第 1 项）、融资（第 6 项）、下面两项预算和委托本身（setDelegation）永远归玩家，不是业务域（调度员不能发这些行动）。
// 用到 defaultPolicy 的只有自动玩家（tools/simulate、测试）：界面里的局和离线推进都不跑它，所以它发的 setDelegation 改不到玩家
// 自己的委托；调度员只跑 DOMAIN_POLICIES，那里没有委托这一项。
//
// 【M3 第二波：跟上新系统】阈值在 balance.ts 的「M3 第二波：默认策略跟上新系统」小节。
// - 自动研究（autoResearch 域）：候选 = 研究承载、没锁定、所属阶段 ≤ 当前阶段、没做完、前置都已完成或也在候选里的节点。
//   排序先看“需求”：有无人看管的委托（或对齐风险还没回到 0）→ 安全；正在卡的那一环（发射 / 电力 / 芯片 / 资金）；阶段门槛
//   在等什么（复飞、加注 → 发射；产线、造星 → 在轨）；然后是固定的兜底顺序（发射、在轨、资金、电力、Grok、芯片、安全）。
//   每种需求有一张能缓解它的效果键表（RESEARCH_NEED_KEYS，按优先级），节点按“最靠前的需求 → 键在表里的名次 → 每人年的效果
//   强度”排，前置排在依赖它的节点前面，取前 TECH_QUEUE_MAX 个。例如卡发射时：发射台快速周转 → 可靠度研究 → 太阳翼 / 散热板
//   （同样的功率少发射质量）。没有效果的路线节点排最后（有空余研究力时才轮到）。做到一半的节点排在最前，做完再换
//   （瓶颈来回切换时不让研究量散落在几个半成品上）。
// - 研究支出（玩家的预算）：平时维持开局水平；研发自动化（AR）宣布以后乘 WM_AR_SURGE_MULT（与 AR 决策选“加大训练投入”一致）；
//   现金少而钱紧时降到 POLICY_RESEARCH_TIGHT_SHARE 倍，钱不紧了再恢复；排不出队列（M4-I 起要当前与下一阶段的树都做完、可重复节点
//   也到上限，见「M4-I」）时降到 POLICY_RESEARCH_IDLE_SHARE 倍的维持水平（同一笔钱还养着 Grok 自己的研究，所以不停掉），有新节点可排后恢复。
// - 监督（玩家的预算与委托，oversight 一段）：
//   · 自动研究的委托（autoResearchPlan）：解锁“调度员”和“自动研究”、而且越过研发自动化（oversight.pastResearchAutomation）
//     以后才委托——之前委托拿不到提速，只占格。档位从完全自主往下找，取第一个“占用 × (1 + POLICY_AUTORESEARCH_HEADROOM) 放得进
//     容量”的档；容量不够时给治理团队补预算（最多到受管资金池平滑年营收的 POLICY_GOVERNANCE_MAX_REVENUE_SHARE），现金少而钱紧时
//     不补、只在现有容量里选，补不起就降档。M5-D5a（D5b 3.8）另加一条：这一档下的风险均衡值 oversight.riskEquilibriumIf 超过
//     POLICY_AR_RISK_EQ_MAX 也降档（比现在的档高时要再低 POLICY_AR_RISK_EQ_RAISE_MARGIN），一档都不行就收回。对齐风险已到事故线时不新委托。
//     其余业务域一概不委托、也不收回；越过研发自动化之前也不碰自动研究的现状。读的都是监督面板上显示的数（各档占几格、是否越过研发自动化、
//     容量构成、能力与对齐、风险均衡值）。
//   · 预算：有业务域委托出去（含这次要委托的自动研究）或风险不为 0 时，治理团队补到 POLICY_GOVERNANCE_USD_PER_YEAR、再补到自动研究要的数；
//     安全研究（D5a，D5b 3.8）= max(POLICY_SAFETY_USD_PER_YEAR, 受管营收 × POLICY_SAFETY_REVENUE_SHARE × POLICY_SAFETY_RAISE_ON_INCIDENT^事故数，
//     占比到 POLICY_SAFETY_REVENUE_SHARE_MAX 为止)，高出现行预算 POLICY_SAFETY_HYSTERESIS 以上才改。都只往上补。没有委托、风险为 0 时不花这笔钱。
//     安全研究买的是对齐跟上能力的速度（对数收益）。
// - 新决策：年终预测题用 answerForecast 填概率（forecastProbability：参考世界线的里程碑日期，按时间跨度读数的超前量平移，
//   只读公开读数和先验中位数，不读世界线参数，不跑信号面板）；监管裁决、世界里程碑、对齐事故的理由写在 answerFor 的各分支里。
//
// 【M4-I：阶段二】（设计 10.1 表的阶段二列；阈值在 balance.ts 的「M4-I」小节。阶段三的规则归 I-b，这里只做到“不出错、维持”。）
// - 门槛改成“对当前阶段门槛的缺口”：卫星产线按 orbitalTargetW（当前阶段门槛表里的在轨算力项）规划，阶段一的规则原样保留。
// - 阶段二另加一道上限：产线年产要的芯片不超过一年能给在轨的芯片（外购能力 + Terafab 产出 − Optimus 要的）的
//   POLICY_LINE_CHIP_HEADROOM 倍——比芯片多建一点，芯片卡住时再立 Terafab 模块；不按百吉瓦的缺口一次建满（产线会闲着）。
// - 发射侧：立 Starship V3（200 吨）；研究里排 multiDailyLaunch、deepFoundation（预研，进阶段二当天生效）；一天多次档解锁后，
//   还压在 FAA 上限下的发射台做环评扩容（扩容作用在年上限最低的台上，按这个规则先算好要几次）；发射台按“扩容后能飞多少”规划，
//   同时在建上限 POLICY_MAX_CONCURRENT_PADS_LATE。
// - 芯片：阶段二起立 Terafab 一期（模块要一期完工后才能立）；芯片卡住时立模块，规模 = 缺口 × POLICY_TERAFAB_GAP_MULT，
//   造价不超过 POLICY_TERAFAB_MODULE_BUDGET_DAYS 天的日预算。地面份额留给 Optimus 的机载芯片（> 0）。
// - Optimus：年产目标 = 门槛 × POLICY_OPTIMUS_TARGET_MARGIN；各线满产合计（含在建）不够就立产线。资本份额给 projects 线
//   留出 Optimus 一年后的单位成本。
// - 玩家设置（不属于业务域，playerSettings）：阶段二起造重型卫星（同一条产线每颗的质量约 6.9 倍，产线投资按颗算，重型省得多；
//   壳层利用率也低）；壳层利用率过 KESSLER_WARN_UTILIZATION 时换到另一个更空的壳层；Optimus 年产目标。换规格档的那次询问
//   不跑日常操作（日常操作按换之前的设计算，会把产线按 AI1 的颗数扩），下一次询问再跑。
// - 岗位交给 Grok（监督设置，oversight 一段）：阶段二起、门槛够、监督容量在自动研究之外还有余格时先交一半，再交全部。
// - 研究：采用预研（调度方 R-8 C）——候选含下一阶段的节点（techPreResearchable），当前阶段的节点排在前面（效果马上生效），
//   需要先研究才能立的项目（环评扩容、质量投射器、月面掩体）对应的节点排在同阶段的最前面；可重复节点（发射降本迭代）只排在
//   队尾、做到一半时一直留在队里（不留半截进度）。研究支出只在当前与下一阶段都没有可研究的节点时才降到维持水平。
//   M4 修复 G8（研究空转 S14）：向物理极限收敛的可重复节点（data/tech.ts 带 approach 的五个）不进普通节点的排序，排在最后，
//   按“下一级工作量 / 第一级工作量”（= 2^已做级数）升序、同级按表序——等级齐头并进，新解锁的节点先补上来；只排所属阶段已到的
//   （不预研：当前阶段的可重复节点永远做不完，下一阶段的排进来也轮不到）。有这样的节点时普通节点最多占 TECH_QUEUE_MAX − 1 格，
//   至少留一格给它们，所以队列永远不空、研究量不空转，研究支出的“维持水平”与研发自动化时的“照常”不再因为树做完而触发。
//
// 【M4-I-b：阶段三】（设计 10.1 表的阶段三列 + D、K、L 的交接；阈值在 balance.ts 的「M4-I-b」小节。阶段一、二的规则一字不动。）
// 阶段三的门槛是 10 TW 太空功率（R-19：月球质量过半在 SPS 路线上自然先到）。10 TW 约要 89 Mt 月面物料，月面产线靠自复制长
// （满可用率 420 天翻一倍），所以规则是“买种子、靠自复制长、其余投入跟着产线走”：
// - 月面立项（buildout 域，lunarBuildout）：基地与三条月壤产线的种子在进阶段三的第一次询问就立（种子 = POLICY_P3_SEED_DRIVERS 台
//   投射器的额定吞吐，三条按 SPS_NEED_PER_W 的配比）；之后不再买产线（靠自复制）。电源、掩体、投射器、储能按“产线在
//   POLICY_P3_TRIGGER_DAYS 天后会长到多大”判断要不要立项，按 POLICY_P3_AHEAD_DAYS 天后的规模立（lunarPlan / plantsAt：已有 + 在建
//   的产能按规划可用率倍增推算，基地或产线还没建成时从它们的公开工期中点起算）。发出顺序：基地 → 电源 → 产线 → 掩体 → 投射器 →
//   储能（D 包交接；钱不够分时项目按立项先后付钱）。投射器额定吞吐跟上产出（产能 × 可用率）；电源 = 产线每 kg/年 1.15 W + 投射器
//   的耗电（投射器先用电，电不够时产线先停）；掩体 = 发电 × LUNAR_SHELTER_M3_PER_W；储能 = 超出极地上限的发电过一个月夜（R-13）。
//   关键路径上的（基地、产线、电源、投射器、掩体、储能）钱不紧就加急（储能按正常档时电源先建成，月夜打折）；整流天线按正常档。
// - Boring 的掘进款（融资一段，boringFunding）：月面掩体由 Boring 出钱，Boring 的现金池不并进集团，D 轮的 30 亿美元花完掩体就停工；
//   Boring 的现金不够在建项目 POLICY_P3_BORING_LOW_DAYS 天时，从受管资金池按关联交易（供货结算）补到 POLICY_P3_BORING_RESERVE_DAYS 天，
//   不超过当年关联交易额度的余量；额度用完时差的部分由 Boring 私募。
// - SPS 年建造量（玩家设置）：投射器（已有 + 在建）额定吞吐扣掉投射损失能造的 SPS × POLICY_P3_SPS_RATE_HEADROOM。
// - 计算卫星与 SPS 的取舍：月面物料先给 SPS（sps.ts 本来就先造 SPS；年建造量高于来料时计算套件造不出来，造星线改造地球整星）。
//   理由：每 kg 月面物料 SPS 给 112 W 发电，计算套件只给约 66 W，SPS 还不要芯片（芯片是阶段二末的瓶颈），每瓦的地球件只有计算套件
//   的约 1/28；计算卫星挣钱，但阶段三现金充裕，门槛只看发电。造星线不扩产（阶段三没有在轨算力门槛，缺口为 0），年产跟着发射走
//   （launchPacedProduction3：扣掉 SPS 套件与地月货运占的运力；积压按整个待发清单算，因为 SPS 套件先上火箭；玩家把 SPS 年建造量
//   调低、月面物料有剩时，剩料能造的计算套件按套件的发射质量算，年产不低于套件数）。
// - 整流天线（buildout 域）：容量 = min((售电上限 + 自用) ÷ 并网效率, POLICY_P3_RECTENNA_LEAD_YEARS 年后的 SPS 发电能送到地面的直流)，
//   “几年后的发电”按年建造量与这几年月面产出的物料（产线按规划可用率倍增）取小推；售电上限读 orbital.sps.metrics.demandCapW（SPS 卡上的公开数，
//   M 包把来源换成季度快照后自动跟着换）。
// - 月面 Optimus（玩家设置）：产线（已有 + 在建）自复制要的台数 × POLICY_P3_OPTIMUS_MARGIN，折成部署份额（基地建成后才能设；
//   三类种子产线都投产后才派：自复制按三类同比例长，缺一类时配比会歪）。
// - 地月货运（launchOps 域）：份额 = 一年自复制要的“维生素”物资 × POLICY_P3_CARGO_MARGIN − 月面库存，折成每次飞行的运力份额，
//   orbitalCompute + starlink = 1 − lunarCargo（E 包交接）。
// - 发射：发射台按“造星线的整星 + SPS 套件 + 地月货运份额”规划（buildout），不超过机队的稳态飞行上限（FLEET_MAX_FLIGHTS_PER_YEAR，
//   多出来的台没有船飞）；机队由 launch.ts 按计划节奏自动补；V3 阶段二已立。FCC 部署期限只记日志、
//   没有机制后果，重型卫星路线本来就达不到 2035–2040 年的颗数要求，默认策略不为它改造小卫星（报告给 J）。
// - “清单非空”的几处：发射异常（launchAnomaly）照旧把 SPS 套件算作积压（套件先装载，排着队就说明连最优先的载荷都运不完）；
//   壳层负载（shellLoad）不算 SPS 套件（它们去地球同步轨道，不占 LEO 壳层）。
//
// 【M5-I5c：阶段一至三别让 Grok 掉队、阶段二人手不主导】（调度方 W-10、W-16；阈值在 balance.ts 的「M5-I5c」小节。只读公开量。）
// - 训练下限（computeAlloc → grokTrainFloorShare）：算力三分按边际价值分完以后，训练份额不低于下面两个目标里大的那个所要的份额，
//   缺的先从边际价值低的那份（出租或服务，服务至少留 POLICY_COMPUTE_SERVE_MIN_SHARE）挪。所要份额是闭式：平滑训练算力 ×
//   10^(目标 − G) ÷ 可分配算力，与平滑的状态无关、不会冲过头；下限不咬住时分配与以前逐位相同。阶段一 computeAlloc 不发行动，不用。
//   · 能力目标（只在阶段二）：G 不低于结构化体力市场的参考门槛（markets.marketCalibration().refStructuredPhysG，Optimus 页签上的
//     “Grok 能力系数”就按它算）+ POLICY_GROK_CAP_MARGIN_OOM，份额封顶在开局的训练份额 GROK_TRAIN_SHARE_START。能力系数低时
//     每台 Optimus 干的活少，工厂的 Optimus 补不上人手，阶段二的人手瓶颈主要是它（W-16 的根因之一）。
//   · 前沿目标（阶段二起，含阶段四至六——M5 I5b 延过去）：连续落后的季度数到了第一次前沿预警（streakQ ≥ POLICY_FRONTIER_STREAK_Q）时，
//     季度快照的差距不低于 −(SIDEKICK_LEAD_OOM − POLICY_FRONTIER_MARGIN_OOM)，份额封顶 POLICY_GROK_TRAIN_FLOOR_MAX。差距回到线以内、下一次
//     快照计数清零后下限就松开，分配回到边际价值的分法。前沿预警本身回答“知道了”（理由见 answerFor）。
//     I5b：阶段四里深空算力还没起来（小行星带的芯片在门槛之后才造），地面与在轨算力大半出租，快线上差距会停在 −3.0 到 −3.4 之间
//     连续 20 个季度（P5 后的抽样种子 3、7、14 判成配角）；同一条规则延到阶段四至六就够（训练份额 0.1 → 约 0.5 就追回 0.7 个量级）。
//
// 【M5 I5b：默认策略不研究 neuralinkL4；四个策略变体的旋钮】
// - 研究队列不排 neuralinkL4（设计 14.1：戴森 = 默认策略“不研究 neuralinkL4”）。共生结局是要玩家有意去走的真结局：默认策略不该在
//   监督恰好够干净的世界线上白拿它（P5 后的抽样种子 1、8、16 就是这样走到共生的），戴森变体也就等于默认策略本身。
// - PolicyKnobs（policyVariants.ts 的四个变体用；默认值让默认策略逐位不变）：Neuralink 优先、自动研究最高档、岗位交给 Grok 的上限、
//   安全研究的起步份额、委托的容量余量、看不住占比的上限、深空委托的目标档。见 PolicyKnobs 各字段的注释。
// - 人手卡着时 Terafab 模块不加急（buildout，阶段二起）：加急多花 60% 的钱、多要 60% 的人手，只快 25%；人手不够时所有项目一起按
//   供给 / 需求拖慢，加急反而拖慢别的项目。
// - 阶段二起的 Terafab 模块按人手缩规模（terafabModules）：立完以后在建项目要的人手不超过现有人手的 POLICY_P2_TERAFAB_LABOUR_MAX 倍
//   （projects.projectLabourLoad，界面上立项预览的同一个数）。阶段二中段的人手瓶颈另一半来自一次立太大的模块。

import {
  DAYS_PER_YEAR, PHASE1_ORBITAL_COMPUTE_W, POLICY_ALLOCATION_FLOOR, POLICY_ALLOCATION_HYSTERESIS, POLICY_CASH_CRITICAL_DAYS,
  POLICY_CASH_LOW_DAYS, POLICY_CASH_RICH_DAYS, POLICY_CASH_TIGHT_RATIO, POLICY_DC_SIZE_W, POLICY_DEBT_DRAW_SHARE,
  POLICY_DEBT_MAX_RATE, POLICY_DESIGN_MIN_GAIN, POLICY_EQUITY_DRAW_SHARE, POLICY_LAUNCH_HEADROOM, POLICY_LINE_MIN_STEP,
  POLICY_MAX_CONCURRENT_DC, POLICY_MAX_CONCURRENT_PADS, POLICY_ORDER_HYSTERESIS, POLICY_OVERHAUL_MAX_EXPERIENCE_FLIGHTS, POLICY_RELEASE_MIN_STEP_OOM,
  POLICY_RUSH_CRITICAL, POLICY_SAT_PLAN_YEARS, POLICY_SAT_PLAN_YEARS_RICH, POLICY_CASH_RICH_UTIL, POLICY_RICH_EXTRA_CONCURRENT, POLICY_SPLIT_HYSTERESIS, REFUEL_MISSION_FLIGHTS,
  SAT_MIN_SHARE, type ProjectTemplateId,
  ALIGNMENT_INCIDENT_RISK, GROK_RESEARCH_USD_PER_YEAR_START, POLICY_AUTORESEARCH_HEADROOM, POLICY_FORECAST_LOG_SCALE, POLICY_FORECAST_MIN_YEARS,
  POLICY_FORECAST_P_RANGE, POLICY_FORECAST_READINGS, POLICY_FORECAST_REF_YEARS, POLICY_GOVERNANCE_MAX_REVENUE_SHARE, POLICY_GOVERNANCE_USD_PER_YEAR,
  POLICY_RESEARCH_IDLE_SHARE, POLICY_RESEARCH_SPEND_HYSTERESIS, POLICY_RESEARCH_TIGHT_SHARE, POLICY_SAFETY_USD_PER_YEAR,
  POLICY_AR_RISK_EQ_MAX, POLICY_AR_RISK_EQ_RAISE_MARGIN, POLICY_SAFETY_HYSTERESIS, POLICY_SAFETY_RAISE_ON_INCIDENT, POLICY_SAFETY_REVENUE_SHARE,
  POLICY_SAFETY_REVENUE_SHARE_MAX,
  TECH_QUEUE_MAX, WM_AR_SURGE_MULT,
  POLICY_COMPUTE_ALLOC_HYSTERESIS, POLICY_COMPUTE_ALLOC_SWITCH_MARGIN, POLICY_COMPUTE_SERVE_MIN_SHARE,
  KESSLER_WARN_UTILIZATION, LAUNCH_SITE_EXPANSION_MUL, OPTIMUS_CAPACITY_PER_YEAR, PAD_ANNUAL_CAP_MULTIDAILY,
  PHASE2_OPTIMUS_PER_YEAR, POLICY_JOBS_TO_GROK_STEP, POLICY_LINE_CHIP_HEADROOM, POLICY_MAX_CONCURRENT_MODULES,
  POLICY_MAX_CONCURRENT_PADS_LATE, POLICY_OPTIMUS_LINE_STEP, POLICY_OPTIMUS_TARGET_MARGIN, POLICY_P2_SIZE_CLASS, POLICY_TERAFAB_GAP_MULT,
  POLICY_TERAFAB_MODULE_BUDGET_DAYS, POLICY_TERAFAB_MODULE_STEP, TERAFAB_MAX_MODULES, TERAFAB_TESLA_SHARE, TERAFAB_YIELD_BOOST_COST_SHARE,
  POLICY_RUSH_DROP_RATIO, POLICY_RUSH_RAISE_RATIO, POLICY_P2_ORBITAL_TARGET_MARGIN, POLICY_P2_BACKLOG_DAYS, POLICY_P2_BACKLOG_CLEAR_YEARS, POLICY_P2_PRODUCTION_HYSTERESIS,
  POLICY_TERAFAB_PLAN_YEARS, POLICY_P2_GROUND_DC_CHIP_UTIL,
  LUNAR_BASE_SEED_POWER_W, LUNAR_DOSE_LOSS, LUNAR_DRIVER_LOSS_SHARE, LUNAR_PHASE, LUNAR_PLANT_KG_PER_YEAR_PER_OPTIMUS,
  LUNAR_PLANT_W_PER_KG_PER_YEAR, LUNAR_SHELTER_M3_PER_W, LUNAR_SHELTER_SHIELD_MAX, LUNAR_VITAMIN_KG_PER_KG_YEAR, PROJECT_MIN_COST_USD,
  SPS_GEO_ECLIPSE_AVAILABILITY, POLICY_P3_AHEAD_DAYS, POLICY_P3_CARGO_MARGIN, POLICY_P3_CARGO_SHARE_MAX, POLICY_P3_CARGO_SHARE_STEP,
  POLICY_P3_MAX_CONCURRENT, POLICY_P3_OPTIMUS_MARGIN, POLICY_P3_OPTIMUS_SHARE_STEP, POLICY_P3_RECTENNA_LEAD_YEARS, POLICY_P3_RECTENNA_STEP_SHARE,
  POLICY_P3_SEED_DRIVERS, POLICY_P3_SPS_RATE_HEADROOM, POLICY_P3_SPS_RATE_HYSTERESIS, POLICY_P3_TRIGGER_DAYS,
  POLICY_P3_BORING_LOW_DAYS, POLICY_P3_BORING_RESERVE_DAYS, POLICY_P3_RECTENNA_MAX_LABOUR_UTIL, POLICY_P3_SHELTER_LEAD_DAYS,
  POLICY_P3_SHELTER_FIRST_MULT, POLICY_P3_STORAGE_LEAD_DAYS,
  RELATED_PARTY_LIMIT_USD_PER_YEAR,
  STARSHIP_BUILD_DAYS, STARSHIP_BUILD_SLOTS, STARSHIP_MAX_FLIGHTS,
  POLICY_FRONTIER_MARGIN_OOM, POLICY_FRONTIER_STREAK_Q, POLICY_GROK_CAP_MARGIN_OOM, POLICY_GROK_TRAIN_FLOOR_MAX, SIDEKICK_LEAD_OOM,
  POLICY_P2_TERAFAB_LABOUR_MAX, GROK_TRAIN_SHARE_START,
  ALIGN_DOMAIN_WEIGHT, ALIGN_RISK_GAIN, BELT_SEED_FILM_SHARE, BELT_TREATY_MIN_VERIFY, BRAIN_RECYCLE_YIELD, CHIP_YIELD, DEFECT_QUARANTINE_CYCLES, FILM_YIELD,
  FINAL_COMPUTE_W, MERCURY_OUTCRY_MIN_VERIFY, PHASE4_SPACE_POWER_W, PHASE5_CAPTURED_W, REPL_YIELD, VERIFY_CYCLE_MULT,
  POLICY_BELT_BEAM_MAX_SHARE, POLICY_BELT_GROW_SHARE, POLICY_BELT_SEED_CASH_SHARE, POLICY_BELT_SEED_KG, POLICY_BELT_SEED_ROUTE,
  POLICY_BELT_TUG_LOAD_DAYS, POLICY_BELT_VITAMIN_MARGIN, POLICY_DEEPSPACE_AUTONOMY, POLICY_DEEPSPACE_HARVEST_MARGIN, POLICY_DEEPSPACE_SPLIT_HYSTERESIS,
  POLICY_BELT_CHIP_RAMP, POLICY_BRAIN_GROW_SHARE, POLICY_MERCURY_INNER_SEED_KG, POLICY_MERCURY_VERIFY_D, POLICY_RISK_PROJECTION_WEEKS,
} from '../data/balance';
import { MEDIAN, STEPS_PER_YEAR, T0, sampleParams, type WorldParams } from '../data/priors';
import { START } from '../data/start2027';
import { TECH_NODES, type TechBonusKey, type TechEffectKey, type TechNodeDef } from '../data/tech';
import type { Action } from './actions';
import { BELT_HOHMANN_DAYS, beltPublicView, defectOutputMult, quoteShipment, routeTugMult } from './belt';
import { analyzeBottleneck, phaseWait, type PhaseWaitKey } from './bottleneck';
import { chipMaxTempK, layerMassForComputeW } from './brain';
import { dayToYear } from './calendar';
import { isPhaseOneModuleId, moduleCapacityWPerYear, purchaseCapacityWPerYear, terafabModuleCostUsd, terafabOutputWPerYear } from './chips';
import {
  activeLeasedW, leaseRaiseTerms, sellableW, serveUsdPerFlopsYear, spotBaseUsdPerWYear, spotUsdPerFlopsYear, trainShadowUsdPerFlopsYear,
} from './compute';
import {
  CAPEX_LINES, cashOf, dailyBudgetFor, debtCapacity, entityDebtRate, equityRoom, governedPool, spendable, type CapexLine, type CapitalAllocation,
} from './economy';
import type { Decision } from './events';
import type { GroupConstraint } from './ids';
import { isMergerReview } from './companies';
import { padCapAt, padFaaCap, padTurnaroundDays, starshipFleetFlightsPerYear, starshipFlightsPerYearCap } from './launch';
import {
  lunarAutonomy, lunarDoublingDays, lunarDriverPowerW, lunarDriverRatedKgPerYear, lunarNightNeedWhAt, lunarPlantsKgPerYear,
} from './lunar';
import {
  SHELL_IDS, busShareOf, currentSatTech, kitStructureKg, manifestKg, moonKitSpec, satSpec, shellCapacity, shellUtilization, specEffectiveW,
  type SatDesign, type ShellId,
} from './orbital';
import {
  optimusCapacityPerYear, optimusChipNeedWPerYear, optimusLineBlockedReason, optimusStockTotal,
} from './optimus';
import { marketCalibration } from './markets';
import { phaseThresholds } from './phases';
import {
  projectCostUsd, projectDailyCostUsd, projectEntity, projectEtaInterval, projectLabourLoad, templateCostUsd, type Project,
} from './projects';
import { SOLAR_LUMINOSITY_W } from './physics';
import { MAX_VERIFY, type FleetPublicView, type VerifyLevel } from './replication';
import { SPS_ETA_GRID, SPS_ETA_GROUND, SPS_ETA_SPACE, SPS_KIT_KG_PER_W, SPS_NEED_PER_W } from './sps';
import { createRng } from './rng';
import { questionKind, type ForecastQuestion } from './signals';
import { SWARM_SHELL_M2, captureFraction, filmAreaPerKg, swarmOpen, swarmPublicView } from './swarm';
import type { GameState } from './state';
import { techEffect, techNode, techNodeBaseWork, techNodeWork, techPreResearchable, techProjectLock, techUnlocked } from './tech';
import { horizonHours, initWorld, stepWorldInPlace, type MilestoneKey, type MilestoneRecord } from './world';
import {
  DELEGATION_DOMAINS, MAX_AUTONOMY, auditCostUsd, autoResearchSlots, capacityWithGovernance, domainSlots, domainSlotsAt, governanceBudgetForCapacity,
  governedRevenuePerYear, isDelegated, jobsToGrokAllowed, jobsToGrokSlots, oversightUsage, pastResearchAutomation, riskEquilibriumIf, type Autonomy,
  type DelegationDomain,
  alignmentGapOOM, deepSpaceLockedAutonomy, domainExposure, domainStalled, domainUnavailableReason, exposureShareIf, missProbability,
  riskCapabilityFactor, weeksUntilRisk,
} from './oversight';

export type Policy = (s: Readonly<GameState>) => Action[];

/** 只回答待决决策（选默认选项），其余什么都不做。测试里需要“不干预”的基线时用它。 */
export const answerDefaultsPolicy: Policy = (s) => {
  const d = s.events.pending;
  if (d !== null) return [{ type: 'answerDecision', decisionId: d.id, optionId: d.defaultOptionId }];
  return [];
};

/** 什么都不做的策略（测试“决策阻塞时间”用）。 */
export const idlePolicy: Policy = () => [];

// ============================================================================
// 读数（只读公开状态）
// ============================================================================

interface View {
  s: GameState;
  /** 受管资金池的现金，美元。 */
  cash: number;
  /** 现行松紧档下的日预算，美元/日。 */
  budgetDaily: number;
  /** 资金压力 想花 / 花到（≥ 1）。 */
  cashRatio: number;
  cashTight: boolean;
  cashLow: boolean;
  /** 钱富余：预算的利用率低于 POLICY_CASH_RICH_UTIL，且现金超过 POLICY_CASH_RICH_DAYS 天的日预算。富余时把钱花在关键路径上。 */
  cashRich: boolean;
  /** 各集团约束是否在卡（利用率 ≥ 阈值）且是最紧的那一环之一。 */
  binding: GroupConstraint;
  isBinding: boolean;
  util: Record<GroupConstraint, number>;
  active: Project[];
  /** desiredResearchQueue 在这个 View 上的结果（一次策略调用里状态不变，算一次就够；见 wantedResearchQueue）。 */
  researchQueue: string[] | null;
}

function makeView(s: GameState): View {
  const f = s.finance;
  const cash = f.pools[governedPool(s)];
  const budgetDaily = Math.max(1, dailyBudgetFor(s, f.plan.stance));
  const cashRatio = f.pressure.supply > 0 ? f.pressure.demand / f.pressure.supply : (f.pressure.demand > 0 ? Infinity : 1);
  const b = analyzeBottleneck(s);
  const util = {} as Record<GroupConstraint, number>;
  for (const r of b.group.readings) util[r.key] = r.utilization;
  util.cash = cashRatio;
  return {
    s, cash, budgetDaily, cashRatio,
    cashTight: cashRatio > POLICY_CASH_TIGHT_RATIO,
    cashLow: cash < POLICY_CASH_LOW_DAYS * budgetDaily,
    cashRich: cashRatio < POLICY_CASH_RICH_UTIL && cash > POLICY_CASH_RICH_DAYS * budgetDaily,
    binding: b.group.binding, isBinding: b.group.isBinding, util,
    active: s.projects.list.filter((p) => p.status === 'active'),
    researchQueue: null,
  };
}

const activeOf = (v: View, t: ProjectTemplateId): Project[] => v.active.filter((p) => p.template === t);
const doneOf = (s: GameState, t: ProjectTemplateId): boolean => s.projects.list.some((p) => p.template === t && p.status === 'done');
const startedOf = (s: GameState, t: ProjectTemplateId): boolean => s.projects.list.some((p) => p.template === t && p.status !== 'cancelled');
/** 某约束在卡（利用率 ≥ 1：需求超过供给）。资金另用 cashTight 判断。 */
const tight = (v: View, k: Exclude<GroupConstraint, 'cash'>): boolean => v.util[k] >= 1;

// ============================================================================
// 决策
// ============================================================================

function answerFor(v: View, d: Decision): string {
  const s = v.s;
  const has = (id: string): boolean => d.options.some((o) => o.id === id);
  const pick = (id: string): string => (has(id) ? id : d.defaultOptionId);
  switch (d.kind) {
    case 'merger':
      // 合并：阶段一的头号瓶颈是钱，合并后 Tesla 的现金和现金流都能投进算力和发射；代价是 6–12 个月不能增发，
      // 而 SpaceX 开局有约 900 亿现金、还能借，这段时间用不着增发。所以合并。
      return pick('merge');
    case 'board': {
      // 董事会只管松紧档（份额由每周的 rebalance 按需求重设）：
      //   现金告急 → 保守（只花经营现金流）；钱紧而储备很多 → 激进（加快动用储备）；
      //   不紧了而处在激进档、储备也不再富余 → 回到均衡；其余维持。
      const stance = s.finance.plan.stance;
      if (v.cash < POLICY_CASH_CRITICAL_DAYS * v.budgetDaily) return stance === 'conservative' ? 'keep' : pick('conserve');
      if (v.cashTight && v.cash > POLICY_CASH_RICH_DAYS * v.budgetDaily) return stance === 'aggressive' ? 'keep' : pick('orbitalBet');
      if (stance !== 'balanced' && !v.cashTight) return pick('launchFirst');
      return 'keep';
    }
    case 'leaseExpiry': {
      // 租约到期：比较三条路每年能挣多少（都是界面上公开的数）。
      //   续约 = 现货价 × 功率；要求高价 = 接受概率 × 要价 × 功率（期望值）；收回自用 = 拿去跑服务，每瓦挣服务的边际收入，
      //   但只有服务需求没吃满（市场上限 > 现在的收入）时才有边际收入。
      const lease = s.compute.leases.find((l) => l.id === d.ref);
      if (!lease) return d.defaultOptionId;
      const spot = spotBaseUsdPerWYear(s);
      const { askUsdPerWYear, acceptP } = leaseRaiseTerms(s, lease);
      const raiseEv = acceptP * askUsdPerWYear;
      const sv = s.compute.serve, serveW = s.compute.metrics.serveW;
      const servePerW = serveW > 0 ? sv.capacityPerYear / serveW : 0;
      const reclaimV = sv.marketCapPerYear > sv.revenuePerYear ? servePerW : 0;
      if (reclaimV > spot && reclaimV > raiseEv) return pick('reclaim');
      if (raiseEv > spot) return pick('raise');
      return pick('renew');
    }
    case 'launchAnomaly': {
      // 发射异常：发射是瓶颈（有卫星在排队）→ 钱不紧就加钱加快复飞（多一次飞行的钱、之后 5 次风险翻倍，换 40 天），
      // 钱紧按常规调查。发射不卡 → 彻底整改：多停的 60 天不耽误事，换来的可靠性以后一直有用；
      // 但飞行经验多了以后（失败概率已经很低）整改的收益太小，按常规调查。
      // M4-I-b：阶段三的 SPS 套件也算积压（有意如此）：套件排在整星前面先装载，它们还在排队说明连最优先的载荷都运不完，
      // 而 SPS 是 10 TW 门槛的关键路径。
      const backlog = s.orbital.manifest.length > 0;
      if (backlog && tight(v, 'launch')) return v.cashTight ? pick('investigate') : pick('expedite');
      const st = s.launch.starship;
      if (st.flightsGame + st.reliabilityFlights < POLICY_OVERHAUL_MAX_EXPERIENCE_FLIGHTS) return pick('overhaul');
      return pick('investigate');
    }
    case 'projectMilestone': {
      // 项目节点：关键路径上的复飞、加注 → 加急（钱紧时不加）；有承诺而可能赶不上 → 钱不紧就加急，否则维持；
      // 其余（要不要承诺）→ 不承诺（默认策略不靠承诺抬估值）。
      const p = s.projects.list.find((x) => x.id === d.ref);
      const critical = p !== undefined && (p.template === 'starshipReflight' || p.template === 'orbitalRefueling');
      if (has('keep')) return !v.cashTight ? pick('rush') : 'keep';
      if (critical && !v.cashTight) return pick('rush');
      return pick('skip');
    }
    case 'modelRelease': {
      // 模型发布：新版本强得不多（< POLICY_RELEASE_MIN_STEP_OOM）就再训一轮，换一次不确定的软件效率收获；
      // 已经加训过（有原定发布日）或新版本明显更强就现在发布。
      const g = s.grok;
      if (g.releaseDueDay !== null) return pick('release');
      return g.G - g.Grel < POLICY_RELEASE_MIN_STEP_OOM ? pick('trainMore') : pick('release');
    }
    case 'regulatory':
      // 监管裁决：合规投入。减速期里它直接让你自己的减速提前约半年结束（研发和扩建都减半，阶段一的项目全在关键路径上），还涨信誉；
      // 钱不够时按比例付，不会透支。游说是一半把握让减速轻 0.2：减速平均 2 年（先验 1–3 年）时期望收益不如提前半年，失败还掉信誉；
      // 硬顶的罚款和信誉损失更大。不在减速期（研发自动化之后的审计听证）时，合规是唯一不掉信誉的选项。
      return pick('comply');
    case 'worldMilestone': {
      const quiet = v.cashTight && v.cashLow;
      switch (d.ref) {
        case 'AR':
          // 研发自动化：AI 开始主导 AI 研究，研究投入的回报变大（Grok 追前沿、科技树都更快）→ 加大训练投入；默认策略委托自动研究时
          // 按容量选档、给治理团队补预算，占用不超容量，对齐风险涨不起来，用不着加大安全研究。现金少而钱紧时照常，钱留给关键路径。
          // 研究支出的日常规则（researchSpend）在 AR 之后也按同样的倍数走，两边一致：当前阶段的科技树已经做完时那条规则只给维持水平，
          // 这里也就不加码（否则下一个询问日就被撤回）。
          return quiet || desiredResearchQueue(v).length === 0 ? pick('steady') : pick('surge');
        case 'AGI':
          // AGI 公开发布：信誉 +3，代价是监管减速期间的倍数再降 0.1。监管减速在临近研发自动化时触发（先验），到 AGI 时要么正在减速、
          // 要么已经过去或不会来；正在减速时低调，否则公开发布（白拿信誉）。
          return regulationOngoing(s) ? pick('steady') : pick('announce');
        case 'ROB':
          // 通用机器人门槛（M4-I）：提前布局的真效果是月面机器人马上完全自主（观望要再等 ROB_EARLY_LEAD_DAYS 天，events.ts），
          // 外加信誉 +2。月面要到阶段三才开工（基地还要建半年），之前公开的 ROB 等到月面开工时早已过了这段等待，30 亿只换信誉，
          // 不如留给关键路径——阶段三以前观望；阶段三里提前布局，现金少而钱紧时观望。
          return quiet || s.phase.current < 3 ? pick('wait') : pick('early');
        default:
          return d.defaultOptionId;
      }
    }
    case 'alignmentIncident':
      // 对齐事故（D5a，D5b 3.8）：现金够付审计费而且钱不紧就紧急审计——风险 −10%，对齐一次追上 0.3 个量级，无人看管的格数由治理团队补上
      // （审计费是一周的营收）；委托不收回（研究提速留着，选档规则按新的 r* 再判断要不要降档）。付不起审计时收回出事的域（风险 −10%，
      // 不花钱），没有可收回的就照旧。
      if (has('expand') && !(v.cashTight && v.cashLow) && v.cash >= auditCostUsd(s)) return 'expand';
      if (has('revoke')) return 'revoke';
      return pick('continue');
    case 'alignmentBrink':
      // 对齐临界（D5a，D5b 3.8）：全面收回。失控不可挽回，研究提速与人力成本的节省等风险回落以后选档规则会再拿回来。
      return pick('recallAll');
    case 'frontierWarning':
      // 前沿预警（M5 I5c，调度方 W-10；I5b 起阶段四至六也一样）：知道了。追前沿的事由 computeAlloc 的训练下限（grokTrainFloorShare）做——预警的同一个
      // 计数（streakQ ≥ POLICY_FRONTIER_STREAK_Q）当天就把算力挪给训练，先挪边际价值低的那份。'train' 会把出租份额一次清零，
      // 哪怕出租比服务值钱，而且同一次 computeAlloc 就按边际价值重新分掉；'research'（研究支出 ×2）同一次 researchSpend 就被
      // 重设回规则的水平。差距几乎全在算力上（玩家的软件效率不低于前沿），加研究也追不回来。
      return pick('ack');
    case 'forecastQuestion':
      // 预测题用 answerForecast 回答（answerAction）；找不到题目时才走到这里，选“不作答”。
      return d.defaultOptionId;
    case 'kesslerCascade': {
      // 碰撞级联（M4-I；设计 10.1：换壳层）：另一个壳层还在警戒线以下就改投过去——等发射的卫星不用等级联平息，以后造的也不往
      // 挤的壳层送；另一个壳层也挤时等它过去（清出最旧的卫星会直接少掉在轨算力）。
      const id = d.ref;
      if (id !== 'sso' && id !== 'dawnDusk') return d.defaultOptionId;
      return shellUtilization(s, otherShell(id)) < KESSLER_WARN_UTILIZATION ? pick('redirect') : pick('ride');
    }
    case 'solarStorm':
      // 太阳风暴：收拢（几天出力打折，不损失卫星）。照常运行要永久损失一成卫星，一年里少的算力远多于几天的出力。
      return pick('safe');
    case 'terafabYield':
      // Terafab 良率（M4-I）：加钱提速（模块造价的 8%，剩余爬坡时间减半）在钱够时选——芯片是阶段二后段的瓶颈，早满产一个月抵得上
      // 这笔钱；两家的 projects 额度任一家付不起就等（chips.resolveChipsDecision 会拒绝，这里先按同样的条件看）。
      return terafabBoostAffordable(s, d) ? pick('boost') : pick('wait');
    case 'optimusRecall':
      // Optimus 召回：停产整改（设计 10.1：信誉优先）。带病发货丢信誉、压低体力市场的价；停产推迟的是年产爬坡，阶段二的门槛
      // 还有余量（目标留了一成）。
      return pick('halt');
    default:
      // M5 I5a：阶段四至六的决策（answerM5；不认识的、阶段一至三的都返回 null，选默认选项）
      return answerM5(v, d) ?? d.defaultOptionId;
  }
}

/** 另一个壳层（壳层只有两个）。 */
function otherShell(id: ShellId): ShellId {
  return id === 'sso' ? 'dawnDusk' : 'sso';
}

/**
 * 'terafabYield' 的“加钱提速”现在付得起吗：与 chips.resolveChipsDecision 同样的条件（模块已爬满或已提过速时不收钱，算付得起；
 * 否则两家各自的 projects 额度够付自己那份）。选了付不起的选项会被拒绝、决策仍待决，自动玩家会停下来，所以先看。
 */
function terafabBoostAffordable(s: GameState, d: Decision): boolean {
  const m = s.chips.modules.find((x) => x.id === d.ref);
  if (m === undefined || m.boosted || m.rampProgress >= 1) return false;
  const cost = terafabModuleCostUsd(m.wafersPerMonth) * TERAFAB_YIELD_BOOST_COST_SHARE;
  const needT = cost * TERAFAB_TESLA_SHARE;
  return spendable(s, 'tesla', 'projects') >= needT && spendable(s, 'spacex', 'projects') >= cost - needT;
}

/** 监管减速正在进行：减速开始的日志已经出过、结束的日志还没出（events.announced 是给玩家看过的记录）。 */
function regulationOngoing(s: GameState): boolean {
  const a = s.events.announced;
  return a.includes('gov') && !a.includes('govEnd');
}

/** 待决决策的回答：预测题填概率（answerForecast），其余选一个选项（answerDecision）。 */
function answerAction(v: View, d: Decision): Action {
  if (d.kind === 'forecastQuestion') {
    const q = v.s.signals.questions.find((x) => x.id === d.ref);
    // M5 I5a：复制题、参数题（阶段四起才有）填开题时公开后验（面板）给的概率——舰队页的“后验预测区间”就是它
    if (q && questionKind(q) !== 'milestone' && q.refP !== undefined && q.refP.panel !== undefined) {
      const [pLo, pHi] = POLICY_FORECAST_P_RANGE;
      const p = Math.round(q.refP.panel * 100) / 100;
      return { type: 'answerForecast', decisionId: d.id, probability: p < pLo ? pLo : p > pHi ? pHi : p };
    }
    if (q) return { type: 'answerForecast', decisionId: d.id, probability: forecastProbability(v.s, q) };
  }
  return { type: 'answerDecision', decisionId: d.id, optionId: answerFor(v, d) };
}

// ============================================================================
// 年终预测题的概率（只读公开读数和先验中位数）
// ============================================================================

/** 参考世界线（先验中位参数）：每周的前沿时间跨度（log10 小时）和里程碑日期。第一次用到时算一次（纯函数的缓存）。 */
interface ReferenceTrack {
  t: number[];
  log10H: number[];
  ms: MilestoneRecord;
  tEnd: number;
}

let REFERENCE_TRACK: ReferenceTrack | null = null;

function referenceTrack(): ReferenceTrack {
  if (REFERENCE_TRACK !== null) return REFERENCE_TRACK;
  // 与 createInitialState 的 'reference' 同一组中位参数（寒冬、监管关着，子参数抽到什么都不影响；写法同 markets.ts 的校准）。
  const p = sampleParams(createRng(1), MEDIAN as Partial<WorldParams>);
  const w = initWorld(p);
  const n = Math.ceil(POLICY_FORECAST_REF_YEARS * STEPS_PER_YEAR);
  const t: number[] = [], log10H: number[] = [];
  for (let i = 0; i < n; i++) {
    const d = stepWorldInPlace(w, p);   // d 是这一周开始时的读数（与游戏里同一时刻的 world.reading 相同）
    t.push(d.t);
    log10H.push(Math.log10(horizonHours(p, d.G)));
  }
  REFERENCE_TRACK = { t, log10H, ms: { ...w.ms }, tEnd: T0 + POLICY_FORECAST_REF_YEARS };
  return REFERENCE_TRACK;
}

/** 参考世界线上时间跨度到达 10^x 小时的时刻，小数年（两端之外按端点的斜率外推）。参考世界线的时间跨度单调增。 */
function referenceTimeAtLog10H(tr: ReferenceTrack, x: number): number {
  const h = tr.log10H, t = tr.t, n = h.length;
  const slope = (i: number, j: number): number => Math.max(1e-9, (h[j] - h[i]) / (t[j] - t[i]));
  if (x <= h[0]) return t[0] - (h[0] - x) / slope(0, 1);
  if (x >= h[n - 1]) return t[n - 1] + (x - h[n - 1]) / slope(n - 2, n - 1);
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (h[mid] <= x) lo = mid; else hi = mid;
  }
  const dh = h[hi] - h[lo];
  return dh > 0 ? t[lo] + ((t[hi] - t[lo]) * (x - h[lo])) / dh : t[lo];
}

/**
 * 世界比参考世界线超前多少年：最近 POLICY_FORECAST_READINGS 组时间跨度读数，每组读数在参考世界线上对应的时刻减去读数的时刻，取平均。
 * 研发自动化发生在时间跨度到达门槛的那一刻（门槛和起点时间跨度无关），所以时间跨度读数直接量出离里程碑还有多远。没有读数时为 0。
 */
function horizonLeadYears(s: GameState): number {
  const rs = s.signals.readings, tr = referenceTrack();
  let sum = 0, n = 0;
  for (let i = rs.length - 1; i >= 0 && n < POLICY_FORECAST_READINGS; i--) {
    const h = rs[i].values.horizonHours;
    if (!(h > 0)) continue;
    sum += referenceTimeAtLog10H(tr, Math.log10(h)) - rs[i].t;
    n++;
  }
  return n > 0 ? sum / n : 0;
}

/**
 * 默认策略给一道年终预测题填的概率（0–1，按整百分点）。只用公开信息：先验中位参数组成的参考世界线上这个里程碑的日期、
 * 季度读数里的前沿时间跨度、题目的截止时刻和今天的日期。不读世界线参数，也不跑信号面板。
 *   预计剩余时间 τ = max(POLICY_FORECAST_MIN_YEARS, 参考日期 − 超前量 − 今天)；参考世界线到头还没发生的按到头那年算。
 *   ln(实际剩余时间) ~ 逻辑斯谛(ln τ, POLICY_FORECAST_LOG_SCALE)，概率 = P(剩余时间 ≤ 截止 − 今天)。
 * 出题时里程碑还没发生（signals 只挑没发生的），所以按“从今天起还要多久”算就是条件概率。
 */
export function forecastProbability(s: GameState, q: Readonly<ForecastQuestion>): number {
  const [pLo, pHi] = POLICY_FORECAST_P_RANGE;
  const tr = referenceTrack();
  const now = dayToYear(s.day);
  const window = q.deadlineT - now;
  if (!(window > 0)) return pLo;
  const ref = tr.ms[q.key as MilestoneKey] ?? tr.tEnd;
  const eta = Math.max(POLICY_FORECAST_MIN_YEARS, ref - horizonLeadYears(s) - now);
  const z = (Math.log(window) - Math.log(eta)) / POLICY_FORECAST_LOG_SCALE;
  const p = Math.round(100 / (1 + Math.exp(-z))) / 100;
  return p < pLo ? pLo : p > pHi ? pHi : p;
}

// ============================================================================
// 日常操作
// ============================================================================

/**
 * 三项配平的最优质量配比（每项的比功率是常数，所以份额 ∝ 1 / 比功率），夹到最小份额以上。
 * 平台占比按规格档（orbital.busShareOf；A 包交接。ai1 的值就是 SAT_BUS_MASS_SHARE，阶段一逐位不变）。
 */
function optimalDesign(s: GameState): { panelShare: number; radiatorShare: number; computeShare: number } {
  const tech = currentSatTech(s);
  const d = s.orbital.design;
  const unit = (p: number, r: number, c: number): SatDesign => ({ ...d, panelShare: p, radiatorShare: r, computeShare: c });
  const rest = d.massKg * (1 - busShareOf(d.sizeClass));
  const kP = satSpec(unit(1, 0, 0), tech).powerW / rest;
  const kR = satSpec(unit(0, 1, 0), tech).heatW / rest;
  const kC = satSpec(unit(0, 0, 1), tech).chipW / rest;
  let p = 1 / kP, r = 1 / kR, c = 1 / kC;
  const sum = p + r + c;
  p = Math.max(SAT_MIN_SHARE, p / sum); r = Math.max(SAT_MIN_SHARE, r / sum); c = Math.max(SAT_MIN_SHARE, c / sum);
  const t = p + r + c;
  p /= t; r /= t;
  return { panelShare: p, radiatorShare: r, computeShare: 1 - p - r };
}

/** 当前设计的单星有效功率，W。 */
function satEffW(s: GameState, shares?: { panelShare: number; radiatorShare: number; computeShare: number }): number {
  const d = shares ? { ...s.orbital.design, ...shares } : s.orbital.design;
  return specEffectiveW(satSpec(d, currentSatTech(s)));
}

/**
 * 第 i 个（从 0 起）发射台的年能力（次/年）：min(周转允许的, 该台的有效年上限 launch.padCapAt)。还没建成的台按 FAA 上限算
 * （padCapAt 对没有记录的台就是这样算的；E 包交接：原来读 padFaaCap，阶段一两者相同）。
 */
function padCap(s: GameState, i: number): number {
  const perPad = DAYS_PER_YEAR / padTurnaroundDays(s);
  return Math.min(perPad, padCapAt(s, i));
}

/**
 * 第 i 个发射台做完该做的环评扩容以后的年能力（次/年）：一天多次档解锁后，扩容过的台升到 PAD_ANNUAL_CAP_MULTIDAILY（launch.padCapAt），
 * 默认策略会把每个台都扩一次（envExpansionsNeeded），所以按扩容后的数规划发射台；没解锁时就是现在的能力。
 */
function padCapExpanded(s: GameState, i: number): number {
  const perPad = DAYS_PER_YEAR / padTurnaroundDays(s);
  const cap = techUnlocked(s, 'padCapMultiDaily') ? Math.max(PAD_ANNUAL_CAP_MULTIDAILY, padCapAt(s, i)) : padCapAt(s, i);
  return Math.min(perPad, cap);
}

/**
 * 还要立几次环评扩容，现有的发射台才全部越过各自的 FAA 上限（越过后一天多次档才生效，launch.padCapAt）。扩容作用在“记录的年上限”
 * 最低的台上（launch.applyCompletions），所以按这个规则逐次推演：先把在建的 inProgress 次算上，再数还要几次。Starbase 的 FAA 上限
 * 只有 25，扩一次（37.5）仍是最低的，下一次还会落在它身上——这一次是白花的，但不扩它，后面的台永远轮不到，所以照算。
 */
function envExpansionsNeeded(s: GameState, inProgress: number): number {
  const caps = s.launch.starship.padAnnualCap.slice();
  const n = caps.length;
  if (n === 0) return 0;
  const apply = (): void => {
    let b = 0;
    for (let i = 1; i < n; i++) if (caps[i] < caps[b]) b = i;
    caps[b] *= LAUNCH_SITE_EXPANSION_MUL;
  };
  const below = (): boolean => { for (let i = 0; i < n; i++) if (!(caps[i] > padFaaCap(i))) return true; return false; };
  for (let k = 0; k < inProgress; k++) apply();
  let need = 0;
  while (below() && need < 4 * n) { apply(); need++; } // 4n：护栏（每个台最多扩两次就越过 FAA，见上）
  return need;
}

/**
 * 发射排程（launchOps）：年飞行目标拉到发射台能力；有卫星产线以后运力给算力卫星（SPS 套件也走这一份）。
 * 阶段三起另给地月货运一份（lunarCargoShare），算力卫星拿 1 − 地月货运。
 */
function launchPlan(v: View, out: Action[]): void {
  const s = v.s;
  const o = s.orbital, L = s.launch;
  const cap = starshipFlightsPerYearCap(s);
  const wantCompute = o.lineCapacityPerYear > 0 || o.manifest.length > 0 ? 1 : 0;
  if (s.phase.current >= LUNAR_PHASE) {
    const lc = lunarCargoShare(v);
    const compute = wantCompute * (1 - lc);
    if (Math.abs(L.starship.targetFlightsPerYear - cap) > 0.5 || L.manifest.orbitalCompute !== compute || (L.manifest.lunarCargo ?? 0) !== lc) {
      out.push({ type: 'setLaunchPlan', starshipFlightsPerYear: cap, manifest: { orbitalCompute: compute, starlink: 1 - lc - compute, lunarCargo: lc } });
    }
    return;
  }
  if (Math.abs(L.starship.targetFlightsPerYear - cap) > 0.5 || L.manifest.orbitalCompute !== wantCompute) {
    out.push({ type: 'setLaunchPlan', starshipFlightsPerYear: cap, manifest: { orbitalCompute: wantCompute, starlink: 1 - wantCompute } });
  }
}

/**
 * 生产配置（production）之一：卫星质量配比调到配平点；年产目标跟到产线能力。阶段二的年产跟着发射走（launchPacedProduction），
 * 与现行值相差超过产线能力的 POLICY_P2_PRODUCTION_HYSTERESIS 才改。阶段三也跟着发射走，但扣掉 SPS 套件与地月货运占的运力
 * （launchPacedProduction3；M4-I-b：月面物料先给 SPS，计算卫星基本是地球整星；SPS 用剩的物料能造的套件按套件的发射质量算，
 * 年产不低于套件数，低于时不等滞后带就改，物料仓不会溢出）。
 */
function satellites(v: View, out: Action[]): void {
  const s = v.s;
  const o = s.orbital;
  // 质量配比
  const best = optimalDesign(s);
  if (satEffW(s, best) > satEffW(s) * (1 + POLICY_DESIGN_MIN_GAIN)) out.push({ type: 'setSatelliteDesign', ...best });
  // 年产目标跟到产能（阶段二、三跟着发射）
  if (!(o.lineCapacityPerYear > 0)) return;
  if (s.phase.current >= 2) {
    const p3 = s.phase.current === 2 ? null : launchPacedProduction3(s);
    const want = Math.round(p3 === null ? launchPacedProduction(s) : p3.perYear);
    // 阶段三：年产低于 SPS 剩料能造的套件数时不等滞后带就改（不然月面物料在物料仓里溢出丢弃；默认策略下剩料为 0，不触发）
    const short = p3 !== null && o.productionPerYear + 1 < Math.min(o.lineCapacityPerYear, p3.kits);
    if (short || Math.abs(o.productionPerYear - want) > POLICY_P2_PRODUCTION_HYSTERESIS * o.lineCapacityPerYear) {
      out.push({ type: 'setSatelliteProduction', perYear: want });
    }
  } else if (o.productionPerYear < o.lineCapacityPerYear) {
    out.push({ type: 'setSatelliteProduction', perYear: o.lineCapacityPerYear });
  }
}

/**
 * 阶段二起的卫星年产，颗/年：发射跟得上多少造多少。运力 = min(发射台能力, 机队撑得起的) × 单次运力（都是发射页的公开读数）；
 * 年产 = 运力能装的颗数 + (积压目标 − 现在待发射的质量) ÷ POLICY_P2_BACKLOG_CLEAR_YEARS，积压目标 = POLICY_P2_BACKLOG_DAYS 天的运力；
 * 夹在 0 与产线能力之间。发射卡住时不把芯片和平台的钱压在等发射的卫星里（种子 1 的阶段二前三年地面积压过 50 kt，约千亿美元）。
 */
function launchPacedProduction(s: GameState): number {
  const o = s.orbital;
  const m = o.design.massKg;
  if (!(m > 0)) return o.lineCapacityPerYear;
  const kgPerYear = Math.min(starshipFlightsPerYearCap(s), starshipFleetFlightsPerYear(s)) * s.launch.payloadClassKg.orbitalCompute;
  const wantKg = kgPerYear + ((kgPerYear * POLICY_P2_BACKLOG_DAYS) / DAYS_PER_YEAR - manifestKg(o)) / POLICY_P2_BACKLOG_CLEAR_YEARS;
  return Math.max(0, Math.min(o.lineCapacityPerYear, wantKg / m));
}

/**
 * 阶段三的卫星年产，颗/年（M4-I-b）：同 launchPacedProduction，只是给算力卫星的运力先扣掉
 * 地月货运的份额（每次飞行的 lunarCargo）和 SPS 套件一年要的运力（SPS 套件先上火箭）。SPS 套件的量按月面来料估：
 * min(月面产出, 投射器吞吐)（月面页的物料压力读数）能造的 SPS，不超过 SPS 年建造量。积压按整个待发清单（含 SPS 套件）算。
 * 运力折成颗数：月面物料先给 SPS，剩下的够造多少计算套件，这么多颗按套件的发射质量（只有地球部分）算，其余按整星质量算。
 * 默认策略的 SPS 年建造量不低于来料，剩料为 0，全按整星算；玩家把 SPS 年建造量调低（或不造 SPS）时，套件那部分按轻的算，
 * 年产也不低于剩料能造的套件数（整星积压时也不停产），月面物料不会在物料仓里溢出丢弃（K 的测试场景：不造 SPS，物料全给计算套件）。
 * 返回年产与剩料能造的套件数（颗/年）。
 */
function launchPacedProduction3(s: GameState): { perYear: number; kits: number } {
  const o = s.orbital, L = s.launch;
  const m = o.design.massKg;
  if (!(m > 0)) return { perYear: o.lineCapacityPerYear, kits: 0 };
  const lc = L.manifest.lunarCargo ?? 0;
  const moonKg = Math.min(s.lunar.pressure.demand, s.lunar.pressure.supply);
  const spsW = Math.min(o.sps.buildRateWPerYear, moonKgToSpsW(moonKg));
  const flights = Math.min(starshipFlightsPerYearCap(s), starshipFleetFlightsPerYear(s));
  const kgPerYear = Math.max(0, flights * L.payloadClassKg.orbitalCompute * (1 - lc) - spsW * SPS_KIT_KG_PER_W);
  const wantKg = kgPerYear + ((kgPerYear * POLICY_P2_BACKLOG_DAYS) / DAYS_PER_YEAR - manifestKg(o)) / POLICY_P2_BACKLOG_CLEAR_YEARS;
  // SPS 用剩的月面物料能造的计算套件，颗/年（不到一颗的浮点零头不算）
  const k = moonKitSpec(o.design, currentSatTech(s));
  const kitMoonKg = k.panelKg + k.radiatorKg + kitStructureKg(k);
  const left = moonKg * (1 - LUNAR_DRIVER_LOSS_SHARE) - spsW * SPS_MOON_KG_PER_W;
  const kits = kitMoonKg > 0 && k.massKg > 0 && left > kitMoonKg ? left / kitMoonKg : 0;
  const sats = kits > 0 && wantKg <= kits * k.massKg ? wantKg / k.massKg : kits + (wantKg - kits * k.massKg) / m;
  // 剩料能造的套件至少要造：不造的话物料在物料仓里溢出丢弃；套件先装载（R-17），积压的整星往后排
  return { perYear: Math.max(0, Math.min(o.lineCapacityPerYear, Math.max(kits, sats))), kits };
}

/**
 * 当前阶段门槛里的在轨算力目标，W（设计 10.1 的 orbitalTargetW）：阶段一、二读门槛表的 orbitalW 项；阶段三起门槛表里没有这一项，
 * 退化到阶段一的门槛——缺口为 0，产线只维持、不再按算力扩（阶段三的规则归 I-b）。
 */
function orbitalTargetW(s: GameState): number {
  for (const t of phaseThresholds(s)) if (t.key === 'orbitalW') return t.target;
  return PHASE1_ORBITAL_COMPUTE_W;
}

/**
 * 产线规划瞄准的在轨算力，W：阶段二 = 门槛 × POLICY_P2_ORBITAL_TARGET_MARGIN（按“缺口 ÷ 计划期”规划时，越接近门槛年产目标越小，
 * 最后一段很慢；留余量，也抵掉辐射老化）。其余阶段就是 orbitalTargetW（阶段一逐位不变）。
 */
function orbitalGoalW(s: GameState): number {
  const t = orbitalTargetW(s);
  return s.phase.current === 2 ? t * POLICY_P2_ORBITAL_TARGET_MARGIN : t;
}

/** 当前设计的单星芯片功率，W（satSpec 的 chipW；平台占比按规格档）。 */
function satChipW(s: GameState): number {
  return satSpec(s.orbital.design, currentSatTech(s)).chipW;
}

/**
 * 一年里能给在轨的芯片，W/年（阶段二起产线规划的上限用）：外购能力（配额 + 超配额上限）+ Terafab 现在的产出 + 在建模块满良率的产能
 * − Optimus 按年产目标要的机载芯片。都是芯片页上的公开读数。
 */
function orbitChipSupplyWPerYear(v: View): number {
  const s = v.s, c = s.chips;
  let building = 0;
  for (const p of activeOf(v, 'terafabModule')) building += moduleCapacityWPerYear(p.size);
  const optimus = optimusChipNeedWPerYear(s, optimusTargetPerYear());
  return Math.max(0, purchaseCapacityWPerYear(c) + terafabOutputWPerYear(c) + building - optimus);
}

/**
 * 产线规划：门槛还差多少颗 ÷ 计划期 = 年产目标，颗/年。缺口扣掉待发射（含因壳层上限扣在 held 里）的卫星。
 * 阶段二起再加一道上限：年产要的芯片不超过 orbitChipSupplyWPerYear × POLICY_LINE_CHIP_HEADROOM（见文件头「M4-I」）。
 */
function satTargetPerYear(v: View, rich: boolean): number {
  const s = v.s;
  const per = satEffW(s);
  if (!(per > 0)) return 0;
  const missing = Math.max(0, orbitalGoalW(s) - s.orbital.metrics.effectiveW);
  let queued = 0;
  for (const m of s.orbital.manifest) queued += m.count * specEffectiveW(m.spec);
  for (const m of s.orbital.held) queued += m.count * specEffectiveW(m.spec);
  const needSats = Math.max(0, missing - queued) / per;
  const target = needSats / (rich ? POLICY_SAT_PLAN_YEARS_RICH : POLICY_SAT_PLAN_YEARS);
  if (s.phase.current < 2) return target;
  const chipW = satChipW(s);
  if (!(chipW > 0)) return target;
  return Math.min(target, (orbitChipSupplyWPerYear(v) * POLICY_LINE_CHIP_HEADROOM) / chipW);
}

/**
 * Terafab 加急档的滞回（R-40）：加急 ×FUNDING_COST[3] 自己会把资金压力比推过 1，没有滞回时阶段二每局来回切一百多次。
 * 无状态，用项目当前的资金档当记忆：已在加急，压力比超过 POLICY_RUSH_DROP_RATIO 才降回正常档；不在加急，预计升档后的压力比
 * （把这个项目和本轮已决定升档的项目多出的日费用加进需求）不超过 POLICY_RUSH_RAISE_RATIO 才升。gate 是原来降档的附加条件
 * （阶段二的一期要“现金也低”才降），pending 累加本轮已决定升档的项目多出的日费用，免得几个同时升档冲过头。
 */
function rushLevelHyst(v: View, p: Project, gate: boolean, pending: { usd: number }): 2 | 3 {
  if (p.funding === 3) return v.cashRatio > POLICY_RUSH_DROP_RATIO && gate ? 2 : 3;
  const f = v.s.finance;
  const extra = projectDailyCostUsd({ ...p, funding: 3 }) - projectDailyCostUsd(p);
  const sup = f.pressure.supply;
  const ratioIfRush = sup > 0 ? (f.pressure.demand + pending.usd + extra) / sup : Infinity;
  if (ratioIfRush > POLICY_RUSH_RAISE_RATIO && gate) return 2;
  pending.usd += extra;
  return 3;
}

/**
 * 扩建立项（buildout）：关键路径项目的资金档、卫星产线、发射台、地面机房、Terafab；阶段二起再加 Starship V3、环评扩容、
 * Terafab 模块、Optimus 产线（见文件头「M4-I」）。
 */
function buildout(v: View, out: Action[]): void {
  const s = v.s;
  const o = s.orbital;
  const p2 = s.phase.current >= 2;
  const broke = v.cashTight && v.cashLow;
  // 关键路径：复飞、加注（开局就在建；被砍过就重立）
  for (const t of ['starshipReflight', 'orbitalRefueling'] as const) {
    if (!startedOf(s, t)) { out.push({ type: 'startProject', template: t, size: 1, powerSource: null }); continue; }
    for (const p of activeOf(v, t)) {
      const want = POLICY_RUSH_CRITICAL && !v.cashTight ? 3 : 2;
      if (p.funding !== want) out.push({ type: 'setProjectFunding', projectId: p.id, level: want });
    }
  }
  // 卫星产线：按当前阶段门槛的缺口扩（阶段二起受芯片上限约束，见 satTargetPerYear）；同时最多一个扩产项目在建
  const lines = activeOf(v, 'satelliteLine');
  const plannedLine = o.lineCapacityPerYear + lines.reduce((a, p) => a + p.size, 0);
  const target = satTargetPerYear(v, v.cashRich);
  const extra = v.cashRich ? POLICY_RICH_EXTRA_CONCURRENT : 0;
  if (lines.length === 0 && target > plannedLine && !broke) {
    const step = Math.max(POLICY_LINE_MIN_STEP, Math.round((target - plannedLine) / POLICY_LINE_MIN_STEP) * POLICY_LINE_MIN_STEP);
    out.push({ type: 'startProject', template: 'satelliteLine', size: step, powerSource: null });
  }
  // 阶段二：Starship V3（200 吨，一次性）。发射是阶段二最硬的卡点（设计第 11 节），进阶段二就立。
  if (p2 && !startedOf(s, 'starshipV3') && !broke) out.push({ type: 'startProject', template: 'starshipV3', size: 1, powerSource: null });
  // 阶段二：V3 与环评扩容是发射的关键路径，花费比芯片小两个量级，不缺钱就开加急档（同复飞、加注）
  if (p2) {
    for (const t of ['starshipV3', 'launchSiteExpansion'] as const) {
      for (const p of activeOf(v, t)) {
        const want = broke ? 2 : 3;
        if (p.funding !== want) out.push({ type: 'setProjectFunding', projectId: p.id, level: want });
      }
    }
  }
  // 发射台：产线年产量要多少次飞行（加注演示另算）。阶段二起按扩容后的能力规划（padCapExpanded），并发上限放宽。
  // 阶段三（M4-I-b）再加 SPS 套件一年要的运力，每次飞行能给算力卫星的运力扣掉地月货运的份额。
  const pads = activeOf(v, 'launchPad');
  const satMass = o.design.massKg;
  let kgNeeded = Math.max(plannedLine, target) * satMass;
  let payloadKg = s.launch.starship.payloadKg;
  if (s.phase.current >= LUNAR_PHASE) {
    kgNeeded += spsBuildRateWanted(lunarPlan(v)) / POLICY_P3_SPS_RATE_HEADROOM * SPS_KIT_KG_PER_W;
    payloadKg *= 1 - (s.launch.manifest.lunarCargo ?? 0);
  }
  let flightsNeeded = kgNeeded / payloadKg * POLICY_LAUNCH_HEADROOM
    + (s.launch.starship.refuelsDone < 1 ? REFUEL_MISSION_FLIGHTS : 0);
  // 阶段三：发射台不超过机队的稳态飞行上限（同时在造 STARSHIP_BUILD_SLOTS 艘、每艘造 STARSHIP_BUILD_DAYS 天、飞 STARSHIP_MAX_FLIGHTS 次退役；
  // launch.ts 的规则），多出来的台没有船飞（种子 1 试跑时阶段三末建到 36 个台、按台算 6,400 次/年，机队只撑得起约 3,800 次）。
  if (s.phase.current >= LUNAR_PHASE) flightsNeeded = Math.min(flightsNeeded, FLEET_MAX_FLIGHTS_PER_YEAR);
  const nPads = s.launch.starship.pads;
  let capPlanned = 0;
  if (p2) {
    for (let i = 0; i < nPads + pads.length; i++) capPlanned += padCapExpanded(s, i);
  } else {
    capPlanned = starshipFlightsPerYearCap(s);
    for (let i = 0; i < pads.length; i++) capPlanned += padCap(s, nPads + i);
  }
  const maxPads = (p2 ? POLICY_MAX_CONCURRENT_PADS_LATE : POLICY_MAX_CONCURRENT_PADS) + extra;
  if (pads.length < maxPads && capPlanned < flightsNeeded && !broke) {
    out.push({ type: 'startProject', template: 'launchPad', size: 1, powerSource: null });
  }
  // 阶段二：环评扩容。一天多次档解锁、立项不再被节点挡住（deepFoundation）以后，把还压在 FAA 上限下的台都扩一次。
  if (p2 && techUnlocked(s, 'padCapMultiDaily') && techProjectLock(s, 'launchSiteExpansion') === null && !broke) {
    const exp = activeOf(v, 'launchSiteExpansion').length;
    if (exp < POLICY_MAX_CONCURRENT_PADS_LATE && envExpansionsNeeded(s, exp) > 0) {
      out.push({ type: 'startProject', template: 'launchSiteExpansion', size: 1, powerSource: null });
    }
  }
  // 地面机房：钱、电、芯片都不卡时扩（自建电源，不排并网队）。阶段二起芯片的利用率要低于 POLICY_P2_GROUND_DC_CHIP_UTIL：
  // 门槛按在轨算力算，芯片紧的时候新机房会把芯片从卫星那边分走（chipOrders 按需求分份额）。
  const dcs = activeOf(v, 'groundDataCenter');
  const chipsOk = p2 ? v.util.chips < POLICY_P2_GROUND_DC_CHIP_UTIL : !tight(v, 'chips');
  if (dcs.length < POLICY_MAX_CONCURRENT_DC + extra && !v.cashTight && !v.cashLow && !tight(v, 'power') && chipsOk) {
    out.push({ type: 'startProject', template: 'groundDataCenter', size: POLICY_DC_SIZE_W, powerSource: 'self' });
  }
  // Terafab 一期：阶段一在芯片卡住、钱不紧时立；阶段二起直接立（百吉瓦要的芯片外购配额供不上，模块要一期完工后才能立）。
  // 加急档：阶段一钱不紧就开，阶段二不缺钱就开。一期按“成熟硬件”拖期（2–4 倍），它晚一年，阶段二的芯片就要多靠外购撑一年
  // （参考线种子 11 抽到约 5 倍，一期立项后 8.7 年才完工，阶段二用了 87 分钟）；阶段一的瓶颈主要是发射和电力，加急多花的钱
  // 不挡阶段一的门槛（见文件头「M4-I」）。
  if (!startedOf(s, 'terafab') && (p2 ? !broke : tight(v, 'chips') && !v.cashTight)) {
    out.push({ type: 'startProject', template: 'terafab', size: 1, powerSource: null });
  }
  // 阶段二才用滞回（阶段一逐位不变：阶段一的一期仍按原来的“钱紧就降档”）
  const pendingRush = { usd: 0 };
  for (const p of activeOf(v, 'terafab')) {
    const want = p2 ? rushLevelHyst(v, p, v.cashLow, pendingRush) : v.cashTight ? 2 : 3;
    if (p.funding !== want) out.push({ type: 'setProjectFunding', projectId: p.id, level: want });
  }
  if (!p2) return;
  // Terafab 模块：钱不紧就开加急档（芯片是阶段二最长的一段，模块晚一年就要多靠外购撑一年）。钱紧时回到正常档：模块造价是
  // 百亿美元级，加急多花的 60% 会挤掉卫星和芯片订单（参考线试过“不缺钱就加急”，阶段二中位慢了约 3 分钟）。
  for (const p of activeOf(v, 'terafabModule')) {
    // M5-I5c：人手卡着时不加急（加急多花 60% 的钱、多要 60% 的人手，只快 25%；人手不够时所有项目一起按 供给 / 需求 拖慢）
    const want = tight(v, 'labour') ? 2 : rushLevelHyst(v, p, true, pendingRush);
    if (p.funding !== want) out.push({ type: 'setProjectFunding', projectId: p.id, level: want });
  }
  terafabModules(v, out, broke);
  optimusLines(v, out, broke);
  if (s.phase.current < LUNAR_PHASE) return;
  lunarBuildout(v, out, broke);
  rectennas(v, out, broke);
}

/**
 * 阶段二起一年要的芯片，W/年（Terafab 规划用）：在轨算力离 orbitalGoalW 还差的（扣掉待发射的）按 POLICY_TERAFAB_PLAN_YEARS 补齐要的
 * 芯片，加 Optimus 按年产目标要的机载芯片。
 */
function plannedChipNeedWPerYear(v: View): number {
  const s = v.s;
  const per = satEffW(s), chipW = satChipW(s);
  let orbit = 0;
  if (per > 0 && chipW > 0) {
    let queued = 0;
    for (const m of s.orbital.manifest) queued += m.count * specEffectiveW(m.spec);
    const missing = Math.max(0, orbitalGoalW(s) - s.orbital.metrics.effectiveW - queued);
    orbit = (missing / per) * chipW / POLICY_TERAFAB_PLAN_YEARS;
  }
  return orbit + optimusChipNeedWPerYear(s, optimusTargetPerYear());
}

/** 一年能拿到的芯片，W/年（满良率口径）：外购能力 + Terafab 一期与已建模块的满良率产能 + 在建模块的产能。 */
function plannedChipSupplyWPerYear(v: View): number {
  const c = v.s.chips;
  let w = purchaseCapacityWPerYear(c) + (c.terafab.built ? c.terafab.capacityWPerYear : 0);
  for (const m of c.modules) if (!isPhaseOneModuleId(m.id)) w += m.capacityWPerYear;
  for (const p of activeOf(v, 'terafabModule')) w += moduleCapacityWPerYear(p.size);
  return w;
}

/**
 * 阶段二：Terafab 模块（设计 10.1：芯片卡住时立，规模 = 缺口 × POLICY_TERAFAB_GAP_MULT）。缺口取两者大的：芯片在卡时，芯片压力的
 * 需求 − 供给 − 在建模块满良率的产能；钱不紧时，按目标算的一年要的芯片（plannedChipNeedWPerYear）− 一年能拿到的
 * （plannedChipSupplyWPerYear）——发射卡住的头两年卫星少造，芯片压力看不出后面要多少，而那时省下的钱正好建厂。规模折成片/月，
 * 按 POLICY_TERAFAB_MODULE_STEP 向上取整，造价不超过 POLICY_TERAFAB_MODULE_BUDGET_DAYS 天的日预算。一期完工后才能立；同时在建
 * 不超过 POLICY_MAX_CONCURRENT_MODULES 个，总数不超过 TERAFAB_MAX_MODULES。
 * 第一个模块不等：一期完工就立一个最小的（POLICY_TERAFAB_MODULE_STEP）。第一个同类项目按“成熟硬件”拖期（START 的 Elon 时间
 * 2–4 倍），之后的按“例行”（1.1–1.8 倍）；拖期类别立项时是公开的。
 */
function terafabModules(v: View, out: Action[], broke: boolean): void {
  const s = v.s;
  if (broke || !doneOf(s, 'terafab')) return;
  const building = activeOf(v, 'terafabModule');
  if (building.length >= POLICY_MAX_CONCURRENT_MODULES) return;
  let n = 0;
  for (const p of s.projects.list) if (p.template === 'terafabModule' && p.status !== 'cancelled') n++;
  if (n >= TERAFAB_MAX_MODULES) return;
  if (n === 0) { out.push({ type: 'startProject', template: 'terafabModule', size: POLICY_TERAFAB_MODULE_STEP, powerSource: null }); return; }
  let gap = 0;
  if (tight(v, 'chips')) {
    gap = s.chips.pressure.demand - s.chips.pressure.supply;
    for (const p of building) gap -= moduleCapacityWPerYear(p.size);
  }
  if (!v.cashTight) gap = Math.max(gap, plannedChipNeedWPerYear(v) - plannedChipSupplyWPerYear(v));
  if (!(gap > 0)) return;
  const perWaferMonth = moduleCapacityWPerYear(1);
  const want = Math.ceil((gap * POLICY_TERAFAB_GAP_MULT) / perWaferMonth / POLICY_TERAFAB_MODULE_STEP) * POLICY_TERAFAB_MODULE_STEP;
  const afford = Math.floor((v.budgetDaily * POLICY_TERAFAB_MODULE_BUDGET_DAYS) / terafabModuleCostUsd(1) / POLICY_TERAFAB_MODULE_STEP)
    * POLICY_TERAFAB_MODULE_STEP;
  let size = Math.min(want, afford);
  // M5-I5c：人手上限。立完以后在建项目要的人手不超过现有人手的 POLICY_P2_TERAFAB_LABOUR_MAX 倍（界面立项预览上的“人手占用”）：
  // 人手不够时所有在建项目按 供给 / 需求 一起拖慢，模块是阶段二最大的一笔项目花费，先缩小它，等 Optimus 多起来再立下一个。
  const load = projectLabourLoad(s, 'terafabModule', projectCostUsd(s.projects.list, 'terafabModule', POLICY_TERAFAB_MODULE_STEP, null));
  if (load !== null && load.own > 0) {
    const steps = Math.floor((POLICY_P2_TERAFAB_LABOUR_MAX - load.before) / load.own + 1e-9);
    if (size > steps * POLICY_TERAFAB_MODULE_STEP) size = steps * POLICY_TERAFAB_MODULE_STEP;
  }
  if (size >= POLICY_TERAFAB_MODULE_STEP) out.push({ type: 'startProject', template: 'terafabModule', size, powerSource: null });
}

/** Optimus 年产目标，台/年 = 阶段二门槛 × POLICY_OPTIMUS_TARGET_MARGIN（设计 10.1）。 */
function optimusTargetPerYear(): number {
  return PHASE2_OPTIMUS_PER_YEAR * POLICY_OPTIMUS_TARGET_MARGIN;
}

/**
 * 阶段二：Optimus 产线（设计 10.1：产能不足就立）。各线满产合计（含在建产线，按同样的科技倍数）低于年产目标时立一条，规模 = 差额
 * 按 POLICY_OPTIMUS_LINE_STEP 向上取整、不超过单线上限；同时最多一条在建。
 */
function optimusLines(v: View, out: Action[], broke: boolean): void {
  const s = v.s;
  if (broke || activeOf(v, 'optimusLine').length > 0) return;
  const mul = techEffect(s, 'optimusLineCap');
  const short = optimusTargetPerYear() - optimusCapacityPerYear(s);
  if (!(short > 0)) return;
  const size = Math.min(OPTIMUS_CAPACITY_PER_YEAR, Math.ceil(short / mul / POLICY_OPTIMUS_LINE_STEP) * POLICY_OPTIMUS_LINE_STEP);
  if (optimusLineBlockedReason(s, size) === null) out.push({ type: 'startProject', template: 'optimusLine', size, powerSource: null });
}

// ============================================================================
// M4-I-b：阶段三（月面工业、SPS、整流天线、地月货运、月面 Optimus；见文件头「M4-I-b」）
// ============================================================================

/** 机队的稳态飞行上限，次/年（launch.ts 的造船规则：同时在造的上限 × 一年能造几轮 × 每艘飞到退役的次数）。 */
const FLEET_MAX_FLIGHTS_PER_YEAR = (STARSHIP_BUILD_SLOTS * DAYS_PER_YEAR) / STARSHIP_BUILD_DAYS * STARSHIP_MAX_FLIGHTS;
/** 一台质量投射器的额定吞吐，kg/年，与额定用电，W（START 1975 年暑期研究；lunar.ts 完工时用同样的数）。 */
const DRIVER_KG_PER_YEAR = START.engineering.massDriverThroughput.value;
const DRIVER_W = START.engineering.massDriverPower.value;
/** SPS 每瓦发电要的月面物料合计，kg/W（sps.SPS_NEED_PER_W 三类之和）。 */
const SPS_MOON_KG_PER_W = SPS_NEED_PER_W.panel + SPS_NEED_PER_W.radiator + SPS_NEED_PER_W.structure;
/** 月面投射器每年抛上来的物料（kg/年）能撑起多少 SPS 年建造量，W/年：扣掉投射损耗，再按每瓦要的月面物料折算。 */
function moonKgToSpsW(kgPerYear: number): number {
  return (kgPerYear * (1 - LUNAR_DRIVER_LOSS_SHARE)) / SPS_MOON_KG_PER_W;
}
/** 掩体全覆盖时的剂量因子（lunar.ts 的式子取覆盖率 1）：规划可用率用。 */
const DOSE_FACTOR_SHELTERED = 1 - LUNAR_DOSE_LOSS * (1 - LUNAR_SHELTER_SHIELD_MAX);
/** 三条月壤产线的模板，和它们在 SPS_NEED_PER_W 里对应的一类物料。 */
const REGOLITH_PLANTS: readonly { t: ProjectTemplateId; k: 'panel' | 'radiator' | 'structure' }[] = [
  { t: 'regolithSolarPlant', k: 'panel' }, { t: 'regolithRadiatorPlant', k: 'radiator' }, { t: 'regolithStructurePlant', k: 'structure' },
];
/**
 * 关键路径上的月面项目：钱不紧就开加急档。储能也在里面：电源加急、储能按正常档时，电源先建成，月夜要的储能跟不上，月夜因子打折
 * （种子 1 试跑时可用率在月夜掉到 0.6 上下）。整流天线不在关键路径上（只管售电，不管太空功率），按正常档。
 */
const P3_RUSH_TEMPLATES: readonly ProjectTemplateId[] = [
  'lunarBase', 'lunarSolarField', 'regolithSolarPlant', 'regolithRadiatorPlant', 'regolithStructurePlant', 'lunarShelterTunnel', 'massDriver',
  'lunarStorage',
];

/** 某个模板在建项目的规模合计。 */
function buildingSize(v: View, t: ProjectTemplateId): number {
  let x = 0;
  for (const p of v.active) if (p.template === t) x += p.size;
  return x;
}

/** 某个模板在建项目里最早的公开完工日（工期区间中点）离今天几天；没有在建的为 null。 */
function etaDaysOf(v: View, t: ProjectTemplateId): number | null {
  let best: number | null = null;
  for (const p of v.active) {
    if (p.template !== t) continue;
    const d = Math.max(0, projectEtaInterval(v.s, p).mid - v.s.day);
    if (best === null || d < best) best = d;
  }
  return best;
}

/**
 * 阶段三月面的规划读数（月面页、项目页的公开数）：“已有 + 在建”按建成算（基地立了项还没建成时，它自带的种子电源也算进发电）。
 * startDays = 月面开始运转还要几天：基地没建成时等基地，还没有产线产能时等最早的一条产线（公开工期区间中点）。
 */
interface LunarPlan {
  /** 规划可用率 = 自主度 × 掩体全覆盖的剂量因子（月夜按储能补足算：储能也按这份规划建）。 */
  avail: number;
  startDays: number;
  plantsKgPerYear: number;
  powerW: number;
  storageWh: number;
  shelterM3: number;
  driversKgPerYear: number;
  driversW: number;
  /** 满可用率时的倍增天数（lunar.lunarDoublingDays：月面页显示的数；M4 修复 G8 的月面倍增迭代让它变小）。 */
  doublingDays: number;
}

function lunarPlan(v: View): LunarPlan {
  const s = v.s, L = s.lunar;
  let plants = lunarPlantsKgPerYear(s);
  let plantEta: number | null = null;
  for (const x of REGOLITH_PLANTS) {
    plants += buildingSize(v, x.t);
    const e = etaDaysOf(v, x.t);
    if (e !== null && (plantEta === null || e < plantEta)) plantEta = e;
  }
  let startDays = 0;
  if (!L.base.built) startDays = etaDaysOf(v, 'lunarBase') ?? 0;
  if (!(lunarPlantsKgPerYear(s) > 0) && plantEta !== null && plantEta > startDays) startDays = plantEta;
  const drivers = buildingSize(v, 'massDriver');
  return {
    avail: lunarAutonomy(s) * DOSE_FACTOR_SHELTERED,
    startDays,
    plantsKgPerYear: plants,
    powerW: L.base.powerW + buildingSize(v, 'lunarSolarField') + (!L.base.built && activeOf(v, 'lunarBase').length > 0 ? LUNAR_BASE_SEED_POWER_W : 0),
    storageWh: L.base.storageWh + buildingSize(v, 'lunarStorage'),
    shelterM3: L.shelter.volumeM3 + buildingSize(v, 'lunarShelterTunnel'),
    driversKgPerYear: lunarDriverRatedKgPerYear(s) + drivers * DRIVER_KG_PER_YEAR,
    driversW: lunarDriverPowerW(s) + drivers * DRIVER_W,
    doublingDays: lunarDoublingDays(s),
  };
}

/** days 天后的产线产能，kg/年：已有 + 在建，从月面开始运转那天起按规划可用率倍增（自复制不快于 lunar.lunarDoublingDays）。 */
function plantsAt(lp: LunarPlan, days: number): number {
  const grow = days - lp.startDays;
  return grow > 0 ? lp.plantsKgPerYear * 2 ** ((lp.avail * grow) / lp.doublingDays) : lp.plantsKgPerYear;
}

/** 今后 days 天月面产出的物料，kg：产线（已有 + 在建）从月面开始运转那天起按规划可用率产出、倍增（plantsAt 的积分）。 */
function moonOutputKg(lp: LunarPlan, days: number): number {
  const grow = days - lp.startDays;
  if (!(grow > 0) || !(lp.avail > 0)) return 0;
  const T = lp.doublingDays / lp.avail;
  return ((lp.plantsKgPerYear * lp.avail) / DAYS_PER_YEAR) * (T / Math.LN2) * (2 ** (grow / T) - 1);
}

/** 产线产能 plants（kg/年）、投射器耗电 driversW 时基地要的发电，W：投射器先用电，产线每 kg/年 要 LUNAR_PLANT_W_PER_KG_PER_YEAR（lunar.ts）。 */
function lunarPowerNeedW(plants: number, driversW: number): number {
  return plants * LUNAR_PLANT_W_PER_KG_PER_YEAR + driversW;
}

/** SPS 年建造量，W/年：投射器（已有 + 在建）额定吞吐扣掉投射损失能造的 SPS × POLICY_P3_SPS_RATE_HEADROOM（建造量高于来料时只按来料造）。 */
function spsBuildRateWanted(lp: LunarPlan): number {
  return moonKgToSpsW(lp.driversKgPerYear) * POLICY_P3_SPS_RATE_HEADROOM;
}

/** 立项（规模够 PROJECT_MIN_COST_USD、没被科技锁住、同模板在建不超过 POLICY_P3_MAX_CONCURRENT 时）。返回是否发出。 */
function startLunar(v: View, out: Action[], t: ProjectTemplateId, size: number): boolean {
  if (!(size > 0) || templateCostUsd(t, size) < PROJECT_MIN_COST_USD) return false;
  if (techProjectLock(v.s, t) !== null || activeOf(v, t).length >= POLICY_P3_MAX_CONCURRENT) return false;
  out.push({ type: 'startProject', template: t, size, powerSource: null });
  return true;
}

/**
 * 阶段三的月面立项（buildout 域；见文件头「M4-I-b」）。第一次询问只立基地与产线种子（其余要按它们的公开工期规划，下一次询问再立）。
 * 之后：投射器、电源、掩体、储能各自在“POLICY_P3_TRIGGER_DAYS 天后的需要”超过已有 + 在建时立项，规模补到 POLICY_P3_AHEAD_DAYS 天后的需要。
 * 发出顺序：基地 → 电源 → 产线 → 掩体 → 投射器 → 储能。现金少而钱紧时不立新项目（储能和电源一起立：电源先于储能建成，月夜就打折）。
 */
function lunarBuildout(v: View, out: Action[], broke: boolean): void {
  const s = v.s;
  for (const p of v.active) {
    if (!P3_RUSH_TEMPLATES.includes(p.template)) continue;
    const want = v.cashTight ? 2 : 3;
    if (p.funding !== want) out.push({ type: 'setProjectFunding', projectId: p.id, level: want });
  }
  if (broke) return;
  const first = !startedOf(s, 'lunarBase');
  if (first) out.push({ type: 'startProject', template: 'lunarBase', size: 1, powerSource: null });
  // 产线种子（只立一次，三条按 SPS_NEED_PER_W 的配比；之后靠自复制）
  const seed: { t: ProjectTemplateId; size: number }[] = [];
  if (!REGOLITH_PLANTS.some((x) => startedOf(s, x.t))) {
    const total = POLICY_P3_SEED_DRIVERS * DRIVER_KG_PER_YEAR;
    for (const x of REGOLITH_PLANTS) seed.push({ t: x.t, size: Math.round((total * SPS_NEED_PER_W[x.k]) / SPS_MOON_KG_PER_W) });
  }
  if (first) { for (const x of seed) startLunar(v, out, x.t, x.size); return; }
  const lp = lunarPlan(v);
  for (const x of seed) lp.plantsKgPerYear += x.size;
  const capT = plantsAt(lp, POLICY_P3_TRIGGER_DAYS), capA = plantsAt(lp, POLICY_P3_AHEAD_DAYS);
  // 投射器：额定吞吐跟上产出（产能 × 可用率）
  let addDrivers = 0;
  if (lp.driversKgPerYear < capT * lp.avail) addDrivers = Math.ceil((capA * lp.avail - lp.driversKgPerYear) / DRIVER_KG_PER_YEAR);
  const driversW = lp.driversW + addDrivers * DRIVER_W;
  // 电源：产线 + 投射器（含这次要立的投射器）
  const powerA = lunarPowerNeedW(capA, driversW);
  const addPower = lp.powerW < lunarPowerNeedW(capT, driversW) ? powerA - lp.powerW : 0;
  const powerPlanned = lp.powerW + Math.max(0, addPower);
  // 掩体与储能按规划的发电（含这次要立的电源）。掩体再提前 POLICY_P3_SHELTER_LEAD_DAYS 天：它完工后还要掘进（掘进机台数跟着订下的体积走，
  // 新订的一份占总体积四成时约要 80 天才掘完），和电源同时完工的话，电源一并网覆盖率就掉下来，剂量因子和月夜因子一起打折。
  // 第一份掩体没有已掘的体积垫底，掘进机只够按订量约 207 天掘完：订 POLICY_P3_SHELTER_FIRST_MULT 倍，要的那部分几十天就掘出来
  // （基地一建成就有覆盖；掩体约 0.05 美元/W，多订的钱可以忽略）。
  const shelterNeedT = lunarPowerNeedW(plantsAt(lp, POLICY_P3_TRIGGER_DAYS + POLICY_P3_SHELTER_LEAD_DAYS), driversW) * LUNAR_SHELTER_M3_PER_W;
  const shelterA = Math.max(powerPlanned, lunarPowerNeedW(plantsAt(lp, POLICY_P3_AHEAD_DAYS + POLICY_P3_SHELTER_LEAD_DAYS), driversW))
    * LUNAR_SHELTER_M3_PER_W * (lp.shelterM3 > 0 ? 1 : POLICY_P3_SHELTER_FIRST_MULT);
  const addShelter = lp.shelterM3 < shelterNeedT ? shelterA - lp.shelterM3 : 0;
  // 储能也提前 POLICY_P3_STORAGE_LEAD_DAYS 天（和电源同一个模板工期、各自拖期，同时立的话约一半的时候储能晚于电源建成）
  const storageNeedT = lunarNightNeedWhAt(lunarPowerNeedW(plantsAt(lp, POLICY_P3_TRIGGER_DAYS + POLICY_P3_STORAGE_LEAD_DAYS), driversW));
  const storageA = lunarNightNeedWhAt(Math.max(powerPlanned, lunarPowerNeedW(plantsAt(lp, POLICY_P3_AHEAD_DAYS + POLICY_P3_STORAGE_LEAD_DAYS), driversW)));
  const addStorage = lp.storageWh < storageNeedT ? storageA - lp.storageWh : 0;
  if (addPower > 0) startLunar(v, out, 'lunarSolarField', Math.ceil(addPower));
  for (const x of seed) startLunar(v, out, x.t, x.size);
  if (addShelter > 0) startLunar(v, out, 'lunarShelterTunnel', Math.ceil(addShelter));
  if (addDrivers > 0) startLunar(v, out, 'massDriver', addDrivers);
  if (addStorage > 0) startLunar(v, out, 'lunarStorage', Math.ceil(addStorage));
}

/**
 * 阶段三的整流天线（buildout 域）：要的直流容量 = min((售电上限 + 自用) ÷ 并网效率, POLICY_P3_RECTENNA_LEAD_YEARS 年后的 SPS 发电能送到
 * 地面的直流)。售电上限读 SPS 卡上的 metrics.demandCapW，自用 = 自家地面机房开局之后新增的用电（sps.ts 的口径）；“几年后的发电”=
 * 现有 + 在途、在仓的套件 + min(年建造量 × 年数, 这几年月面产出的物料能造的 SPS)。比已有 + 在建多出 POLICY_P3_RECTENNA_STEP_SHARE 以上
 * 才立项，规模补到要的数。整流天线不在关键路径上、按造价算的人手又多：人手利用率高于 POLICY_P3_RECTENNA_MAX_LABOUR_UTIL 时先不立，
 * 免得人手卡住、拖慢月面项目。钱紧时不立。
 */
function rectennas(v: View, out: Action[], broke: boolean): void {
  const s = v.s;
  if (broke || v.cashTight || v.util.labour > POLICY_P3_RECTENNA_MAX_LABOUR_UTIL) return;
  const sp = s.orbital.sps, m = sp.metrics;
  // 这几年能新造的 SPS = min(年建造量 × 年数, 月面这几年产出的物料能造的)（年建造量按投射器的额定吞吐定，月夜、可用率打折后造不满）
  const kg = moonOutputKg(lunarPlan(v), POLICY_P3_RECTENNA_LEAD_YEARS * DAYS_PER_YEAR);
  const newW = Math.min(sp.buildRateWPerYear * POLICY_P3_RECTENNA_LEAD_YEARS, moonKgToSpsW(kg));
  const genW = m.generationW + m.kitsInTransitW + m.kitsInDepotW + newW;
  const beamDcW = genW * SPS_GEO_ECLIPSE_AVAILABILITY * SPS_ETA_SPACE * SPS_ETA_GROUND;
  const selfW = Math.max(0, s.ground.metrics.effectiveW - START.spacex.computePower.value);
  const want = Math.min(beamDcW, (m.demandCapW + selfW) / SPS_ETA_GRID);
  const planned = sp.rectennaW + buildingSize(v, 'rectenna');
  if (want > planned * (1 + POLICY_P3_RECTENNA_STEP_SHARE)) startLunar(v, out, 'rectenna', Math.ceil(want - planned));
}

/**
 * 地月货运份额（launchOps 域，阶段三）：一年里自复制新增的产能（plantsAt）要的“维生素”物资 × POLICY_P3_CARGO_MARGIN − 月面物资库存，
 * 按每次飞行送到月面的 kg（运力 ÷ 地月架次倍数，发射页的公开数）折成份额，按 POLICY_P3_CARGO_SHARE_STEP 向上取整，不超过
 * POLICY_P3_CARGO_SHARE_MAX。只在要的份额高于现行值、或低于现行值一格以上时改（免得每周来回改）。
 */
function lunarCargoShare(v: View): number {
  const s = v.s, L = s.launch;
  const cur = L.manifest.lunarCargo ?? 0;
  const lp = lunarPlan(v);
  const vitamins = (plantsAt(lp, DAYS_PER_YEAR) - lp.plantsKgPerYear) * LUNAR_VITAMIN_KG_PER_KG_YEAR;
  const need = vitamins * POLICY_P3_CARGO_MARGIN - s.lunar.cargo.stockKg;
  const perShare = (Math.min(starshipFlightsPerYearCap(s), starshipFleetFlightsPerYear(s)) * L.payloadClassKg.lunarCargo) / L.cislunarMultiplier;
  let want = need > 0 && perShare > 0 ? Math.ceil(need / perShare / POLICY_P3_CARGO_SHARE_STEP - 1e-9) * POLICY_P3_CARGO_SHARE_STEP : 0;
  if (want > POLICY_P3_CARGO_SHARE_MAX) want = POLICY_P3_CARGO_SHARE_MAX;
  want = Math.round(want * 1e6) / 1e6; // 份额是格子的整数倍，去掉浮点尾数
  return want > cur || want < cur - POLICY_P3_CARGO_SHARE_STEP - 1e-9 ? want : cur;
}

/**
 * 阶段三的玩家设置（setSpsBuildRate、setOptimusDeployment 不在任何业务域的行动表里，调度员不做）：
 *   SPS 年建造量 = spsBuildRateWanted，差超过 POLICY_P3_SPS_RATE_HYSTERESIS 才改；
 *   月面 Optimus：基地建成、三类种子产线都投产后，月面要的台数 = 产线（已有 + 在建）÷ 每台撑得起的产能（LUNAR_PLANT_KG_PER_YEAR_PER_OPTIMUS × 月面产出倍数）
 *   × POLICY_P3_OPTIMUS_MARGIN，折成占总存量的份额，按 POLICY_P3_OPTIMUS_SHARE_STEP 向上取整；高于现行值、或低于现行值一格以上时改
 *   （月面的不运回来，调低只是停运）。工厂拿其余份额（对外、闲置的份额不动）。
 */
function lunarSettings(v: View, out: Action[]): void {
  const s = v.s;
  const lp = lunarPlan(v);
  const rate = spsBuildRateWanted(lp);
  const cur = s.orbital.sps.buildRateWPerYear;
  if (Math.abs(rate - cur) > POLICY_P3_SPS_RATE_HYSTERESIS * Math.max(rate, cur)) out.push({ type: 'setSpsBuildRate', wPerYear: rate });
  if (!s.lunar.base.built) return;
  // 种子产线还有哪一类没投产（产能为 0、项目在建）时先不派：自复制按三类同比例长，缺的那一类长不出来，配比会歪（物料仓按 SPS 的配比要料）；
  // 也免得某一类单独投产、配比突然偏向它（invariants 的 I-6 现在按类核“(昨天 + 当天完工) × 自复制倍数”，完工当天的倍增已经算进去，不再误报；这道守卫保的是三类配比）。
  const pl = s.lunar.plants;
  const have: Record<'panel' | 'radiator' | 'structure', number> = { panel: pl.panelKgPerYear, radiator: pl.radiatorKgPerYear, structure: pl.structureKgPerYear };
  if (REGOLITH_PLANTS.some((x) => !(have[x.k] > 0) && activeOf(v, x.t).length > 0)) return;
  const o = s.optimus, d = o.deployment;
  const total = optimusStockTotal(o);
  const per = LUNAR_PLANT_KG_PER_YEAR_PER_OPTIMUS * techEffect(s, 'lunarProductivity');
  if (!(total > 0) || !(per > 0)) return;
  const need = (lp.plantsKgPerYear / per) * POLICY_P3_OPTIMUS_MARGIN;
  const room = 1 - d.external - d.idle;
  let want = Math.ceil(need / total / POLICY_P3_OPTIMUS_SHARE_STEP - 1e-9) * POLICY_P3_OPTIMUS_SHARE_STEP;
  want = Math.round(Math.min(room, want) * 1e6) / 1e6;
  if (want > d.lunar || want < d.lunar - POLICY_P3_OPTIMUS_SHARE_STEP - 1e-9) {
    out.push({ type: 'setOptimusDeployment', factory: room - want, external: d.external, lunar: want, idle: d.idle });
  }
}

/** 生产配置（production）之二：芯片订单与地面 / 在轨份额。 */
function chipOrders(v: View, out: Action[]): void {
  const s = v.s, c = s.chips;
  // 订单：配额；芯片卡而钱不紧时加到超配额上限（加价）
  let order = tight(v, 'chips') && !v.cashTight ? purchaseCapacityWPerYear(c) : c.quotaWPerYear;
  // 份额：按需求。在轨 = 产线一年要的芯片；地面 = 有电（含在路上的自建电源）而没装芯片的机位，加上在建机房的规模
  // （电力卡住时在建机房不算：建成了也没电）；阶段二起再加 Optimus 按年产目标一年要的机载芯片（C 包交接）。
  // 平台占比按规格档（orbital.busShareOf；ai1 就是 SAT_BUS_MASS_SHARE，阶段一逐位不变）。
  const o = s.orbital;
  const sats = Math.min(o.productionPerYear, o.lineCapacityPerYear);
  const orbitNeed = sats * s.orbital.design.massKg * (1 - busShareOf(s.orbital.design.sizeClass)) * s.orbital.design.computeShare * currentSatTech(s).computeWPerKg;
  let groundNeed = 0;
  for (const x of s.ground.sites) groundNeed += Math.max(0, Math.min(x.capacityW, x.gridW + x.selfPowerW + x.pendingSelfPowerW) - x.chipW);
  if (!tight(v, 'power')) for (const p of v.active) if (p.template === 'groundDataCenter') groundNeed += p.size;
  if (s.phase.current >= 2) groundNeed += optimusChipNeedWPerYear(s, optimusTargetPerYear());
  const total = orbitNeed + groundNeed;
  // 阶段二起订单按净需求下：净需求 = max(0, 需求 − Terafab 的产出)；钱紧时不超过配额，钱不紧时不超过外购上限（阶段一的“芯片卡住
  // 才加到上限”是二选一：外购上限比需求高时，压力读数显示不卡，订单就停在配额，产线按上限规划却拿不到芯片）。
  // 不以配额为下限（M4 修复 G1，R-31）：配额每年 ×1.35，阶段三出口需求约 7 GW/年时还按上百 GW/年订，芯片躺在库存里。
  if (s.phase.current >= 2) {
    const net = Math.max(0, total - terafabOutputWPerYear(c));
    order = v.cashTight ? Math.min(c.quotaWPerYear, net) : Math.min(purchaseCapacityWPerYear(c), net);
  }
  let orbital = total > 0 ? orbitNeed / total : c.split.orbital;
  if (orbitNeed > 0 && orbital < SAT_MIN_SHARE) orbital = SAT_MIN_SHARE;
  orbital = Math.round(orbital * 20) / 20; // 按 5% 取整，界面上的滑杆也是这个粒度
  // 阶段二起地面有需求时至少留 SAT_MIN_SHARE：份额为 0 的一方领不到公共库存（chips.takeChips），Optimus 会停产（C 包交接）
  if (s.phase.current >= 2 && groundNeed > 0 && orbital > 1 - SAT_MIN_SHARE) orbital = 1 - SAT_MIN_SHARE;
  // 份额为 0 的一方有需求时不等滞回（M4 修复 G1）：阶段一结束时地面机位都装满了，地面份额可以是 0；阶段二起 Optimus 要地面芯片，
  // 按需求算出的在轨份额压到 0.95，与 1 只差 0.05，小于 POLICY_SPLIT_HYSTERESIS，不改的话地面一瓦也领不到（修复时的一个变体里
  // 抽样线种子 6 因此缺了 14 天芯片）。地面这半只在阶段二起生效，阶段一逐位不变。
  const changeSplit = Math.abs(orbital - c.split.orbital) > POLICY_SPLIT_HYSTERESIS || (orbitNeed > 0 && c.split.orbital === 0)
    || (s.phase.current >= 2 && groundNeed > 0 && c.split.ground === 0);
  const changeOrder = Math.abs(order - c.orderWPerYear) > POLICY_ORDER_HYSTERESIS * Math.max(order, c.orderWPerYear);
  if (changeSplit || changeOrder) {
    const sp = changeSplit ? { ground: 1 - orbital, orbital } : { ...c.split };
    out.push({ type: 'setChipOrders', wattsPerYear: changeOrder ? order : c.orderWPerYear, split: sp });
  }
}

/**
 * 算力分配（computeAlloc，M4-F；设计 5.8）：阶段二起按边际价值分 现货出租 / 服务 / 训练，发 setComputeAllocation。
 * 阶段一什么都不发（调度方 R-7：阶段一的节奏基线不动，开局的服务 / 训练各半；这个域阶段一也不开放委托，见 oversight.domainUnavailableReason）。
 * 三项的边际价值，美元/(FLOP/s)/年（都是公开读数，compute.ts）：
 *   v_lease = 现货价（spotUsdPerFlopsYear），现货市场吃不下（rent.spotCapW）的部分为 0；
 *   v_serve = 服务每 FLOP/s 的年收入（serveUsdPerFlopsYear），需求吃满（serve.marketCapPerYear）以后的部分为 0；
 *   v_train = 训练的影子价（trainShadowUsdPerFlopsYear：TRAIN_SHADOW_PRICE_USD_PER_FLOPS_YEAR × 芯片折算；M4 修复 G1 去掉了
 *   × (1 + 落后前沿的量级)，见该函数）；
 *   回传带宽封顶（compute.sellableW）以外的部分，出租与服务的价值为 0。
 * 训练的价值随投入递减：Grok 的能力随训练算力的对数涨（research.grokGFromInputs），训练拿 T 瓦时每瓦的边际价值 = v_train × 可分配 / T。
 * 所以按价值从高到低填出租与服务：一项只填到它的价值仍高于训练的边际价值为止（累计卖出 ≤ 可分配 × (1 − v_train / v)），同时不超过
 * 它的市场容量和剩下的回传余量；其余给训练。现货与服务谁先填时，现在份额大的那一项占 POLICY_COMPUTE_ALLOC_SWITCH_MARGIN 的优势
 * （两者都线性挣钱，价值接近时不来回整块翻）。服务至少留 POLICY_COMPUTE_SERVE_MIN_SHARE（回传余量够的话）。出租与服务的份额按 1%
 * 向下取整（请求卖出的不超过回传余量），训练拿余数。三项里最大的变化超过 POLICY_COMPUTE_ALLOC_HYSTERESIS 才改；现在的分法要卖的
 * 超出了回传余量（余量缩了，或可分配的涨了）时不等滞回，马上改。
 */
function computeAlloc(v: View, out: Action[]): void {
  const s = v.s;
  if (s.phase.current < 2) return;
  const c = s.compute, m = c.metrics, a = c.alloc;
  const leased = Math.min(m.totalW, activeLeasedW(c)); // 合同功率（回传封顶砍掉的那部分也算，份额是按它之外的可分配算的）
  const rest = m.totalW - leased;
  if (!(rest > 0)) return;
  const vTrain = trainShadowUsdPerFlopsYear(s);
  const sv = c.serve;
  const lease = { v: spotUsdPerFlopsYear(s), capW: c.rent.spotCapW, w: 0 };
  // 需求吃满时的服务功率 = 现在的服务功率 × 需求 / 服务能力（服务能力与服务功率成正比）。
  const serve = { v: serveUsdPerFlopsYear(s), capW: sv.capacityPerYear > 0 ? (m.serveW * sv.marketCapPerYear) / sv.capacityPerYear : 0, w: 0 };
  const room = Math.max(0, sellableW(s) - leased);
  const serveFirst = serve.v * (a.serve >= a.lease ? POLICY_COMPUTE_ALLOC_SWITCH_MARGIN : 1)
    >= lease.v * (a.lease > a.serve ? POLICY_COMPUTE_ALLOC_SWITCH_MARGIN : 1);
  let sold = 0;
  for (const g of serveFirst ? [serve, lease] : [lease, serve]) {
    if (!(g.v > vTrain)) continue;
    let w = rest * (1 - vTrain / g.v) - sold;
    if (w > g.capW) w = g.capW;
    if (w > room - sold) w = room - sold;
    if (w > 0) { g.w = w; sold += w; }
  }
  const minServe = Math.min(POLICY_COMPUTE_SERVE_MIN_SHARE * rest, Math.max(0, room - lease.w));
  if (serve.w < minServe) serve.w = minServe;
  const floorPct = (x: number): number => Math.floor(x * 100 + 1e-9) / 100; // 1e-9：只吸收浮点误差
  let leaseShare = floorPct(lease.w / rest);
  let serveShare = Math.min(1 - leaseShare, floorPct(serve.w / rest));
  let trainShare = Math.max(0, Math.round((1 - leaseShare - serveShare) * 100) / 100);
  // M5-I5c：训练下限（grokTrainFloorShare）。按边际价值分出来的训练份额不够时，从后填的那一项（价值低的）先扣，再扣先填的那一项；
  // 服务不扣到 POLICY_COMPUTE_SERVE_MIN_SHARE 以下。下限不咬住时上面的分法原样不动。
  const floor = grokTrainFloorShare(s, rest);
  if (floor > trainShare) {
    let need = Math.round((floor - trainShare) * 100) / 100;
    const serveKeep = Math.min(serveShare, POLICY_COMPUTE_SERVE_MIN_SHARE);
    for (const k of serveFirst ? ['lease', 'serve'] as const : ['serve', 'lease'] as const) {
      const have = k === 'lease' ? leaseShare : serveShare - serveKeep;
      const cut = Math.max(0, Math.min(need, have));
      if (k === 'lease') leaseShare = Math.round((leaseShare - cut) * 100) / 100;
      else serveShare = Math.round((serveShare - cut) * 100) / 100;
      need -= cut;
    }
    trainShare = Math.max(0, Math.round((1 - leaseShare - serveShare) * 100) / 100);
  }
  const change = Math.max(Math.abs(leaseShare - a.lease), Math.abs(serveShare - a.serve), Math.abs(trainShare - a.train));
  const overRoom = (a.lease + a.serve) * rest > room * (1 + 1e-9);
  if (change > POLICY_COMPUTE_ALLOC_HYSTERESIS + 1e-9 || (overRoom && change > 1e-9)) { // 1e-9：份额是 1% 的整数倍，差正好 5% 不算超过
    out.push({ type: 'setComputeAllocation', lease: leaseShare, serve: serveShare, train: trainShare });
  }
}

/**
 * 训练份额的下限（M5-I5c；调度方 W-10、W-16），占可分配算力 rest（瓦）的份额，按 1% 向上取整；不需要时为 0。两个目标各有封顶，取大者
 * （都是界面上的公开读数）：
 *   能力目标（只在阶段二，封顶开局的训练份额 GROK_TRAIN_SHARE_START）：G 到 Optimus 能力系数的参考门槛（markets 校准里的公开常数，
 *     optimus.capabilityFactor 同一个数）+ POLICY_GROK_CAP_MARGIN_OOM——能力系数不到 100% 时 Optimus 的劳动打折，阶段二人手因此卡住；
 *   前沿目标（阶段二起，连续落后到第一次前沿预警 streakQ ≥ POLICY_FRONTIER_STREAK_Q 起；封顶 POLICY_GROK_TRAIN_FLOOR_MAX）：
 *     季度快照的前沿 G − (SIDEKICK_LEAD_OOM − POLICY_FRONTIER_MARGIN_OOM)——离配角线留出余量。M5 I5b 把它从阶段二、三延到阶段四至六（见文件头）。
 * G = G0 + log10(平滑训练算力 / 开局训练算力) + ln S_p / ln10（research.grokGFromInputs），所以让 G 到 G* 要的平滑训练算力是
 * 现在的平滑值 × 10^(G* − G)：这个乘积只看软件效率和目标，与平滑到哪儿无关，训练份额按它设下去不会因为 91 天的平滑来回过冲。
 * 换成份额：÷ (rest × 平均每瓦算力)（compute.summarizeCompute 的折算）。差距追回来、边际价值分出的训练已经够时，下限不再咬住，
 * 分配回到原来的规则。
 */
function grokTrainFloorShare(s: GameState, rest: number): number {
  const g = s.grok, m = s.compute.metrics;
  if (!(rest > 0) || !(m.totalW > 0) || !(m.totalFlops > 0) || !(g.trainFlopsSmooth > 0)) return 0;
  const restFlops = rest * (m.totalFlops / m.totalW);
  /** 让 G 到 target 要的训练份额（按 1% 向上取整），不超过 max。 */
  const shareFor = (target: number, max: number): number => {
    const share = (g.trainFlopsSmooth * Math.pow(10, target - g.G)) / restFlops;
    if (!(share > 0)) return 0;
    const up = Math.ceil(share * 100 - 1e-9) / 100;   // 1e-9：只吸收浮点误差
    return up < max ? up : max;
  };
  let floor = 0;
  if (s.phase.current === 2) floor = shareFor(marketCalibration().refStructuredPhysG + POLICY_GROK_CAP_MARGIN_OOM, GROK_TRAIN_SHARE_START);
  if (s.run.sidekick.streakQ >= POLICY_FRONTIER_STREAK_Q) {
    const f = shareFor(s.markets.snapshot.G - (SIDEKICK_LEAD_OOM - POLICY_FRONTIER_MARGIN_OOM), POLICY_GROK_TRAIN_FLOOR_MAX);
    if (f > floor) floor = f;
  }
  return floor;
}

/** 研究要缓解的需求。labour、optimus、lunar 是 M4-I 加的（阶段二的人手、Optimus 门槛；阶段三的月面）。 */
type ResearchNeed = 'launch' | 'orbital' | 'power' | 'chips' | 'cash' | 'grok' | 'labour' | 'optimus' | 'lunar' | 'safety';

/**
 * 每种需求能被哪些效果键缓解（按优先级）。发射：发射台周转（多飞）→ 失败率（少停飞）→ 整星比功率（同样的功率少发射质量）；
 * 在轨：整星比功率 → 卫星平台成本 → 抗辐射与壳层容量；资金：入轨成本、卫星平台成本、Starlink 容量、Grok 追赶（收入）、
 * 体力市场可卖份额、芯片能效（每瓦挣得多）、研究人力单价；芯片：能效、Terafab 良率爬坡（瓦数要靠 Terafab 项目）；
 * 人手：工厂 Optimus 的人年；Optimus 门槛：产线上限、召回率；月面：遥操作、月面产出、地月架次；
 * 安全：监督容量、风险累积速度、安全研究速度、读数噪声。
 * M4-I 补了芯片耐温 satRadiatorTempGainK（与散热板面密度同类：同样的散热少用质量）和 M4 的新键（G 包交接）。
 */
const RESEARCH_NEED_KEYS: Readonly<Record<ResearchNeed, readonly (TechEffectKey | TechBonusKey)[]>> = {
  launch: ['padTurnaround', 'launchFailure', 'satPanelWPerKg', 'satRadiatorKgPerM2', 'satRadiatorTempGainK', 'satComputeWPerKg'],
  orbital: ['satPanelWPerKg', 'satRadiatorKgPerM2', 'satRadiatorTempGainK', 'satComputeWPerKg', 'satBusCost', 'satRadHardening', 'shellCapacity', 'kesslerRisk'],
  power: ['selfPowerRate', 'gridQueue'],
  chips: ['chipEfficiency', 'terafabRamp'],
  cash: ['flightCost', 'satBusCost', 'starlinkCapacity', 'grokDiffusion', 'physSaleableShare', 'chipEfficiency', 'researcherCost'],
  grok: ['grokDiffusion', 'chipEfficiency', 'researcherCost'],
  labour: ['optimusLabor'],
  optimus: ['optimusLineCap', 'optimusRecallRate', 'optimusLabor'],
  lunar: ['teleopProductivity', 'lunarProductivity', 'cislunarMultiplier'],
  safety: ['oversightSlots', 'alignmentRiskRate', 'safetyResearch', 'signalNoise'],
};
/** 没有更具体的需求时的顺序：阶段一的门槛（发射、在轨）在前。 */
const RESEARCH_NEED_FALLBACK: readonly ResearchNeed[] = ['launch', 'orbital', 'cash', 'power', 'grok', 'chips', 'safety'];
/** 阶段二起接在兜底顺序后面的 M4 需求（阶段一不加：阶段一节点的研究顺序与 M3 相同）。 */
const RESEARCH_NEED_FALLBACK_M4: readonly ResearchNeed[] = ['optimus', 'labour', 'lunar'];
const BINDING_NEED: Readonly<Record<GroupConstraint, ResearchNeed>> = {
  cash: 'cash', chips: 'chips', power: 'power', launch: 'launch', labour: 'labour',
};
const WAIT_NEED: Readonly<Record<PhaseWaitKey, ResearchNeed | null>> = {
  reflightProject: 'launch', reflightFlights: 'launch', refuelProject: 'launch', refuelDemo: 'launch', satLine: 'orbital', satProduction: 'orbital',
  // M4 修复 G2（R-37）：阶段二的估计只给界面，不对应需求（阶段二原来没有估计；需求照旧由 THRESHOLD_NEED 按门槛顺序给，默认玩家逐位不变）
  orbitalLine: null, orbitalProduction: null, launchCapacity: null,
  optimusTarget: null, optimusCapacity: null, optimusLine: null, optimusRamp: null, optimusRecall: null, terafabModule: null,
  // M4-I-b：阶段三的三项都归月面（与 THRESHOLD_NEED 的 moonShare / spaceW 同一个需求，研究顺序不变）；G2 新加的“停了”与“等 ROB”同样归月面
  lunarBase: 'lunar', massDriverProject: 'lunar', lunarGrowth: 'lunar',
  lunarNoPlants: 'lunar', lunarOptimus: 'lunar', lunarPower: 'lunar', lunarCargo: 'lunar', spsZero: 'lunar', robWait: 'lunar',
};
/** 阶段门槛项（phases.phaseThresholds 的 key）→ 没达成时要缓解的需求。阶段一的门槛走 phaseWait（更细），这里管阶段二起。 */
const THRESHOLD_NEED: Readonly<Record<string, ResearchNeed>> = { orbitalW: 'orbital', optimus: 'optimus', moonShare: 'lunar', spaceW: 'lunar' };

/** 现在的需求，按先后：监督缺口 → 正在卡的一环 → 阶段门槛在等的 → 兜底顺序（去重）。 */
function researchNeeds(v: View): ResearchNeed[] {
  const s = v.s, o = s.oversight;
  const out: ResearchNeed[] = [];
  const add = (n: ResearchNeed | null | undefined): void => { if (n != null && !out.includes(n)) out.push(n); };
  if (o.unsupervisedSlots > 0 || o.risk > 0) add('safety');
  if (v.isBinding) add(BINDING_NEED[v.binding]);
  const w = phaseWait(s);
  if (w !== null) add(WAIT_NEED[w.key]);
  if (s.phase.current >= 2) for (const t of phaseThresholds(s)) if (!t.done) add(THRESHOLD_NEED[t.key]);
  for (const n of RESEARCH_NEED_FALLBACK) add(n);
  if (s.phase.current >= 2) for (const n of RESEARCH_NEED_FALLBACK_M4) add(n);
  return out;
}

/** 节点的排序键：最靠前的需求的名次、键在那张表里的名次、每人年的效果强度（|ln 倍数| 或加量 ÷ 工作量）。没有相关效果为 Infinity。 */
function researchRank(n: TechNodeDef, needs: readonly ResearchNeed[]): { need: number; key: number; strength: number } {
  let need = Infinity, key = Infinity, strength = 0;
  for (const e of n.effects) {
    for (let i = 0; i < needs.length && i <= need; i++) {
      const k = RESEARCH_NEED_KEYS[needs[i]].indexOf(e.key);
      if (k < 0) continue;
      const str = (e.mul !== undefined ? Math.abs(Math.log(e.mul)) : Math.abs(e.add ?? 0)) / Math.max(1, n.workPersonYears);
      if (i < need || k < key || (k === key && str > strength)) { need = i; key = k; strength = str; }
      break;
    }
  }
  return { need, key, strength };
}

/**
 * 正在研究的节点：现行队列里第一个能投研究量（tech.techPreResearchable，含预研）的节点，有进度时就是它（研究量落在它身上）；
 * 没有为 null。可重复节点不算（它们只排在队尾，见 desiredResearchQueue）。阶段一里队首总是当前阶段的节点，与 M3 的判断相同。
 */
function researchInProgress(s: GameState): TechNodeDef | null {
  for (const id of s.tech.queue) {
    const n = techNode(id);
    if (n && techPreResearchable(s, n)) return (s.tech.progress[id] ?? 0) > 0 && !s.tech.done.includes(id) ? n : null;
  }
  return null;
}

/** 节点要先研究完才能立某个项目（unlocksProject：环评扩容、质量投射器、月面掩体）。 */
const unlocksAProject = (n: TechNodeDef): boolean => n.unlocksProject !== undefined && n.unlocksProject.length > 0;

/**
 * 想要的研究队列（见文件头「自动研究」与「M4-I」）。候选 = 研究承载、没锁定、所属阶段 ≤ 当前阶段 + 1、没做完也没预研完、前置都已
 * 完成（或已预研）或也在候选里的节点。分两组：当前阶段的在前（效果马上生效），下一阶段的（预研）在后；每组里做到一半的节点最先，
 * 然后是要先研究才能立项的节点，再按需求排。最后是可重复节点的下一级（排在队尾；做到一半时就算队列满了也留在最后一格）。
 * 阶段一里当前阶段那组的顺序与 M3 相同。
 */
function desiredResearchQueue(v: View): string[] {
  // 同一个 View（一次策略调用）里状态不变，researchSpend、autoResearch、研发自动化的询问各算一遍会得到同一个队列：只算一次
  if (v.researchQueue === null) v.researchQueue = computeDesiredResearchQueue(v);
  return v.researchQueue;
}

/**
 * 默认策略排进研究队列的节点最多到哪个阶段：当前阶段 + 1（预研下一阶段），但阶段三不预研阶段四的节点（M5 I5a，W-1）。
 * 理由：阶段四至六的节点工作量很小（TECH_PHASE_WORK_MULT ×10），进阶段四后几天到几周就做完，预研省不了时间；默认策略在阶段三
 * 也不发种子（阶段三的默认策略归 I5c），预研只会把阶段三的研究量从月面倍增迭代挪走、改动阶段一至三的基线。玩家照样可以在阶段三预研。
 */
function maxResearchNodePhase(phase: number): number {
  return phase === LUNAR_PHASE ? phase : phase + 1;
}

/** Neuralink 的三个研究节点（data/tech.ts，按等级先后）：Neuralink 优先时排在研究队列最前（M5 I5b）。 */
const NEURALINK_NODES: readonly string[] = ['neuralinkL2', 'neuralinkL3', 'neuralinkL4'];
/** 人机共生结局的前提节点（meta.stepEndings 读 Neuralink 4 级）：默认策略不排它（M5 I5b，设计 14.1）。 */
const SYMBIOSIS_NODE = 'neuralinkL4';

function computeDesiredResearchQueue(v: View): string[] {
  const s = v.s, t = s.tech, phase = s.phase.current;
  const have = (id: string): boolean => t.done.includes(id) || t.preResearched.includes(id);
  const cand = new Map<string, TechNodeDef>();
  const maxPhase = maxResearchNodePhase(phase);
  const nlFirst = KNOBS.neuralinkFirst;
  for (let grew = true; grew;) {
    grew = false;
    for (const n of TECH_NODES) {
      // Neuralink 优先时 Neuralink 节点照常预研下一阶段（阶段三也预研 neuralinkL3）；默认不排共生的前提 neuralinkL4（M5 I5b，见文件头）
      const nl = nlFirst && NEURALINK_NODES.includes(n.id);
      if (cand.has(n.id) || n.locked || n.carrier.kind !== 'research' || n.phase > (nl ? phase + 1 : maxPhase) || have(n.id) || n.approach !== undefined) continue;
      if (n.id === SYMBIOSIS_NODE && !nlFirst) continue;
      if (n.prereqs.every((p) => have(p) || cand.has(p))) { cand.set(n.id, n); grew = true; }
    }
  }
  const needs = researchNeeds(v);
  const ranked = [...cand.values()].map((n, i) => ({ n, i, r: researchRank(n, needs) }));
  // 两个 Infinity 相减是 NaN（假值），自然落到下一个比较键
  ranked.sort((a, b) => (unlocksAProject(a.n) ? 0 : 1) - (unlocksAProject(b.n) ? 0 : 1)
    || a.r.need - b.r.need || a.r.key - b.r.key || b.r.strength - a.r.strength || a.i - b.i);
  const order: string[] = [];
  const place = (n: TechNodeDef): void => {
    if (order.includes(n.id)) return;
    for (const p of n.prereqs) { const pn = cand.get(p); if (pn) place(pn); }
    order.push(n.id);
  };
  // Neuralink 优先（共生变体）：Neuralink 节点排在最前（前置跟着排在它前面）
  if (nlFirst) for (const id of NEURALINK_NODES) { const n = cand.get(id); if (n) place(n); }
  // 做到一半的节点先做完再换（瓶颈来回切换时不让研究量散落在几个半成品上）；下一阶段的半成品排在当前阶段的节点之后
  const prog = researchInProgress(s);
  for (const next of [false, true]) {
    if (prog !== null && cand.has(prog.id) && (prog.phase > phase) === next) place(prog);
    for (const x of ranked) if ((x.n.phase > phase) === next) place(x.n);
  }
  // G8：向物理极限收敛的可重复节点（所属阶段已到、能投研究量），按 2^已做级数 升序；有的话给它们至少留一格
  const reps: TechNodeDef[] = [];
  for (const n of TECH_NODES) if (n.approach !== undefined && n.phase <= phase && techPreResearchable(s, n)) reps.push(n);
  const rank = (n: TechNodeDef): number => techNodeWork(s, n) / techNodeBaseWork(n);
  reps.sort((a, b) => rank(a) - rank(b));   // 稳定排序：同级按表序
  const cap = reps.length > 0 ? TECH_QUEUE_MAX - 1 : TECH_QUEUE_MAX;
  const q = order.slice(0, cap);
  // 可重复节点的下一级（已完成、没到上限、所属阶段已到；G 包交接：原来做完第一级就被换出队列，留下半截进度）
  for (const n of TECH_NODES) {
    if (!n.repeatable || n.approach !== undefined || !t.done.includes(n.id) || !techPreResearchable(s, n) || q.includes(n.id)) continue;
    if (q.length < cap) q.push(n.id);
    else if ((t.progress[n.id] ?? 0) > 0) q[q.length - 1] = n.id;
  }
  for (const n of reps) if (q.length < TECH_QUEUE_MAX) q.push(n.id);
  return q;
}

/**
 * 自动研究（autoResearch）：按当前瓶颈和阶段门槛排研究队列（见文件头），队列与目标不同才发一个 setResearchQueue。
 * 委托了这个域时由调度员代做（同一套规则）。
 */
function autoResearch(v: View, out: Action[]): void {
  const want = desiredResearchQueue(v);
  const cur = v.s.tech.queue;
  if (want.length !== cur.length || want.some((id, i) => id !== cur[i])) out.push({ type: 'setResearchQueue', queue: want });
}

/**
 * 研究支出（玩家的预算，不是业务域）：开局水平，研发自动化宣布以后乘 WM_AR_SURGE_MULT；现金少而钱紧时降到 POLICY_RESEARCH_TIGHT_SHARE 倍，
 * 已经降过的（现行支出不高于降后的水平）要等钱不紧了才恢复（免得每周来回改）。研发自动化那一刻还在开局水平的，不算降过。
 * 排不出队列时降到 POLICY_RESEARCH_IDLE_SHARE 倍的维持水平，不随研发自动化加码，也不等钱紧；有新节点可排后自动恢复。
 * M4-I 起队列含下一阶段的预研节点和可重复节点的下一级（调度方 R-8），所以当前阶段的树做完不再降：要当前与下一阶段的树都做完、
 * 可重复节点也到了上限才降。
 */
function researchSpend(v: View, out: Action[]): void {
  const s = v.s, cur = s.grok.researchUsdPerYear;
  const full = GROK_RESEARCH_USD_PER_YEAR_START * (s.events.announced.includes('ms:AR') ? WM_AR_SURGE_MULT : 1);
  const cut = full * POLICY_RESEARCH_TIGHT_SHARE;
  const wasCut = cur <= cut * (1 + POLICY_RESEARCH_SPEND_HYSTERESIS);
  let want = v.cashTight && (v.cashLow || wasCut) ? cut : full;
  const idle = GROK_RESEARCH_USD_PER_YEAR_START * POLICY_RESEARCH_IDLE_SHARE;
  if (want > idle && desiredResearchQueue(v).length === 0) want = idle;
  if (Math.abs(cur - want) > POLICY_RESEARCH_SPEND_HYSTERESIS * want) out.push({ type: 'setResearchSpend', usdPerYear: want });
}

/** 默认策略要的“自动研究”委托：档位，和为它准备的治理团队年预算（美元/年）。 */
interface AutoResearchPlan {
  autonomy: Autonomy;
  governanceUsdPerYear: number;
}

/**
 * 自动研究的委托（自动玩家自己的决定，不是业务域；见文件头「监督」）。不该管时返回 null（不碰现状）：没解锁“调度员”或“自动研究”、
 * 还没越过研发自动化（之前委托拿不到提速，只占格），或者对齐风险已到事故线而现在没委托（有委托就可能出事，不新委托）。
 * 档位从完全自主往下找：其余委托的占用 + 这一档的占用，乘 (1 + POLICY_AUTORESEARCH_HEADROOM)，放得进现有治理预算（至少补到下限）
 * 的容量就算放得下；放不下就算要补多少治理预算（governanceBudgetForCapacity），不超过上限就补，超过就试低一档。上限：现金少而钱紧时
 * 是现有预算（不补），否则是受管资金池平滑年营收的 POLICY_GOVERNANCE_MAX_REVENUE_SHARE（不低于现有预算）。
 * D5a（D5b 3.8）：放得下之外，这一档下（按这一档要的治理预算算容量、岗位照现在的份额）的风险均衡值 r* 还要不超过 POLICY_AR_RISK_EQ_MAX；
 * 比现在的档高时上限再乘 (1 − POLICY_AR_RISK_EQ_RAISE_MARGIN)，免得在线上来回改档。一档都不行就收回。
 */
function autoResearchPlan(v: View): AutoResearchPlan | null {
  const s = v.s, o = s.oversight;
  if (!techUnlocked(s, 'dispatcher') || !techUnlocked(s, 'autoResearch') || !pastResearchAutomation(s)) return null;
  const cur = o.delegations.autoResearch.autonomy;
  if (cur === 0 && o.risk >= ALIGNMENT_INCIDENT_RISK) return null;
  // “其余”不含岗位交给 Grok 占的格：自动研究先选档，岗位交给 Grok 只用剩下的余格（jobsToGrokPlan；阶段一份额为 0，与 M3 相同）
  const others = oversightUsage(s) - domainSlots(s, 'autoResearch') - jobsToGrokSlots(s);
  const govBase = Math.max(o.governanceUsdPerYear, POLICY_GOVERNANCE_USD_PER_YEAR);
  const capBase = capacityWithGovernance(s, govBase);
  const govMax = v.cashTight && v.cashLow ? govBase : Math.max(govBase, POLICY_GOVERNANCE_MAX_REVENUE_SHARE * governedRevenuePerYear(s));
  const top = Math.min(MAX_AUTONOMY, KNOBS.autoResearchMaxAutonomy);   // 旋钮（I5b）：默认 MAX_AUTONOMY
  for (let a = top; a >= 1; a--) {
    const need = (others + autoResearchSlots(s, a)) * (1 + KNOBS.capacityHeadroom);
    let gov = govBase;
    if (need > capBase) {
      const g = governanceBudgetForCapacity(s, need);
      if (g > govMax) continue;
      if (g > govBase) gov = g;
    }
    const lim = POLICY_AR_RISK_EQ_MAX * (a > cur ? 1 - POLICY_AR_RISK_EQ_RAISE_MARGIN : 1);
    const cap = capacityWithGovernance(s, gov);
    if (riskEquilibriumIf(s, a, o.jobsToGrok.share, cap) > lim) continue;
    if (KNOBS.exposureMax < Infinity && exposureShareIf(s, a, o.jobsToGrok.share, cap) > KNOBS.exposureMax) continue;
    return { autonomy: a as Autonomy, governanceUsdPerYear: gov };
  }
  return { autonomy: 0, governanceUsdPerYear: govBase };
}

/**
 * 监督（玩家的预算与自动研究的委托；见文件头「监督」）：自动研究按 autoResearchPlan 委托或改档，其余业务域一概不碰；
 * 有业务域委托出去（含这次要委托的自动研究）或风险不为 0 时，治理团队与安全研究的年预算补到下限，治理团队再补到自动研究要的数，
 * 只往上补；没有委托、风险为 0 时不花这笔钱。先发预算再发委托（当天的监督步进先花治理预算再算容量，委托第一天就有人看着）。
 */
function oversight(v: View, out: Action[]): void {
  const s = v.s, o = s.oversight;
  const plan = autoResearchPlan(v);
  const jobs = jobsToGrokPlan(v, plan);
  const ds = deepSpacePlan(v);   // M5 I5a：阶段 ≥ 4 才有（深空作业的委托）；阶段一至三为 null
  let delegated = (plan !== null ? plan.autonomy > 0 : isDelegated(s, 'autoResearch')) || jobs > 0 || (ds !== null && ds.autonomy > 0);
  for (let i = 0; i < DELEGATION_DOMAINS.length && !delegated; i++) {
    const d = DELEGATION_DOMAINS[i];
    if (d !== 'autoResearch' && isDelegated(s, d)) delegated = true;
  }
  if (delegated || o.risk > 0) {
    let gov = Math.max(o.governanceUsdPerYear, POLICY_GOVERNANCE_USD_PER_YEAR);
    if (plan !== null && plan.governanceUsdPerYear > gov) gov = plan.governanceUsdPerYear;
    if (ds !== null && ds.governanceUsdPerYear > gov) gov = ds.governanceUsdPerYear;
    const safety = safetyBudgetTarget(s);
    if (gov !== o.governanceUsdPerYear || safety !== o.safetyUsdPerYear) {
      out.push({ type: 'setOversightBudget', governanceUsdPerYear: gov, safetyUsdPerYear: safety });
    }
  }
  if (plan !== null && plan.autonomy !== o.delegations.autoResearch.autonomy) {
    out.push({ type: 'setDelegation', domain: 'autoResearch', autonomy: plan.autonomy });
  }
  if (ds !== null && ds.autonomy !== o.delegations.deepSpace.autonomy) {
    out.push({ type: 'setDelegation', domain: 'deepSpace', autonomy: ds.autonomy });
  }
  if (jobs !== o.jobsToGrok.share) out.push({ type: 'setJobsToGrok', share: jobs });
}

/**
 * 安全研究的年预算（D5a，D5b 3.8）：max(POLICY_SAFETY_USD_PER_YEAR, 受管营收 × min(POLICY_SAFETY_REVENUE_SHARE_MAX,
 * POLICY_SAFETY_REVENUE_SHARE × POLICY_SAFETY_RAISE_ON_INCIDENT^已出的事故数))。只往上补；目标高出现行预算 POLICY_SAFETY_HYSTERESIS 以上才改
 * （营收每周都在涨，不每周发一次预算）。
 */
function safetyBudgetTarget(s: Readonly<GameState>): number {
  const o = s.oversight, cur = o.safetyUsdPerYear;
  const share = safetyShareFor(s);   // M5 I5a：阶段 ≥ 4 风险投影报警时多加一档（阶段一至三同原式）
  const want = Math.max(POLICY_SAFETY_USD_PER_YEAR, share * governedRevenuePerYear(s));
  if (want > cur * (1 + POLICY_SAFETY_HYSTERESIS)) return want;
  return cur > POLICY_SAFETY_USD_PER_YEAR ? cur : POLICY_SAFETY_USD_PER_YEAR;
}

/**
 * 岗位交给 Grok 的份额（M4-I；设计 10.1：认知类可做份额 > 0.5 且监督有余格时先交一半，再交全部）。阶段一不碰（返回现值）。
 * 余格 = 治理预算（自动研究要补的照算）下的容量 −（其余委托 + 自动研究按这次计划的一档）的占用，同样留 POLICY_AUTORESEARCH_HEADROOM
 * 的余量（自动研究先选档，见 autoResearchPlan）。每次最多升一档（POLICY_JOBS_TO_GROK_STEP）：升档要门槛够（oversight.jobsToGrokAllowed）、
 * 对齐风险没到事故线，D5a 起还要升档后的风险均衡值（自动研究按这次计划的档）不超过 POLICY_AR_RISK_EQ_MAX × (1 − POLICY_AR_RISK_EQ_RAISE_MARGIN)
 * （岗位不挤掉自动研究：同一条上限，自动研究先选档）；现在的份额放不下就一档档降到放得下。只用现有容量，不为它另补治理预算。
 */
function jobsToGrokPlan(v: View, plan: AutoResearchPlan | null): number {
  const s = v.s, o = s.oversight, cur = o.jobsToGrok.share;
  if (s.phase.current < 2) return cur;
  const ar = plan !== null ? domainSlotsAt(s, 'autoResearch', plan.autonomy) : domainSlots(s, 'autoResearch');
  const base = oversightUsage(s) - jobsToGrokSlots(s) - domainSlots(s, 'autoResearch') + ar;
  const gov = Math.max(o.governanceUsdPerYear, POLICY_GOVERNANCE_USD_PER_YEAR, plan !== null ? plan.governanceUsdPerYear : 0);
  const cap = capacityWithGovernance(s, gov);
  const fits = (sh: number): boolean => (base + jobsToGrokSlots(s, sh)) * (1 + KNOBS.capacityHeadroom) <= cap;
  const arTier = plan !== null ? plan.autonomy : o.delegations.autoResearch.autonomy;
  const riskOk = (sh: number): boolean =>
    riskEquilibriumIf(s, arTier, sh, cap) <= POLICY_AR_RISK_EQ_MAX * (1 - POLICY_AR_RISK_EQ_RAISE_MARGIN);
  // 旋钮（I5b）：份额上限 KNOBS.jobsToGrokMax（默认 1）与看不住占比上限 KNOBS.exposureMax（默认不看）；默认值下与原规则逐位相同
  const limOk = (sh: number): boolean => sh <= KNOBS.jobsToGrokMax + 1e-9
    && (KNOBS.exposureMax === Infinity || exposureShareIf(s, arTier, sh, cap) <= KNOBS.exposureMax);
  let want = cur;
  const up = Math.min(1, cur + POLICY_JOBS_TO_GROK_STEP);
  if (up > cur && o.risk < ALIGNMENT_INCIDENT_RISK && jobsToGrokAllowed(s) && fits(up) && riskOk(up) && limOk(up)) want = up;
  while (want > 0 && (!fits(want) || !limOk(want))) want = Math.max(0, want - POLICY_JOBS_TO_GROK_STEP);
  return want;
}

function finance(v: View, out: Action[]): void {
  const s = v.s, f = s.finance;
  // 份额按各线近期需求（加下限），只在钱不够分时起作用（Optimus 的单位成本记经营成本，不占 projects 线额度，R-23）
  const d: Record<CapexLine, number> = { ...f.budget.demandSmooth };
  let tot = 0;
  for (const k of CAPEX_LINES) tot += d[k];
  if (tot > 0) {
    const raw: Record<string, number> = {};
    let sum = 0;
    for (const k of CAPEX_LINES) { raw[k] = Math.max(POLICY_ALLOCATION_FLOOR, d[k] / tot); sum += raw[k]; }
    const alloc = {} as CapitalAllocation;
    let acc = 0;
    CAPEX_LINES.forEach((k, i) => {
      const x = i === CAPEX_LINES.length - 1 ? 1 - acc : Math.round((raw[k] / sum) * 1000) / 1000;
      alloc[k] = x; acc += x;
    });
    let diff = 0;
    for (const k of CAPEX_LINES) diff = Math.max(diff, Math.abs(alloc[k] - f.allocation[k]));
    if (diff > POLICY_ALLOCATION_HYSTERESIS && alloc[CAPEX_LINES[CAPEX_LINES.length - 1]] >= 0) {
      out.push({ type: 'setCapitalAllocation', allocation: alloc });
    }
  }
  // 现金少而钱紧：先发债（利率不太高时），借不到再增发（审查期内不能增发）。阶段二起钱紧就借，不等现金少：阶段二前段卡在钱上，
  // 在轨算力每年的经营现金流约是每瓦造价的一半，远高于借钱的利率（POLICY_DEBT_MAX_RATE 以上不借，杠杆上限照 economy 的规则）。
  if (v.cashTight && (v.cashLow || s.phase.current >= 2)) {
    const e = 'spacex'; // 受管资金池的主体（合并后现金进 group，债务仍记在 SpaceX 名下）
    const room = debtCapacity(s, e);
    if (room > 0 && entityDebtRate(s, e) < POLICY_DEBT_MAX_RATE) {
      out.push({ type: 'issueDebt', entity: e, usd: room * POLICY_DEBT_DRAW_SHARE });
    } else if (!isMergerReview(s)) {
      const er = equityRoom(s, e);
      if (er > 0) out.push({ type: 'raiseEquity', entity: e, usd: er * POLICY_EQUITY_DRAW_SHARE });
    }
  }
  if (s.phase.current >= LUNAR_PHASE) boringFunding(v, out);
}

/**
 * 阶段三（M4-I-b）：月面掩体由 Boring 出钱（模板 unit = 'boring'），Boring 的现金池不跟集团合并，开局 30 亿美元的 D 轮花完以后掩体就停工
 * （掩体覆盖率掉下来，剂量因子和月夜因子一起打折）。Boring 的现金少于在建项目 POLICY_P3_BORING_LOW_DAYS 天的日费用时，从受管资金池
 * 按关联交易（供货结算：SpaceX 付 Boring 的掘进款）补到 POLICY_P3_BORING_RESERVE_DAYS 天，不超过当年关联交易额度的余量（超额要罚款、
 * 扣信誉）；额度用完时差的部分由 Boring 私募（每季度上限见 economy.equityRoom）。读的都是公开数：项目的计划费用与资金档、Boring 的
 * 现金与估值、当年关联交易累计。
 */
function boringFunding(v: View, out: Action[]): void {
  const s = v.s;
  let daily = 0;
  for (const p of v.active) if (p.funding > 0 && projectEntity(p) === 'boring') daily += projectDailyCostUsd(p);
  const have = cashOf(s, 'boring');
  if (!(daily > 0) || have >= daily * POLICY_P3_BORING_LOW_DAYS) return;
  const need = daily * POLICY_P3_BORING_RESERVE_DAYS - have;
  const room = RELATED_PARTY_LIMIT_USD_PER_YEAR - s.finance.relatedParty.yearUsd;
  const usd = Math.min(need, room, cashOf(s, 'spacex'));
  if (usd > 0) out.push({ type: 'relatedPartyTransfer', from: 'spacex', to: 'boring', usd, kind: 'supply' });
  // 当年的关联交易额度用完了：Boring 自己私募补上（每季度最多估值的 PRIVATE_ROUND_MAX_SHARE，economy.equityRoom）
  const rest = need - Math.max(0, usd);
  const er = rest > 0 ? equityRoom(s, 'boring') : 0;
  if (er > 0) out.push({ type: 'raiseEquity', entity: 'boring', usd: Math.min(rest, er) });
}

// ============================================================================
// M5 I5a：阶段四至六（小行星带、水星、套娃脑、深空作业的委托；见文件头「M5 I5a」）
// ============================================================================

/** 阶段四起才有的这几段在阶段一至三一律返回空（阶段一至三逐位不变）。 */
const LATE_PHASE = 4;

/**
 * 默认策略的旋钮（工具与测试用，I5b 策略变体的切入点）。默认值就是 balance 里的常数，默认策略逐位不变；sim 里没有代码改它。
 * 委托出去的域由调度员调 DOMAIN_POLICIES，同样读这里（研究队列的 neuralinkFirst、深空作业的 beltSeedKg），所以要让变体对“自己做”
 * 和“委托”两种情形都生效，整局要在 withPolicyKnobs 里跑（policyVariants.withVariant、tools/endings 这样做）。
 * 下面除 beltSeedKg、neuralinkFirst 外都只在玩家自己的那几段（监督的预算与委托、岗位交给 Grok）里读，调度员碰不到。
 */
export interface PolicyKnobs {
  /** 小行星带的种子规模，kg（默认 POLICY_BELT_SEED_KG；设计 9.3 第 4 条的种子规模敏感性改它）。 */
  beltSeedKg: number;
  /**
   * Neuralink 优先（共生变体，设计 14.1 / 补充 B 3.8）：neuralinkL2…L4 排在研究队列最前（阶段三也预研 neuralinkL3）。
   * 默认 false：照默认策略的规则排，并且**不排 neuralinkL4**（设计 14.1：戴森 = 默认策略“不研究 neuralinkL4”）。
   */
  neuralinkFirst: boolean;
  /** 自动研究委托的最高档（默认 MAX_AUTONOMY；共生变体 1）。 */
  autoResearchMaxAutonomy: number;
  /** 岗位交给 Grok 的最高份额（默认 1；共生变体 0 = 不交）。现有份额高于它时一档档降下来。 */
  jobsToGrokMax: number;
  /** 安全研究占受管营收的起步份额（默认 POLICY_SAFETY_REVENUE_SHARE；每出一次事 ×POLICY_SAFETY_RAISE_ON_INCIDENT，到 POLICY_SAFETY_REVENUE_SHARE_MAX 为止）。 */
  safetyRevenueShare: number;
  /** 委托选档时的容量余量：占用 × (1 + 它) 放得进容量才算放得下（默认 POLICY_AUTORESEARCH_HEADROOM；设计 14.1 的共生“委托 ≤ 容量 × 0.8”）。 */
  capacityHeadroom: number;
  /**
   * 选档时看不住占比（oversight.exposureShare 的口径，共生窗口读的就是它的 52 周均值）的上限：自动研究、岗位、深空的档只取放得下的
   * （默认 Infinity = 不看，只看风险均衡值）。共生变体取共生线 SYMBIOSIS_UNSUP_SHARE_MAX × POLICY_SYMBIOSIS_EXPOSURE_MARGIN（稳态预算）。
   * 深空没有一档放得下时仍取 1 档（同风险规则的退路）。
   */
  exposureMax: number;
  /** 深空作业委托的目标档（默认 POLICY_DEEPSPACE_AUTONOMY）。 */
  deepSpaceAutonomy: number;
}
const KNOBS: PolicyKnobs = {
  beltSeedKg: POLICY_BELT_SEED_KG,
  neuralinkFirst: false,
  autoResearchMaxAutonomy: MAX_AUTONOMY,
  jobsToGrokMax: 1,
  safetyRevenueShare: POLICY_SAFETY_REVENUE_SHARE,
  capacityHeadroom: POLICY_AUTORESEARCH_HEADROOM,
  exposureMax: Infinity,
  deepSpaceAutonomy: POLICY_DEEPSPACE_AUTONOMY,
};

/** 在旋钮临时取 k 的情况下跑 f（跑完还原，抛错也还原）。 */
export function withPolicyKnobs<T>(k: Readonly<Partial<PolicyKnobs>>, f: () => T): T {
  const saved: PolicyKnobs = { ...KNOBS };
  Object.assign(KNOBS, k);
  try {
    return f();
  } finally {
    Object.assign(KNOBS, saved);
  }
}

/** 当前的旋钮（副本；测试与工具读）。 */
export function policyKnobs(): Readonly<PolicyKnobs> {
  return { ...KNOBS };
}

/**
 * 拖船（buildout 域，阶段 ≥ 4）：种子还没发完、没有拖船运力也没在建时立一个，规模让种子在 POLICY_BELT_TUG_LOAD_DAYS 天内装完
 * （按种子走的航线的拖船倍数）；钱不紧就加急（拖船在阶段四开头的关键路径上：没有它种子发不出去）。
 */
function beltTugBuildout(v: View, out: Action[]): void {
  const s = v.s;
  if (s.phase.current < LATE_PHASE) return;
  const tugs = activeOf(v, 'beltTug');
  for (const p of tugs) {
    const want = v.cashTight ? 2 : 3;
    if (p.funding !== want) out.push({ type: 'setProjectFunding', projectId: p.id, level: want });
  }
  if (tugs.length > 0 || s.belt.tugKgPerYear > 0 || doneOf(s, 'beltTug') || s.belt.cum.seedsKg >= KNOBS.beltSeedKg) return;
  const size = Math.ceil((KNOBS.beltSeedKg * routeTugMult(POLICY_BELT_SEED_ROUTE) * DAYS_PER_YEAR) / POLICY_BELT_TUG_LOAD_DAYS);
  out.push({ type: 'startProject', template: 'beltTug', size, powerSource: null });
}

/** 下一轮开始时的 K：进行中这一轮交付之后（坏工厂也复制），加上已经到了、等着并入的种子，kg。 */
function fleetKgNext(f: FleetPublicView, outMult: number): number {
  const c = f.cycle;
  return (c !== null ? f.fleetKg * (1 + c.share * REPL_YIELD * outMult) : f.fleetKg) + f.pendingKg;
}

/** 进行中这一轮结束时的产品投入，kg（只有好工厂出产品；没有进行中的一轮为 0）。 */
function fleetProductNow(f: FleetPublicView, outMult: number): number {
  const c = f.cycle;
  return c !== null ? f.fleetKg * (1 - f.defectShare) * (1 - c.share) * outMult : 0;
}

const near = (a: number, b: number): boolean => Math.abs(a - b) <= POLICY_DEEPSPACE_SPLIT_HYSTERESIS;

/** 水星舰队（含待并入与在途种子）的质量，kg。 */
function mercuryFleetTotalKg(s: GameState): number {
  const f = s.swarm.fleet;
  let kg = f.fleetKg + f.pendingKg;
  for (const x of s.swarm.seeds) kg += x.kg;
  return kg;
}

/**
 * 小行星带（deepSpace 域，阶段 ≥ 4；读 beltPublicView 与公开后验）。
 *   种子：拖船好了就按 POLICY_BELT_SEED_KG（旋钮 KNOBS.beltSeedKg）发（航线 POLICY_BELT_SEED_ROUTE；拖船排期、现金不够时先发能发的部分）；第一轮要的配套
 *     跟种子同一次询问、同一条航线下单（种子到了不等配套）。芯片厂在第一轮就建成（见下），之后不再要配套。
 *   产品去向（进行中这一轮的产品，按这一轮结束时的需要分）：先芯片厂（还没建成时，补到 BELT_FAB_KG）；再就地薄膜，补到下一轮用电
 *     （送电先用，最多 SPS 发电的 POLICY_BELT_BEAM_MAX_SHARE）；其余：阶段四门槛还缺 → 门槛薄膜（见“选址”）；门槛够了或阶段 ≥ 5 →
 *     芯片（芯片厂建成后；每轮新增的芯片算力最多是现有可卖算力的 POLICY_BELT_CHIP_RAMP 倍：一轮把算力抬几个量级，对齐风险的均衡值
 *     一下子越过事故线，风险投影来不及先加安全、降档——设计补充 3.6），余下的给水星种子（预研完行星级采掘后），都不行就地铺薄膜。
 *   选址（设计 6.4，用到 T 的估计）：门槛薄膜运回内侧（每 kg 发电 7.29 倍，但要走 458 天）还是就地（马上发电）：就地要多长
 *     ln(7.29)/ln(1 + s) 轮，这几轮按公开后验中位 × 下一轮已知修正算，短于霍曼航程就就地，否则运回内侧。
 *   复制份额：生长期 POLICY_BELT_GROW_SHARE；下一轮的产品够补齐门槛薄膜时降到“刚好够”的份额（部分收获，其余继续长）；门槛够了
 *     或阶段 ≥ 5 为 0（产品全给芯片与水星种子：小行星带每轮约 1.9 倍，和水星舰队每轮翻倍贴现下来一样，早送更稳）。
 *   验证档：签了条约就是条约的下限，否则不验证（缺陷由 'defectRunaway' 处理，见 answerM5）。
 */
function beltOps(v: View, out: Action[]): void {
  const s = v.s;
  if (s.phase.current < LATE_PHASE) return;
  const bv = beltPublicView(s);
  if (!bv.open) return;
  const f = bv.fleet, pw = bv.power;
  const om = defectOutputMult(f.defectShare);
  const route = POLICY_BELT_SEED_ROUTE;
  // 种子与第一轮配套
  const left = KNOBS.beltSeedKg - bv.cum.seedsKg;
  let launched = 0;
  if (left > 0 && bv.canLaunchSeeds && bv.tug.kgPerYear > 0) {
    const q = quoteShipment(s, 'seeds', left, route);
    let kg = q.blocked === null ? left : Math.min(left, q.maxKg);
    const afford = Math.floor((POLICY_BELT_SEED_CASH_SHARE * spendable(s, 'spacex', 'opex')) / bv.prices.seedUsdPerKg);
    if (afford < kg) kg = afford;
    if (kg > 0 && (kg >= left || kg >= KNOBS.beltSeedKg * POLICY_DEEPSPACE_SPLIT_HYSTERESIS) && quoteShipment(s, 'seeds', kg, route).blocked === null) {
      out.push({ type: 'launchBeltSeeds', kg, route });
      launched = kg;
    }
  }
  const K = f.fleetKg + f.pendingKg;
  const shareGrow = POLICY_BELT_GROW_SHARE;
  if (!bv.fab.done && f.cyclesDone === 0 && f.cycle === null) {
    const k0 = K + (bv.seeds.inTransitKg + launched) * (1 - BELT_SEED_FILM_SHARE);
    const have = bv.vitamins.stockKg + bv.vitamins.inTransitKg;
    const need = k0 * shareGrow * REPL_YIELD * bv.vitamins.share * POLICY_BELT_VITAMIN_MARGIN;
    if (need > have * (1 + POLICY_DEEPSPACE_SPLIT_HYSTERESIS) && (launched > 0 || bv.seeds.inTransitKg > 0 || K > 0)) {
      const kg = Math.ceil(need - have);
      if (quoteShipment(s, 'vitamins', kg, route).blocked === null && kg * bv.prices.vitaminUsdPerKg <= spendable(s, 'spacex', 'opex')) {
        out.push({ type: 'orderVitamins', kg, route });
      }
    }
  }
  if (!(K > 0) && !(bv.seeds.inTransitKg + launched > 0)) return;
  // 进行中这一轮的产品与下一轮的 K
  const wB = pw.filmWPerKgBelt, wI = pw.filmWPerKgInner;
  const prod = fleetProductNow(f, om);
  const film = prod * FILM_YIELD;
  const kNext = f.cycle !== null || K > 0 ? fleetKgNext(f, om) : (bv.seeds.inTransitKg + launched) * (1 - BELT_SEED_FILM_SHARE);
  // 1. 芯片厂
  let fab = 0;
  if (!bv.fab.done && bv.fab.unlocked) fab = film > 0 ? Math.min(1, (bv.fab.targetKg - bv.fab.progressKg) / film) : 1;
  // 2. 下一轮的用电：送电先用（有上限），不够的从产品里分就地薄膜
  const needW = kNext * pw.wPerKg;
  const beamMax = pw.beamUnlocked ? pw.spsGenerationW * POLICY_BELT_BEAM_MAX_SHARE : 0;
  const gap = needW - pw.localW - beamMax * pw.beamEfficiency;
  let local = gap > 0 && film > 0 ? Math.min(1 - fab, gap / (film * wB)) : 0;
  const beamWant = Math.max(0, needW - pw.localW - local * film * wB) / pw.beamEfficiency;
  const beam = pw.beamUnlocked ? Math.min(beamMax, beamWant) : 0;
  // 3. 其余：阶段四门槛薄膜（选址见函数头），门槛够了给水星种子 / 芯片
  const rest = Math.max(0, 1 - fab - local);
  const missingW = s.phase.current === 4
    ? PHASE4_SPACE_POWER_W * POLICY_DEEPSPACE_HARVEST_MARGIN - bv.threshold.spacePowerW - bv.film.inTransitKg * wI : 0;
  const extraCycles = Math.ceil(Math.log(wI / wB) / Math.log(1 + shareGrow));
  const goLocal = extraCycles * bv.next.medianDays < BELT_HOHMANN_DAYS;
  const wGate = goLocal ? wB : wI;
  let inner = 0, merc = 0, chips = 0;
  let share = shareGrow;
  if (missingW > 0) {
    if (goLocal) local += rest; else inner = rest;
    // 部分收获：下一轮的产品（扣掉这一轮已分到门槛上的）够补齐门槛薄膜时，复制份额降到刚好够
    const stillKg = (missingW - rest * film * wGate) / wGate;
    const nextFilmMax = kNext * (1 - f.defectShare) * om * FILM_YIELD;
    if (!(stillKg > 0)) share = 0;
    else if (stillKg < nextFilmMax) share = Math.min(shareGrow, 1 - stillKg / nextFilmMax);
  } else {
    share = 0;
    if (bv.fab.done && prod > 0 && bv.chipWPerKg > 0) {
      chips = Math.min(rest, (POLICY_BELT_CHIP_RAMP * sellableW(s)) / (bv.chipWPerKg * CHIP_YIELD * prod));
    }
    if (bv.mercurySeedsUnlocked) merc = rest - chips;
    else local += rest - chips;
  }
  const sp = bv.split;
  if (!near(sp.fab, fab) || !near(sp.local, local) || !near(sp.inner, inner) || !near(sp.chips, chips) || !near(sp.mercurySeeds, merc)) {
    if (fab + local + inner + chips + merc > 0) out.push({ type: 'setBeltSplit', fab, local, inner, chips, mercurySeeds: merc });
  }
  const verify: VerifyLevel = bv.treaty === 'signed' ? (BELT_TREATY_MIN_VERIFY as VerifyLevel) : 0;
  if (Math.abs(f.share - share) > POLICY_DEEPSPACE_SPLIT_HYSTERESIS / 2 || f.verify !== verify) {
    out.push({ type: 'setFleetPlan', fleet: 'belt', share, verify });
  }
  if (pw.beamUnlocked && Math.abs(pw.beamW - beam) > POLICY_DEEPSPACE_SPLIT_HYSTERESIS * Math.max(beam, pw.beamW)) {
    out.push({ type: 'setBeamPower', w: beam });
  }
}

/** 截获份额（协调为 coord）达到 c 要的光学厚度 τ（captureFraction 对 τ 单调增；二分）。c ≥ 能达到的上限时返回上限处的 τ。 */
function opticalDepthFor(c: number, coord: number): number {
  if (!(c > 0)) return 0;
  let lo = 0, hi = 1;
  while (captureFraction(hi, coord) < c && hi < 64) hi *= 2;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (captureFraction(mid, coord) < c) lo = mid; else hi = mid;
  }
  return hi;
}

/** 计算层（第 1 层，设计温度 tempK）要过 FINAL_COMPUTE_W × 余量时还差的质量，kg（扣掉已建与在建）。 */
function layerMassMissingKg(s: GameState, tempK: number): number {
  let built = s.brain.queuedKg;
  for (const l of s.brain.layers) built += l.massKg;
  return layerMassForComputeW(FINAL_COMPUTE_W * POLICY_DEEPSPACE_HARVEST_MARGIN, tempK) - built;
}

/** 第 1 层的设计温度：有规划用规划的，没有按芯片上限（'layerPlan' 的“快”）。 */
function layerOneTempK(s: GameState): number {
  const p = s.brain.plan;
  return p !== null && p.length > 0 ? p[0].tempK : chipMaxTempK(s);
}

/**
 * 水星舰队（deepSpace 域，阶段 ≥ 4；读 swarmPublicView）。
 *   种子：小行星带的产品（beltOps；预研完行星级采掘就分，阶段四末门槛薄膜在途时已经在发）。阶段 ≥ 5 时水星还是空的、小行星带也没有
 *     舰队，才从内侧现造 POLICY_MERCURY_INNER_SEED_KG。不在阶段四从内侧预发：水星舰队阶段五才开轮，预发的小种子先开的第一轮
 *     （新址 ×2）反而把小行星带随后送到的大批种子挡在“待并入”里一年。
 *   验证档：水星没有清除缺陷的决策，坏工厂也复制，d 只升不降；但 d 只少产品、不拖慢复制（水星一轮不打产出折扣），验证一档却让每轮慢 10%，
 *     所以到 POLICY_MERCURY_VERIFY_D 才升档（让一局里 d 留在警戒线以下）；接受了观察员时不低于 MERCURY_OUTCRY_MIN_VERIFY。
 *   阶段五：产品全进采集面；复制份额 1，直到下一轮的产品（扣掉这一轮已有的）够把截获补到门槛 × 余量，那一轮降到“刚好够”的份额（部分收获，
 *     其余继续长，给阶段六）。截获要的面积按现在的协调程度反解 captureFraction。
 *   阶段六：产品全进计算层，边长边收：复制份额 POLICY_BRAIN_GROW_SHARE（计算层一建成就有算力给训练与研究，BRAIN_OPS_SHARE），
 *     舰队回收进计算层的材料够补齐第 1 层时整体回收（玩家的 deepSpacePlayer）。不像小行星带芯片那样限增速：限了以后前几轮几乎全复制，
 *     等于“全复制、最后一次回收”，阶段六只剩 15–19 分钟，事故也只从 0–5 次降到 0–2 次。
 *   耀斑：常设应对“收拢”（初值，不改）。
 */
function mercuryOps(v: View, out: Action[]): void {
  const s = v.s;
  if (s.phase.current < LATE_PHASE || !swarmOpen(s)) return;
  const sv = swarmPublicView(s);
  const f = sv.fleet;
  const K = f.fleetKg + f.pendingKg;
  if (s.phase.current >= 5 && sv.seedsAvailable && !(mercuryFleetTotalKg(s) > 0) && !(s.belt.fleet.fleetKg + s.belt.fleet.pendingKg > 0)) {
    const afford = Math.floor((POLICY_BELT_SEED_CASH_SHARE * spendable(s, 'spacex', 'opex')) / sv.innerSeedUsdPerKg);
    if (afford >= POLICY_MERCURY_INNER_SEED_KG) out.push({ type: 'launchMercurySeeds', kg: POLICY_MERCURY_INNER_SEED_KG, from: 'inner' });
  }
  if (!(K > 0)) return;
  const d = f.defectShare;
  let verify: VerifyLevel = 0;
  for (let i = 0; i < POLICY_MERCURY_VERIFY_D.length; i++) if (d >= POLICY_MERCURY_VERIFY_D[i]) verify = (i + 1) as VerifyLevel;
  if (sv.outcry === 'conceded' && verify < MERCURY_OUTCRY_MIN_VERIFY) verify = MERCURY_OUTCRY_MIN_VERIFY as VerifyLevel;
  const prod = fleetProductNow(f, 1);
  const kNext = fleetKgNext(f, 1);
  const goodNext = kNext * (1 - d);
  let share = 1;
  let split = { collectors: 1, compute: 0, layers: 0 };
  if (s.phase.current === 5) {
    const c = (PHASE5_CAPTURED_W * POLICY_DEEPSPACE_HARVEST_MARGIN) / SOLAR_LUMINOSITY_W;
    const areaNeed = opticalDepthFor(c, sv.coordination) * SWARM_SHELL_M2 - sv.areaM2;
    const perKg = filmAreaPerKg(s) * FILM_YIELD;          // 每 kg 产品投入铺出的面积，m²
    const stillKg = (areaNeed - prod * perKg) / perKg;   // 还要的产品投入（扣掉这一轮的），kg
    if (goodNext > 0 && stillKg > 0 && stillKg < goodNext) share = 1 - stillKg / goodNext;
    else if (!(stillKg > 0)) share = 0;
  } else if (s.phase.current >= 6) {
    split = { collectors: 0, compute: 0, layers: 1 };
    share = POLICY_BRAIN_GROW_SHARE;
  }
  const sp = sv.split;
  if (!near(sp.collectors, split.collectors) || !near(sp.compute, split.compute) || !near(sp.layers, split.layers)) {
    out.push({ type: 'setSwarmSplit', ...split });
  }
  if (Math.abs(f.share - share) > POLICY_DEEPSPACE_SPLIT_HYSTERESIS / 2 || f.verify !== verify) {
    out.push({ type: 'setFleetPlan', fleet: 'mercury', share, verify });
  }
}

/** 深空作业的日常操作（deepSpace 域）：小行星带、水星。 */
function deepSpaceOps(v: View, out: Action[]): void {
  if (v.s.phase.current < LATE_PHASE) return;
  beltOps(v, out);
  mercuryOps(v, out);
}

/**
 * 阶段六的玩家操作（不属于业务域：recycleFleet 不在深空作业的行动表里）：舰队回收进计算层的材料（× BRAIN_RECYCLE_YIELD）够补齐第 1 层时，
 * 回收正好够的那部分（设计 9.1“什么时候拆舰队”：够了就拆，终局当天到）。
 */
function deepSpacePlayer(v: View, out: Action[]): void {
  const s = v.s;
  if (s.phase.current < 6 || s.brain.plan === null) return;
  const missing = layerMassMissingKg(s, layerOneTempK(s));
  if (!(missing > 0)) return;
  const fleetKg = s.swarm.fleet.fleetKg;
  if (fleetKg * BRAIN_RECYCLE_YIELD >= missing) out.push({ type: 'recycleFleet', kg: missing / BRAIN_RECYCLE_YIELD });
}

/** 开放的业务域与岗位的风险权重之和（oversight.exposureCore 的分母）。 */
function openRiskWeight(s: GameState): number {
  let w = ALIGN_DOMAIN_WEIGHT.jobs;
  for (const d of DELEGATION_DOMAINS) if (domainUnavailableReason(s, d) === null) w += ALIGN_DOMAIN_WEIGHT[d];
  return w;
}

/**
 * 深空作业按 a 档委托、自动研究按 0 档、容量 cap 格时的风险均衡值（估计；深空优先，自动研究在剩下的风险里选档）。
 * 由 oversight.exposureShareIf（自动研究 0 档，深空照现状）换掉深空那一项：Δ = 权重 × (miss(新档) − 现在的看不住份额) ÷ 分母（新档放得进容量，覆盖率为 1）。
 */
function riskEqDeepSpaceIf(s: GameState, a: number, cap: number): number {
  const x = exposureDeepSpaceIf(s, a, cap);
  return ALIGN_RISK_GAIN * x * riskCapabilityFactor(s.oversight.capabilityOOM) * techEffect(s, 'alignmentRiskRate');
}

/**
 * riskEqDeepSpaceIf 里的看不住占比（夹在 [0, 1]）：深空按 a 档、自动研究按 0 档、容量 cap 格。I5b 的 exposureMax 旋钮也读它，那时
 * ignoreStall = true：事故停工期间深空不算看不住，但停工几天就完，这时升上去的档会锁进下一轮，所以按没停工估。
 */
function exposureDeepSpaceIf(s: GameState, a: number, cap: number, ignoreStall = false): number {
  const base = exposureShareIf(s, 0, s.oversight.jobsToGrok.share, cap);
  const locked = deepSpaceLockedAutonomy(s);
  const eff = a > locked ? a : locked;
  const uNew = !ignoreStall && domainStalled(s, 'deepSpace') ? 0 : missProbability(alignmentGapOOM(s), eff, 'deepSpace');
  const share = base + (ALIGN_DOMAIN_WEIGHT.deepSpace * (uNew - domainExposure(s, 'deepSpace'))) / openRiskWeight(s);
  return share > 0 ? (share < 1 ? share : 1) : 0;
}

/** 风险照现在的均衡值走、不到 POLICY_RISK_PROJECTION_WEEKS 周就到事故线（设计补充 3.6 的投影；阶段 ≥ 4 才看）。 */
function riskProjected(s: GameState): boolean {
  if (s.phase.current < LATE_PHASE) return false;
  const w = weeksUntilRisk(s, ALIGNMENT_INCIDENT_RISK);
  return w !== null && w < POLICY_RISK_PROJECTION_WEEKS;
}

/**
 * 深空作业的委托（阶段 ≥ 4，玩家的设置；同 autoResearchPlan 的写法）：目标档 POLICY_DEEPSPACE_AUTONOMY（旋钮 deepSpaceAutonomy），从它往下找第一个
 * “占用 × (1 + POLICY_AUTORESEARCH_HEADROOM（旋钮 capacityHeadroom）) 放得进（必要时补治理预算，上限同自动研究）且风险均衡值（riskEqDeepSpaceIf）不超过
 * POLICY_AR_RISK_EQ_MAX（升档再乘 1 − POLICY_AR_RISK_EQ_RAISE_MARGIN）”的档；都不行取 1 档（0 档一轮慢 3 倍）。旋钮 exposureMax 有限时
 * 这一档的看不住占比（exposureDeepSpaceIf）还要不超过它（I5b，共生变体）。
 * 风险投影报警（riskProjected）、安全研究已加满、自动研究已经是 0 档时再降一档（设计补充 3.6：先加安全，再降档）。
 */
function deepSpacePlan(v: View): AutoResearchPlan | null {
  const s = v.s, o = s.oversight;
  if (s.phase.current < LATE_PHASE || !techUnlocked(s, 'dispatcher') || domainUnavailableReason(s, 'deepSpace') !== null) return null;
  const cur = o.delegations.deepSpace.autonomy;
  const others = oversightUsage(s) - domainSlots(s, 'deepSpace');
  const govBase = Math.max(o.governanceUsdPerYear, POLICY_GOVERNANCE_USD_PER_YEAR);
  const capBase = capacityWithGovernance(s, govBase);
  const govMax = v.cashTight && v.cashLow ? govBase : Math.max(govBase, POLICY_GOVERNANCE_MAX_REVENUE_SHARE * governedRevenuePerYear(s));
  let top = KNOBS.deepSpaceAutonomy;   // 旋钮（I5b）：默认 POLICY_DEEPSPACE_AUTONOMY
  if (riskProjected(s) && safetyShareFor(s) >= POLICY_SAFETY_REVENUE_SHARE_MAX && o.delegations.autoResearch.autonomy === 0) {
    top = Math.max(1, Math.min(top, cur - 1));
  }
  for (let a = top; a >= 1; a--) {
    const need = (others + domainSlotsAt(s, 'deepSpace', a)) * (1 + KNOBS.capacityHeadroom);
    let gov = govBase;
    if (need > capBase) {
      const g = governanceBudgetForCapacity(s, need);
      if (g > govMax) continue;
      if (g > govBase) gov = g;
    }
    const lim = POLICY_AR_RISK_EQ_MAX * (a > cur ? 1 - POLICY_AR_RISK_EQ_RAISE_MARGIN : 1);
    const cap = capacityWithGovernance(s, gov);
    if (riskEqDeepSpaceIf(s, a, cap) > lim) continue;
    if (KNOBS.exposureMax < Infinity && exposureDeepSpaceIf(s, a, cap, true) > KNOBS.exposureMax) continue;
    return { autonomy: a as Autonomy, governanceUsdPerYear: gov };
  }
  return { autonomy: 1, governanceUsdPerYear: govBase };
}

/**
 * 安全研究占受管营收的份额（safetyBudgetTarget 用）：POLICY_SAFETY_REVENUE_SHARE × POLICY_SAFETY_RAISE_ON_INCIDENT^事故数，到上限为止；
 * 阶段 ≥ 4 风险投影报警时再多加一档（设计补充 3.6：提前加安全）。阶段一至三与原来相同。
 */
function safetyShareFor(s: Readonly<GameState>): number {
  const o = s.oversight;
  const raises = o.incidents + (riskProjected(s as GameState) ? 1 : 0);
  // 起步份额是旋钮（I5b；默认 POLICY_SAFETY_REVENUE_SHARE，共生变体 1%）
  return Math.min(POLICY_SAFETY_REVENUE_SHARE_MAX, KNOBS.safetyRevenueShare * Math.pow(POLICY_SAFETY_RAISE_ON_INCIDENT, raises));
}

/**
 * 阶段四至六的决策（answerFor 不认识的种类走到这里；阶段一至三碰不到这些种类，'frontierWarning' 阶段一至三照旧选默认）。返回 null = 选默认选项。
 * - 'defectRunaway'（W-17）：清除丢掉 d × K，要 ln(1/(1−d)) / ln(1 + s) 轮长回来；隔离复检是 DEFECT_QUARANTINE_CYCLES 轮各慢
 *   (全检 ÷ 现在的验证档 − 1)。哪个少选哪个（警戒线 15% 时清除约 0.27 轮、隔离复检约 0.36 轮）。
 * - 'swarmCollision'：还能提档、风险投影不报警时提高协调档；否则接受（默认）。暂停投放停 60 天，比碰撞损失贵。
 * - 'layerPlan'：快（1 层，芯片上限温度）。均衡、冷的第 2 层要等第 1 层长到目标才分得到物质，终局只看第 1 层，多一层只多要物质。
 * - 'frontierWarning' 不走这里：answerFor 在所有阶段都答“知道了”，追前沿由训练下限做（M5 I5b 删掉了这里走不到的“收回训练”分支）。
 * - 'vitaminOrder'（按 80% 上沿）、'spaceTreaty'（签）、'mercuryOutcry'（让步）、'matterSource'（快方案碰不到）：默认选项。
 */
function answerM5(v: View, d: Decision): string | null {
  const s = v.s;
  const has = (id: string): boolean => d.options.some((o) => o.id === id);
  switch (d.kind) {
    case 'defectRunaway': {
      const f = s.belt.fleet, x = f.defectShare;
      const lost = Math.log(1 / (1 - Math.min(x, 0.99))) / Math.log(1 + Math.max(f.share, POLICY_BELT_GROW_SHARE));
      const slow = DEFECT_QUARANTINE_CYCLES * (VERIFY_CYCLE_MULT[MAX_VERIFY] / VERIFY_CYCLE_MULT[f.verify] - 1);
      return lost <= slow ? (has('clear') ? 'clear' : null) : (has('quarantine') ? 'quarantine' : null);
    }
    case 'swarmCollision':
      return has('raise') && !riskProjected(s) ? 'raise' : null;
    case 'layerPlan':
      return has('fast') ? 'fast' : null;
    default:
      return null;
  }
}

/** 日常操作的一段：属于哪个业务域，以及怎么算（读 View，往 out 里追加行动）。 */
interface RoutinePart {
  domain: DelegationDomain;
  run: (v: View, out: Action[]) => void;
}

/** 日常操作的各段，按 M2 默认策略原来的顺序（见文件头）。每个业务域至少一段。 */
const ROUTINE: readonly RoutinePart[] = [
  { domain: 'launchOps', run: launchPlan },
  { domain: 'production', run: satellites },
  { domain: 'buildout', run: buildout },
  { domain: 'production', run: chipOrders },
  { domain: 'computeAlloc', run: computeAlloc },
  { domain: 'autoResearch', run: autoResearch },
  // M5 I5a：阶段四起（阶段一至三返回空）
  { domain: 'buildout', run: beltTugBuildout },
  { domain: 'deepSpace', run: deepSpaceOps },
];

/**
 * 壳层的负载 =（在轨 + 等发射 + 因上限扣着的、发往这个壳层的卫星）/ 容量。SPS 套件不算（M4-I-b：它们去地球同步轨道，
 * 规格里的 shell 只是占位；阶段三之前清单里没有 SPS 套件，阶段一、二的结果不变）。
 */
function shellLoad(s: GameState, id: ShellId): number {
  const o = s.orbital;
  let n = o.shells[id].sats;
  for (const m of o.manifest) if (m.spec.shell === id && m.spec.sps !== true) n += m.count;
  for (const m of o.held) if (m.spec.shell === id && m.spec.sps !== true) n += m.count;
  const cap = shellCapacity(s, id);
  return cap > 0 ? n / cap : Infinity;
}

/**
 * 阶段二起的玩家设置（setSatelliteSizeClass、setSatelliteShell、setUnitTarget 不在任何业务域的行动表里，调度员不做；见文件头「M4-I」）：
 *   规格档：POLICY_P2_SIZE_CLASS（重型。产线投资按颗算、同一条产线每颗约 6.9 倍质量；壳层利用率低。代价是平台成本的学习曲线按颗数走，
 *     每 kg 贵一些——芯片才是阶段二的大头，这点差别不改结论）。只在阶段二换：正常玩到阶段三时早已是重型；阶段三的规格档归 I-b
 *     （直接摆到阶段三的局面不在第一天把月面产线按旧规格配好的套件换掉）；
 *   壳层：现在的壳层负载过 KESSLER_WARN_UTILIZATION、另一个更空时换过去（设计 10.1）；
 *   Optimus 年产目标：optimusTargetPerYear；
 *   阶段三（M4-I-b）：SPS 年建造量与月面 Optimus 的部署份额（lunarSettings）。规格档阶段三沿用重型（月面套件按同一设计配）。
 * 返回这次是否换了规格档：换的那次询问不跑日常操作（它们按换之前的设计算，会把产线按 AI1 的颗数扩、发射按 AI1 的质量配）。
 */
function playerSettings(v: View, out: Action[]): boolean {
  const s = v.s, d = s.orbital.design;
  if (s.phase.current < 2) return false;
  const resize = s.phase.current === 2 && d.sizeClass !== POLICY_P2_SIZE_CLASS;
  if (resize) out.push({ type: 'setSatelliteSizeClass', sizeClass: POLICY_P2_SIZE_CLASS });
  const here = shellLoad(s, d.shell);
  for (const id of SHELL_IDS) {
    if (id !== d.shell && here > KESSLER_WARN_UTILIZATION && shellLoad(s, id) < here) { out.push({ type: 'setSatelliteShell', shell: id }); break; }
  }
  const target = optimusTargetPerYear();
  if (s.optimus.targetPerYear !== target) out.push({ type: 'setUnitTarget', target: 'optimus', value: target });
  if (s.phase.current >= LUNAR_PHASE) lunarSettings(v, out);
  return resize;
}

/**
 * 默认策略（“合理的普通玩家”）：决策回答 + 没委托出去的各段日常操作（ROUTINE 顺序）+ 阶段二起的玩家设置 + 融资 + 研究支出 + 监督
 * （预算、自动研究的委托、岗位交给 Grok）。阶段一没有玩家设置这一段，与 M3 的拼接关系相同。
 */
export const defaultPolicy: Policy = (s0) => {
  const s = s0 as GameState;
  const v = makeView(s);
  const out: Action[] = [];
  const d = s.events.pending;
  if (d !== null) out.push(answerAction(v, d));
  const settings: Action[] = [];
  const resize = playerSettings(v, settings);
  for (let i = 0; i < ROUTINE.length && !resize; i++) {
    const r = ROUTINE[i];
    if (!isDelegated(s, r.domain)) r.run(v, out);
  }
  for (const a of settings) out.push(a);
  deepSpacePlayer(v, out);
  finance(v, out);
  researchSpend(v, out);
  oversight(v, out);
  return out;
};

/** 测试与工具用：这个策略只读到的“资金紧”判断（与 makeView 一致）。 */
export function policyCashTight(s: GameState): boolean {
  return makeView(s).cashTight;
}

// ============================================================================
// M3：按业务域拆出的日常操作（调度员用；见文件头）
// ============================================================================

/** 一个业务域的日常操作：纯函数，只读状态，只返回这个域允许的行动类型。 */
export type DomainPolicy = (s: Readonly<GameState>) => Action[];

/** 由 ROUTINE 里属于域 d 的各段拼成域函数（各段在同一个状态上算，按 ROUTINE 里的相对顺序拼接）。 */
function domainPolicy(d: DelegationDomain): DomainPolicy {
  const parts = ROUTINE.filter((r) => r.domain === d).map((r) => r.run);
  return (s0) => {
    const v = makeView(s0 as GameState);
    const out: Action[] = [];
    for (let i = 0; i < parts.length; i++) parts[i](v, out);
    return out;
  };
}

/** 各业务域的日常操作（调度员 dispatcher.ts 在每日步进的第 0 步调用）。 */
export const DOMAIN_POLICIES: Readonly<Record<DelegationDomain, DomainPolicy>> = {
  launchOps: domainPolicy('launchOps'),
  production: domainPolicy('production'),
  computeAlloc: domainPolicy('computeAlloc'),
  buildout: domainPolicy('buildout'),
  autoResearch: domainPolicy('autoResearch'),
  // M5 I5a：深空作业 = deepSpaceOps（小行星带、水星；阶段一至三返回空）。
  deepSpace: domainPolicy('deepSpace'),
};
