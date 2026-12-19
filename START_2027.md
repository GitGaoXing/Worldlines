# 2027 起点

游戏和推演都从 2027 年 1 月 1 日开始；下面是起点取值，每个数字带日期和来源，实现时写进 `src/data/start2027.ts`。

## 集团家底

2026 年 12 月初能查到的数据。游戏从 2027-01-01 开始，起点状态直接取这些值；“游戏初值”一栏是要写进 `start2027.ts` 的数，现实值有区间或口径冲突时取保守一侧。

**Tesla**

| 项目 | 现实值 | 游戏初值 | 来源 |
| --- | --- | --- | --- |
| 现金 | 现金与投资 454 亿美元，另有 300 亿美元未动用授信（2026-09-30） | 450 亿美元 | [Electrek](https://electrek.co/2026/10/22/tesla-cuts-2026-capex-guidance-q3-cash-flow/) |
| 营收与现金流 | 2026 年前三季度营收 787 亿美元，自由现金流 18.8 亿，资本开支 130 亿；全年资本开支指引约 200 亿 | 年营收 1,050 亿，自由现金流 25 亿 | [Q3 2026 股东信](https://www.sec.gov/Archives/edgar/data/1318605/000162828026066738/exhibit9914.htm) |
| 汽车交付 | 2025 年 163.6 万辆；2026 年前三季度 132.5 万辆 | 年 185 万辆 | [Electrek](https://electrek.co/2026/01/02/tesla-tsla-releases-q4-delivery-results/)、Q3 股东信 |
| 储能部署 | 2025 年 46.7 GWh；2026 年前三季度 36.0 GWh | 年 50 GWh | Q3 股东信 |
| Robotaxi | 8 个城市无人监督运营；得州登记 1,107 辆 Cybercab 和 734 辆 Model Y（2026-11-26） | 车队 1,800 辆 | [Electrek](https://electrek.co/2026/11/09/tesla-robotaxi-san-antonio-launch-geofence/)、[Tesla North](https://teslanorth.com/2026/11/30/kimbal-musk-tesla-robotaxi-fleet-austin-dallas) |
| Cybercab 产线 | 2026 年 4 月在得州投产，设计产能超过 12.5 万辆/年；实际约 150 辆/周，是推算值 | 年产 8,000 辆，可扩产 | [Electrek](https://electrek.co/2026/04/23/tesla-cybercab-production-starts-no-nhtsa-2500-vehicle-cap/) |
| FSD | 活跃订阅 174 万（2026 年 Q3） | 180 万 | Q3 股东信 |
| Optimus | 2026-10-21 宣布在 Fremont 进入“早期生产”；周产量没有官方数字，非官方估计为数百台；对外交付目标在 2027 年底 | 年产 2 万台，灵巧手和泛化能力待研究解锁 | [Electrek](https://electrek.co/2026/09/25/tesla-optimus-production-ramp-hands-ai-generalization-problems/) |
| Terafab | 2026-03-21 宣布，目前仍是框架协议；试产线在 Giga Texas，主厂址在得州 Grimes 县；测试芯片约 2027 年年中，量产约 2028 年 Q3 | 未建成，可立项，建设期 18–30 个月 | [Electrek](https://electrek.co/2026/03/22/tesla-spacex-terafab-chip-factory-ai-desperation/)、[Electrek](https://electrek.co/2026/12/02/tesla-spacex-terafab-merger-delay-asml-intel/)、[得州州长办公室](https://gov.texas.gov/news/post/governor-abbott-announces-spacex-expansion-in-grimes-county) |
| 市值与薪酬方案 | 市值约 1.58 万亿美元（2026-11-27）；2025 年薪酬方案共 12 档，第一档的市值门槛是 2.0 万亿，目前一档都没有解锁 | 同现实值 | [SEC 委托书](https://www.sec.gov/Archives/edgar/data/1318605/000110465925087598/tm252289-4_pre14a.htm) |

**SpaceX（2026 年 2 月收购 xAI，6 月上市）**

| 项目 | 现实值 | 游戏初值 | 来源 |
| --- | --- | --- | --- |
| 上市与市值 | 2026-06-11 以每股 135 美元定价，募资 750 亿美元；市值 1.79 万亿美元（2026-12-04） | 同现实值 | [The Star](https://www.thestar.com.my/tech/tech-news/2026/06/12/musk039s-spacex-raises-75-billion-in-largest-ipo-ever)、[Stock Analysis](https://stockanalysis.com/stocks/spcx/) |
| 营收与投入 | 2026 年 Q1–Q3 营收 46.9、78、146 亿美元；Q3 里 AI 板块营收 75.6 亿，资本开支 164 亿 | 年化营收 600 亿，AI 资本开支每月 55 亿 | [10-Q](https://www.sec.gov/Archives/edgar/data/1181412/000162828026066880/spcx-20260930.htm) |
| Starlink | 用户 1,360 万，每户月均 69 美元（2026-09-30）；在轨 11,179 颗，其中 9,278 颗在运行；全网下行容量约 800 Tbit/s（2026-06-30，SpaceX 口径；只读到搜索摘要，没打开原文） | 同现实值；用户数的上限 = min(全网容量 × 每单位容量能带的用户数, 需求上限 10 亿户)，需求上限见「M4 补充」 | [Q3 电话会](https://s21.q4cdn.com/184289198/files/content_files/SpaceX-Third-Quarter-2026-Webcast-Transcript.pdf)、[McDowell](https://planet4589.org/space/con/star/stats.html)、[ISPreview](https://www.ispreview.co.uk/index.php/2026/08/spacex-updates-on-starlinks-v3-broadband-and-v2-mobile-satellite-plans.html)（容量，未打开） |
| Starlink V3 | 满载的 Starship 一次最多带 60 颗 V3（首次入轨部署那次带了 26 颗，不是满载）；V3 单颗下行约 1 Tbit/s，约为 V2 的 10 倍（2026-09-28；媒体转述 SpaceX 的说法，没打开 SpaceX 原文） | 满载 60 颗，一颗约 1.7 吨（100 吨 ÷ 60，推算值）；每颗 V3 给全网加 1 Tbit/s 下行容量 | [Light Reading](https://www.lightreading.com/satellite/starship-reaches-orbit-releases-26-high-capacity-v3-starlink-satellites) |
| Falcon | 2025 年发射 165 次，2026 年到 12 月 4 日 129 次；Falcon 9 报价 7,400 万美元 | 年 150 次，内部成本约 1,500 美元/kg | [Wikipedia](https://en.wikipedia.org/wiki/Falcon_9) |
| Starship | 累计 15 次综合飞行，2026 年 4 次，全部是 V3；2026-09-28 首次入轨并部署 26 颗 Starlink V3；2026-11-14 首次用塔臂接住飞船；还没有飞船复飞，也没有做过在轨加注；实际节奏是 7–9 周一飞 | 1 个发射台，年 6 次，每次约 1 亿美元（约 1,000 美元/kg），复用和加注待解锁 | [Wikipedia](https://en.wikipedia.org/wiki/List_of_Starship_launches)、[Spaceflight Now](https://spaceflightnow.com/2026/09/28/starship-returns-to-earth-rocket-splashes-down-north-of-hawaii-after-three-hour-flight/)、[Al Jazeera](https://www.aljazeera.com/news/2026/11/15/almost-magic-as-spacex-craft-caught-mid-air-why-it-matters) |
| 算力 | 铭牌 1.7 GW（2026-09-30），一年前是 0.6 GW；Colossus 2 约 148 万 H100 当量 | 1.7 GW | 10-Q、[Epoch](https://epoch.ai/data/ai-data-centers/directory/colossus-2) |
| 算力出租 | Anthropic 每月付 12.5 亿美元，到 2029 年 5 月；Google 每月付 9.2 亿美元，2026-10 到 2029-06 | 年租金 260 亿美元，占用约三成算力 | [S-1/A](https://www.sec.gov/Archives/edgar/data/1181412/000162828026040364/spaceexplorationtechnologib.htm)、[TechCrunch](https://techcrunch.com/2026/06/05/google-will-pay-spacex-920m-per-month-for-compute/) |
| Grok | 最新版本是 Grok 4.7（2026-09-21）；Artificial Analysis 智能指数 35，领先的三家是 62–65；Epoch 能力指数（ECI）：Grok 4.7 是 156.2，上一版 Grok 4.6（2026-08-12）是 157.6，前沿纪录是 172.9（Claude Fable 5.2，2026-11-09）；METR 的时间跨度榜上没有 Grok | 落后前沿 1.3 个量级有效算力。推算值：ECI 差 15–17 分，约 3 次时间跨度翻倍，再除以 κ = 0.75；合理范围 1.1–1.5，xAI 发新模型后重估。κ 是逐世界线抽样的先验（0.55–0.95），这里按中位 0.75 换算：同一个 1.0 个量级的时间跨度差，在 κ = 0.55 的世界线上是 1.8 个量级，κ = 0.95 上是 1.05。游戏在所有世界线上按观测固定开局差距，只影响平衡，不影响推演 | [SpaceXSI](https://spacexsi.com/news)、[Artificial Analysis](https://artificialanalysis.ai/leaderboards/models)、[Epoch ECI](https://epoch.ai/eci) |
| 轨道数据中心 | FCC 在 2026-11-25 批准“Starmind”星座：首星须在 2033-11-25 前入轨，2035 年前部署 10%，2038 年前 50%，2040 年前全部；AI1 卫星的设计值是平均算力 175 kW、太阳翼 210 kW、散热板 160 m²；还没有发射，首飞目标是 2027 年 Q4 | 在轨算力 0，AI1 已定型 | [FCC DA 26-1273](https://docs.fcc.gov/public/attachments/DA-26-1273A1.txt)、[Wikipedia](<https://en.wikipedia.org/wiki/Starmind_(satellite)>) |
| 与 Tesla 合并 | 双方的委员会在评估换股合并，到 2026-12-03 还没有协议 | 开局的第一个决策事件 | [Electrek](https://electrek.co/2026/11/30/tesla-tsla-stock-spacex-merger-january-rush/) |

**Neuralink 与 Boring**

| 项目 | 现实值 | 游戏初值 | 来源 |
| --- | --- | --- | --- |
| Neuralink 植入人数 | 官方口径“超过 30 人”；FDA 在 2026-11-25 批准了 LINK 关键性试验 | 35 人 | [Neuralink](https://neuralink.com/updates/neuralink-receives-fda-approval-to-launch-link-pivotal-study/) |
| 人机带宽 | 光标控制纪录 11.32 bit/s；N1 有 1,024 个电极，下一代 3,000 个 | 10 bit/s | [Neuralink](https://neuralink.com/updates/pretraining-on-50000-hours/)、[Neuralink](https://neuralink.com/updates/two-years-of-telepathy/) |
| Neuralink 估值 | 上一轮融资 6.5 亿美元，估值约 90 亿（2025-06）；二级市场成交价对应 290–420 亿 | 300 亿美元 | [Business Insider](https://www.businessinsider.jp/article/2607-investors-valuing-elon-musks-neuralink-at-42-billion/) |
| Boring | Vegas Loop 运营 3.5 英里、14 站；Nashville 自 2026-02-25 开始掘进；D 轮融资 30 亿美元，估值 230 亿（2026-09-09）；Prufrock 的目标是每周 1 英里，实际速度没有公布 | 掘进速度取目标的三分之一 | [Vegas Loop](https://www.boringcompany.com/vegas-loop)、[D 轮公告](https://www.boringcompany.com/series-d)、[Prufrock](https://www.boringcompany.com/prufrock) |

三处数据有冲突或缺口，M0 写入时要再核一遍：Terafab 的投资额，各方说法从一期 168 亿美元到长期“超过 1,000 亿”不等；Optimus 的周产量没有官方数字；Starship 的 FAA 年发射上限（调研得到的是 Starbase 25 次、LC-39A 44 次）没有找到一手文件。

## 世界基线

| 量 | 2027 年初取值 | 来源 |
| --- | --- | --- |
| 前沿模型的时间跨度 | METR 实测到的最高值约 40 小时（50% 成功率口径，量到 2026 年 9 月发布的模型）；11 月发布的三款前沿模型还没有读数，2027 年初的前沿取估计值 60 小时（推算见“世界模型”页的“前沿实验室的读数”）；最近的翻倍时间是 110 天（区间 63–150 天） | [METR，2026-11-20](https://metr.org/blog/2026-11-20-q4-2026-capability-update/)、[Epoch ECI](https://epoch.ai/eci) |
| 起点进行中的范式追赶（v1.6 的 R、T\_init） | 2026 年底的翻倍时间 105–116 天，合视界增速约每年 1.0 个量级；模型无跃迁、无追赶时起点只有约 0.62（c·κ·1.17）。差额折成剩余速率 R 中位 0.7 个量级/年（90% 区间 0.25–1.6，两段对数正态，宽度来自读数区间与归因不确定）；剩余时长 T\_init 中位 1.0 年（0.4–2.5，D 级）：三家 2026 年还在给 RL 后训练加码，Epoch 测算这类扩张“撑不过一年多”（原文已核）。R 按起点数据对待，随起点冻结一起审；推导和证据在 `sync/drafts/pre-ar-acceleration.md` 第 2、3 节 | [METR，2026-11-20](https://metr.org/blog/2026-11-20-q4-2026-capability-update/)；三家一手披露见草案 |
| 全球 AI 数据中心 IT 功率 | 约 35 GW。Epoch 跟踪的 101 个站点合计 16.3 GW，按它给出的 46% 覆盖率推算；覆盖率的 90% 区间是 30–79%，对应 21–54 GW | [Epoch](https://epoch.ai/data/data-centers) |
| AI 芯片存量 | 累计售出约 3,200 万 H100 当量（2026 年 Q2），每年增长 2.6 倍 | [Epoch](https://epoch.ai/data-insights/agentic-inference-capacity-growth) |
| AI 资本开支 | 四大云厂商 2026 年合计约 7,200–7,400 亿美元，加上 SpaceX 约 8,000–8,300 亿，相当于世界产出的 0.65% | [The Deep Feed](https://www.thedeepfeed.ai/posts/2026-10-29-hyperscaler-capex-hits-supply/) |
| 头部实验室收入 | Anthropic 年化约 810 亿美元（2026-10-31）；OpenAI 年化接近 700 亿（2026-09；这是按 Anthropic 的口径、把云伙伴的销售算进去的数，OpenAI 自己对投资者说的是接近 500 亿） | [24/7 Wall St](https://247wallst.com/investing/2026/11/11/anthropic-says-its-revenue-run-rate-jumped-to-an-81-billion-run-rate/)、[The Star](https://www.thestar.com.my/tech/tech-news/2026/09/29/openai039s-annual-recurring-revenue-nears-70-billion-axios-reports)、[Zawya](https://www.zawya.com/en/special-coverage/openais-september-annualized-revenue-nears-50bln-less-than-previously-indicated-source-says-1586243) |
| 世界产出 | 名义 128.0 万亿美元，增速 3.1%，劳动报酬占 52.3% | IMF《世界经济展望》2026 年 10 月 |
| 能源 | 全球总能源供应 600.31 EJ（2024 年 592.18 EJ），平均 1.90×10¹³ W，不含传统生物质，按物理能量含量法（非燃烧的可再生能源按发电量计）；它是世界模型工业复制能源上限的分母 E\_0，按 1 EJ/年 = 3.169×10¹⁰ W 换算；发电量 32,200 TWh，平均 3.7 TW（2025 年） | 总能源供应：[Energy Institute《Statistical Review of World Energy 2026》](https://www.energyinst.org/__data/assets/file/0004/1827616/Statistical-Review-of-World-Energy-PDF-Report.pdf)（2026-06-30 发布）第 23 页 Total energy supply 表，2026-12-07 核对原文；发电量：调研汇总 |
| 光伏 | 2025 年新增 664 GW；组件产能约 1,300–1,900 GW/年 | [pv magazine](https://www.pv-magazine.com/2026/06/22/global-solar-additions-reached-664-gw-in-2025/) |
| 电网约束 | 美国并网排队的中位时间超过 5 年 | [LBNL](https://eta-publications.lbl.gov/publications/queued-2026-edition-characteristics) |
| 先进封装与制程 | 台积电 CoWoS 约 13 万片/月，2027 年 20 万片以上，2028 年 26 万片 | [TrendForce](https://www.trendforce.com/news/2026-09-14/news-tsmc-reportedly-targets-22-2nm-16-3nm-capacity-boost-by-mid-2027-cowos-to-double-by-2028/) |
| 数据中心造价 | 每 GW IT 功率约 380 亿美元 | [Epoch](https://epoch.ai/data-insights/ai-datacenter-cost-breakdown) |
| 人形机器人 | 2026 年上半年出货超过 2.2 万台，全年预计超过 5 万台 | [Counterpoint](https://counterpointresearch.com/en/insights/global-humanoid-robot-shipments-soar-nearly-300-percent-yoy-in-h1-2026) |
| 入轨质量 | 2025 年全球约 2,700–3,200 吨，其中 SpaceX 2,213 吨 | 调研汇总，M0 核对原始出处 |
| 轨道算力的同行 | Google Suncatcher 原型在 2026-10-01 发射，Google 认为发射成本降到 200 美元/kg 以下才划算；SemiAnalysis 估计太空算力成本约为地面的 4 倍，2040 年前后持平 | [Google](https://blog.google/innovation-and-ai/models-and-research/google-research/project-suncatcher-prototype/)、[SemiAnalysis](https://newsletter.semianalysis.com/p/to-boldly-go-the-case-for-space-datacenters) |

## 物理与工程常数

这些数不随世界线变化，写进 `physics.ts` 和学习曲线的参数里。

| 常数 | 取值 | 用在哪里 | 来源 |
| --- | --- | --- | --- |
| 太阳光度 | 3.828×10²⁶ W | K 指数、戴森群 | [NASA](https://nssdc.gsfc.nasa.gov/planetary/factsheet/sunfact.html) |
| Kardashev 指数 | K = (log₁₀ P − 6) / 10，P 以瓦计；人类 2021 年约 0.73 | 进度条 | [Wikipedia](https://en.wikipedia.org/wiki/Kardashev_scale) |
| 辐射散热 | 双面散热板每平方米散 2εσT⁴：ε = 0.9 时，300 K 约 830 W/m²，350 K 约 1,530 W/m² | 卫星质量配比 | Stefan–Boltzmann 定律，自行计算 |
| 散热板面密度 | ISS 是 14–17 kg/m²，热管式约 5 kg/m²，潜力约 2 kg/m² | 卫星质量配比 | [NASA](https://www.nasa.gov/wp-content/uploads/2021/02/473486main_iss_atcs_overview.pdf)、[NTRS](https://ntrs.nasa.gov/citations/19870010920) |
| 太阳翼比功率 | ISS 约 28 W/kg，ROSA 是 71–124 W/kg | 卫星质量配比 | [Wikipedia](https://en.wikipedia.org/wiki/Electrical_system_of_the_International_Space_Station)、[Redwire](https://rdw.com/product-archive/power/rosa/) |
| 整星比功率 | 分歧很大：批评方算出 17–29 W/kg，AI1 的设计值折算约 55–90 W/kg，Starcloud 的白皮书隐含 250 W/kg 以上 | 游戏初值取 60 W/kg | [Turyshev 2026](https://arxiv.org/abs/2604.27197)、[Starcloud](https://starcloudinc.github.io/wp.pdf) |
| Landauer 极限 | 300 K 下每擦除 1 bit 至少耗能 2.87×10⁻²¹ J | 算力能效的终极上限 | [Wikipedia](https://en.wikipedia.org/wiki/Landauer%27s_principle) |
| 芯片能效 | H100 约 1.4×10¹² FLOP/J（FP16）；CMOS 的上限约为它的 200 倍 | η 和 η\_max；阶段一至三芯片能效迭代节点的上限 | [arXiv 2312.08595](https://arxiv.org/abs/2312.08595) |
| 学习率 | 累计产量每翻一倍，成本下降：光伏组件 20–27%，锂电约 20%，发射约 21%（同一火箭家族内只有约 6%） | Wright 定律 | [Our World in Data](https://ourworldindata.org/learning-curve)、[MIT](https://dspace.mit.edu/handle/1721.1/132660)、[PNAS Nexus](https://doi.org/10.1093/pnasnexus/pgag217) |
| 入轨成本的地板 | Google 论文按运力 200 吨估算：不复用约 460 美元/kg，复用 10 次不高于约 60 美元/kg，复用 100 次低于约 15 美元/kg，其中推进剂约 8 美元/kg。Starship 现在的约 1,000 美元/kg 是另一个口径（每次约 1 亿美元、运力 100 吨、不复用），见上面的集团家底 | 发射成本公式 | [Google](https://arxiv.org/abs/2511.19468) |
| 自复制 | NASA 1980 年的方案：100 吨的种子工厂 1 年复制一次；光伏的能量回收期约 1 年 | T\_ind 和 T\_sp 的锚点；月面产线倍增的物理下界（游戏取 420 天，月面迭代节点收敛到一年） | [NASA 1980](https://en.wikisource.org/wiki/Advanced_Automation_for_Space_Missions/Chapter_5.3)、[Fraunhofer](https://www.ise.fraunhofer.de/content/dam/ise/de/documents/publications/studies/Photovoltaics-Report.pdf) |
| 月面质量投射器 | O'Neill 1975 年的方案：出口速度 2.4 km/s，每年 110 万吨，耗电 192 MW | 地月阶段 | [NSS](https://settlement.nss.org/75SummerStudy/Chapt5.html) |
| 水星 | 质量 3.30×10²³ kg，逃逸速度 4.25 km/s（9.0 MJ/kg），引力结合能约 1.8×10³⁰ J，日照 9,083 W/m² | 戴森群阶段 | [NASA](https://nssdc.gsfc.nasa.gov/planetary/factsheet/mercuryfact.html)，结合能自行计算 |
| “Elon 时间” | 实际用时与公开承诺之比：硬件 2–4 倍（Falcon Heavy 3 倍，Model 3 周产 5,000 辆 2 倍，Cybertruck 2 倍，Semi 2.5–4 倍）；Starship 入轨 7–14 倍；自动驾驶 8 倍以上 | 承诺与信誉机制 | 由维基百科的公开日期计算：[Falcon Heavy](https://en.wikipedia.org/wiki/Falcon_Heavy)、[Starship](https://en.wikipedia.org/wiki/List_of_Starship_launches)、[FSD](https://en.wikipedia.org/wiki/List_of_predictions_for_autonomous_Tesla_vehicles_by_Elon_Musk) |

## M2 补充：财务、发射与工程数据

做阶段一的经济和发射模块时补查的数（2026-12-05），都已写进 `src/data/start2027.ts`。标“未核实”的是二手转述，或者没有打开原文；标“设定”的没有公开数据，是游戏取的值。

**Tesla 财务**

| 项目 | 现实值 | 游戏初值 | 来源 |
| --- | --- | --- | --- |
| 债务 | 债务与融资租赁合计 95.23 亿美元，其中无追索权债务 92.65 亿（2026-09-30） | 95 亿美元 | [Q3 2026 股东信](https://www.sec.gov/Archives/edgar/data/1318605/000162828026066738/exhibit9914.htm) |
| 分部营收 | 2026 年前三季度：汽车 573.1 亿美元（含租赁、监管积分和 FSD 订阅），能源 84.28 亿（储能加光伏），服务及其他 129.31 亿 | 每辆车对应汽车营收 4.33 万美元（573.1 亿 ÷ 132.5 万辆）；每 Wh 储能对应能源营收 0.234 美元（84.28 亿 ÷ 36.0 GWh）。两个都是推算值 | Q3 2026 股东信 |
| 费用 | 2026 年前三季度研发 70.78 亿美元，销售与管理 58.3 亿 | 不直接用；经营成本由“年营收 1,050 亿、自由现金流 25 亿”反推 | Q3 2026 股东信 |
| 薪酬方案的 12 档 | 市值门槛依次是 2.0、2.5、3.0、3.5、4.0、4.5、5.0、5.5、6.0、6.5、7.5、8.5 万亿美元；经营目标是累计交付 2,000 万辆车、FSD 活跃订阅 1,000 万、交付 100 万台机器人、100 万辆 Robotaxi 投入运营，加上调整后 EBITDA 的 8 个门槛（500、800、1,300、2,100、3,000 亿美元，以及三个 4,000 亿）；每档 35,311,992 股 | 同现实值 | [SEC 委托书](https://www.sec.gov/Archives/edgar/data/1318605/000110465925087598/tm252289-4_pre14a.htm) |

**SpaceX 财务**

| 项目 | 现实值 | 游戏初值 | 来源 |
| --- | --- | --- | --- |
| 现金 | 现金及等价物 512.94 亿美元，有价证券 385.61 亿，合计 898.55 亿（2026-09-30） | 900 亿美元 | [10-Q](https://www.sec.gov/Archives/edgar/data/1181412/000162828026066880/spcx-20260930.htm) |
| 债务 | 债务与融资租赁合计 388.44 亿美元（流动 26.98 亿，非流动 361.46 亿）；XAI 担保优先票据的票面利率是 12.5%；各项债务的本金和未动用授信没有查到 | 债务 388 亿美元；12.5% 用作信誉最低时的发债利率 | 10-Q |
| 现金流 | 2026 年前三季度：营收 270.83 亿美元，经营现金流 130.97 亿，购置固定资产 480.69 亿，折旧与摊销 89.34 亿；Q3 营业利润 27.91 亿，前三季度合计 7.05 亿 | 经营现金流占营收 48%（推算），用来定起点的经营成本 | 10-Q |
| 分部营收（Q3） | 发射与航天 17.67 亿美元，通信 52.48 亿；AI 板块里“解决方案与基础设施”70.22 亿、广告 5.38 亿。算力出租和 Grok 的订阅、接口收入合在“解决方案与基础设施”里，没有分开披露；Google 的租约 2026 年 10 月才开始，不在 Q3 里 | 起点年化营收约 693 亿美元：Starlink 订阅 113 亿，其他通信 97 亿，广告 22 亿，发射与航天 71 亿，算力租金 260 亿，Grok 服务 131 亿。比上表的“年化 600 亿”高，因为算进了 Google 的租约 | 10-Q |

**Starship 与发射**

| 项目 | 现实值 | 游戏初值 | 来源 |
| --- | --- | --- | --- |
| 造价与运力 | V3 运力的公开说法在 100–200 吨之间，没有官方数字；Google 论文按 200 吨算，不复用约 460 美元/kg，折合每次约 9,200 万美元；Payload Research 估计整箭约 9,000 万美元（二手转述） | 运力 100 吨（设定：每次约 1 亿美元 ÷ 约 1,000 美元/kg）；整箭造价 9,000 万美元（未核实）。阶段二的 Starship V3 项目把运力升到 200 吨，按 Google 论文的取值（设定，没有一手目标） | [Wikipedia](https://en.wikipedia.org/wiki/List_of_Starship_launches)、[Google 论文](https://arxiv.org/html/2511.19468v2)、[Payload Research](https://payloadspace.com/payload-research-starships-progress-and-exploring-expendable-configuration/) |
| 可靠性 | 15 次综合飞行里 10 次成功（其中 3 次损失了助推器或飞船），5 次失败；最近 6 次都成功（2026-11-13） | 同现实值 | Wikipedia |
| FAA 年发射上限 | Starbase 每年最多 25 次发射、25 次着陆（2025-05，已核对 Federal Register 原文）；LC-39A 每年 44 次（2026-01，二手转述，未核实） | 第 1 个发射台按 Starbase，以后新增的按 LC-39A；环评扩容项目把每台上限乘 1.5，“一天多次发射”节点之后每台 200 次/年（这两个是游戏性常数） | [Federal Register](https://www.govinfo.gov/content/pkg/FR-2025-05-12/html/2025-08232.htm)、Wikipedia |
| Starmind 批文 | 批准 100 万颗，轨道高度 500–1,002 km；批文没有给卫星质量、散热板温度和单次发射颗数 | 同现实值 | [FCC DA 26-1273](https://docs.fcc.gov/public/attachments/DA-26-1273A1.txt) |

**世界基线**

| 项目 | 现实值 | 游戏初值 | 来源 |
| --- | --- | --- | --- |
| 利率 | 美国投资级公司债收益率 5.99%，高收益债 8.42%（2026-12-03）；联邦基金目标利率 3.75%–4.00%（2026-10-28） | 发债利率按信誉在 5.99%（信誉 100）和 12.5%（信誉 0）之间插值 | FRED（[投资级](https://fred.stlouisfed.org/series/BAMLC0A0CMEY)、[高收益](https://fred.stlouisfed.org/series/BAMLH0A0HYM2EY)）、[美联储](https://www.federalreserve.gov/newsevents/pressreleases/monetary20261028a.htm) |
| 数据中心的成本构成 | 造价里服务器占 56%，设施约 30%，网络约 13%；1 GW 的年化总成本约 85 亿美元（服务器约 60%，设施 16%，网络 14%，能源 7%，约 5.94 亿美元/年） | 芯片每瓦 21.3 美元，机房其余部分每瓦 16.7 美元；年化总成本每瓦 8.5 美元，用作算力现货租金的成本底；开局之后新增的地面机房按每瓦每年 0.594 美元记电费 | [Epoch](https://epoch.ai/data-insights/ai-datacenter-cost-breakdown) |
| 自建电源 | 燃气联合循环全项目造价 1,116–2,157 美元/kW，新机组交期 2–6 年（2026-04）；Megapack 261–332 美元/kWh，不含安装；Colossus 1 从开工到通电 122 天（xAI 自述）。三项都是二手转述，未核实 | 燃气电厂每瓦 1.6 美元，Megapack 每 Wh 0.30 美元；每瓦配 1 小时储能，合计每瓦 1.9 美元 | [Bloomberg](https://www.bloomberg.com/news/articles/2026-04-01/gas-turbine-prices-surge-crimping-efforts-to-power-data-centers)、[Teslarati](https://www.teslarati.com/?p=255029)、[Cleanview](https://cleanview.co/reports/behind-the-meter-data-centers/full-report/colossus) |
| 在轨设备的寿命 | SemiAnalysis 假设可用 5 年，辐射造成的可用率 95%，冗余约 20% | 5 年 | [SemiAnalysis](https://newsletter.semianalysis.com/p/to-boldly-go-the-case-for-space-datacenters) |

**工程数据**

| 项目 | 现实值 | 游戏初值 | 来源 |
| --- | --- | --- | --- |
| 散热板 | 白漆涂层的发射率 0.80–0.90（二手转述，未核实）；AI1 的 160 m² 双面散热板散掉 175 kW 要 322 K，散掉 210 kW 要 337 K（自行计算） | 发射率 0.9，工作温度 330 K | [NASA 技术备忘录](https://ntrs.nasa.gov/api/citations/20260002733/downloads/20260002733%20TM%20Final.pdf)、Stefan–Boltzmann 定律 |
| 计算载荷比功率 | 地面的 GB200 NVL72 整柜约 1,360–1,470 kg、132 kW，约 90–97 W/kg（二手转述） | 400 W/kg（设定：在轨载荷不带机柜钢结构和液冷管路，按地面整柜的约 4 倍取，没有公开数据） | [HPE](https://www.hpe.com/int/en/collaterals/collateral.a50009224enw.html) |
| AI1 的质量拆分 | 没有公开数据 | 由别的数推出：整星 = 175 kW ÷ 60 W/kg ≈ 2,917 kg；平台占 15%（设定），约 438 kg；散热板 160 m² × 5 kg/m² = 800 kg；计算载荷 175 kW ÷ 400 W/kg ≈ 438 kg；剩下的太阳翼约 1,242 kg，对应 210 kW，约 169 W/kg，高于 ROSA 实测的 71–124 W/kg。发电里能供给计算载荷的比例是 175 ÷ 210 ≈ 0.83 | 推算 |
| 入轨成本的构成 | Google 论文（运力 200 吨）：每次翻修约为整箭造价的 1%；敏感性分析取 15% 时，复用 100 次的成本升到 38 美元/kg。论文里的“现价”用的是 Falcon 9 的 3,600 美元/kg，没有给 Starship 的现价 | 每次成本 = 整箭造价 ÷ 复用次数 + 翻修 + 推进剂 + 发射场固定成本的分摊。发射场固定成本由起点（每次约 1 亿美元、一年 6 飞）反推，约每个发射台每年 4,500 万美元。按这条公式，运力 200 吨、频次很高时，复用 1、10、100 次约为 462、58、17 美元/kg | Google 论文 |
| 卫星平台成本 | SemiAnalysis 估计太空算力成本约为地面的 4 倍 | 第一颗的平台成本由这个 4 倍反推：4 × 38 − 21.3 − 1,000 ÷ 60 ≈ 114 美元/W，一颗 AI1 约 2,000 万美元；之后按 Wright 定律下降，学习率取锂电的 20%（设定） | SemiAnalysis |

## M3 补充：科技树的现实锚点

做科技树和在轨模块时补查的数（2026-12-05、06），都已写进 `src/data/start2027.ts`。标法同上：标“未核实”的是二手转述，或者没有打开原文。括号里是代码里的键名。

| 项目 | 现实值 | 游戏初值 | 来源 |
| --- | --- | --- | --- |
| 研发人均年成本（researcherCostPerYear） | OpenAI 人均股权薪酬约 150 万美元/年（2025）。只是股权薪酬，不含现金薪酬、算力、办公和管理摊销，也不限于研究员；Yahoo 转载 Fortune 对 WSJ 分析的转述，WSJ 原文没有打开，未核实 | 150 万美元/年，只用来把研究线的钱折算成研发人年（之前是 100 万的设定值） | [Yahoo Finance](https://finance.yahoo.com/news/openai-paying-workers-1-5-154647420.html) |
| 太阳翼阵列比功率：文献上限（solarArrayLiteratureMax） | 航天器太阳翼阵列（含结构）30–165 W/kg（2026，Turyshev 的 Table 5；预印本，打开过，只读了前一半） | “柔性卷展太阳翼”节点的倍数分母：比功率 × 218 / 165 | [arXiv 2604.27197](https://arxiv.org/abs/2604.27197) |
| 太阳翼：ROSA 架构预测（solarArrayRosaArchitectureForecast） | 218 W/kg，预测值，不是实测（2026-08；arXiv 2608.11113 第 2.3.2 节，打开过原文。原始出处是该节引用的 Mejía Escobar & Algora 综述，Joule 9 (2025) 102194，综述本身没有打开） | “柔性卷展太阳翼”节点的目标；“轻量薄膜阵列”“钙钛矿叠层”倍数的分母 | [arXiv 2608.11113](https://arxiv.org/pdf/2608.11113) |
| 太阳翼：MegaFlex 预测（solarArrayMegaFlexForecast） | 250 W/kg，预测值（2026-08；同一节，引自同一篇综述，打开过原文）。同节另引 NASA TechPort 9879：MegaFlex 翼级目标 200 W/kg。MegaFlex 的原始论文 AIAA 2016-1947 没有读到 | “轻量薄膜阵列”“钙钛矿叠层”两个节点各 × 250 / 218 | [arXiv 2608.11113](https://arxiv.org/pdf/2608.11113) |
| 太阳翼：DOE 2035 阵列级目标（solarArrayDoe2035Target） | 不低于 200 W/kg（2026 年空间光伏研讨会）；二手摘要，PDF 无法解析，未核实。同一来源的钙钛矿超薄裸电池 2–3 万 W/kg 是裸电池，不能和阵列比 | 只作对照，写在节点说明里 | [energy.gov](https://www.energy.gov/documents/2026-ieso-space-photovoltaics-workshop) |
| 散热板：Airbus HiPeR（radiatorArealDensityHiPeR） | 柔性薄膜热管板小于 3.5 kg/m²（不含支撑结构），+50 °C 蒸汽温度下单面 370 W/m²（2021 数据表）；只读到搜索摘要，未核实 | “薄膜热管散热板”节点把 5 kg/m² 压到 3.5；“超轻散热膜”再从 3.5 压到 2 | [Airbus](https://www.airbus.com/sites/default/files/2021-09/datasheet-hiper.pdf) |
| 散热板：UNM 热管板（radiatorArealDensityUnm） | 3.08–3.3 kg/m²，取中点 3.19；板温 500–600 K，核电用途（2020）；只读到搜索摘要，未核实 | 没用，只作量级对照 | [UNM ISNPS](https://isnps.unm.edu/reports/ISNPS_Tech_Report_99.pdf) |
| 液滴散热器比质量（radiatorDropletEstimate） | 0.1–10 kg/kW，1987 年分析的估计，没有在轨实测；只读到搜索摘要，未核实 | “液滴散热”节点（D 级，阶段四以后）取 10 kg/kW | [NASA NTRS](https://ntrs.nasa.gov/api/citations/19870010920/downloads/19870010920.pdf) |
| 缩小散热板所需的芯片温度（chipJunctionNeededForSmallRadiator） | 约 175 °C（2026-03 的评论文章；辐射面积正比于 1/T⁴）；H100 最高运行温度 85 °C（二手博客）；只读到搜索摘要，未核实 | 没进公式，只作对照 | [SatNews](https://satnews.com/2026/03/17/the-physics-wall-orbiting-data-centers-face-a-massive-cooling-challenge/) |
| Trillium TPU 剂量试验（trilliumTidTolerance） | 67 MeV 质子束，15 krad(Si) 无硬失效；HBM 在 2 krad 起出现异常；5 年任务约需 750 rad(Si)（2025-11） | 在轨芯片的剂量预算：“抗辐射”节点和在轨批次的辐射老化 | [Google Research](https://research.google/blog/exploring-a-space-based-scalable-ai-infrastructure-system-design/) |
| 太阳同步轨道年剂量（leoDosePerYearSso） | 约 150 rad(Si)/年，约 10 mm 铝等效屏蔽（2025-11），与“5 年 750 rad”一致 | 在轨批次的年剂量基准；SPS 在地球同步轨道再乘一个倍数 | [Google 论文](https://arxiv.org/html/2511.19468v2) |
| Falcon 9 同台最短间隔（falcon9PadTurnaroundSlc40） | SLC-40 45 小时（2026-01，打开过原文）；同年 11 月 SLC-4E 的纪录是 32 小时 | 没用，只作对照 | [Spaceflight Now](https://spaceflightnow.com/2026/01/14/live-coverage-spacex-to-launch-midweek-starlink-mission-on-falcon-9-rocket-from-cape-canaveral/) |
| Falcon 9 助推器最短周转（falcon9BoosterTurnaround） | 9 天（2025-03）；只读到搜索摘要，未核实 | 没用，只作对照 | [Yahoo](https://www.yahoo.com/news/spacex-sets-rocket-record-friday-125613104.html) |
| Starship 发射台所需周转（starshipPadTurnaroundTarget） | 12–24 天，取中点 18 天（NASA 监察报告 2026-03 的引用，二手转述，未核实）；已实现的最短间隔没有官方数字 | “发射台快速周转”节点：台期按区间下沿 12 天相对复用基准 21 天缩短 | [Ecoticias](https://www.ecoticias.com/en/starship-flew-for-the-13th-time-with-a-clean-splashdown-but-the-mars-test-that-matters-most-still-has-not-happened/36794/) |
| 学习率：光伏组件 ITRPV 2026（learningRatePvItrpv2026） | 累计产量每翻一倍降 26%（1976–2025；上一版 24.9%；打开过原文），在上面“学习率”一行的 20–27% 之内 | “光伏产线放量”节点：卫星平台成本 × (1 − 0.26) | [PV Tech](https://www.pv-tech.org/itrpv-2026-solar-industry-maintains-historic-learning-curve-despite-market-turbulence/) |

## M4 补充：需求上限、物理极限与太阳能发电卫星

做阶段二、三时补查的数（2026-12-06），都已写进 `src/data/start2027.ts`。标法同上。

**需求上限与物理极限**

| 项目 | 现实值 | 游戏初值 | 来源 |
| --- | --- | --- | --- |
| Starlink 需求上限（starlinkDemandCap） | 约 10 亿户（区间 5–20 亿，截至 2025-12-31），推算值，未核实。算法：ITU 全球固定宽带 20 份/百人 × 82 亿人 ≈ 16.4 亿条，减中国 6.91 亿、俄罗斯约 0.39 亿（俄罗斯是数据聚合站转述，未核实），约 9.1 亿；新接入的家庭和企业、车船机终端往上加，光纤在城市的成本优势往下减，两头大致抵消，取 10 亿。只算宽带终端订阅，手机直连不算；不随人口和住户增长。区间上端约等于不含中俄的全部住户（SpaceX S-1 的口径，二手）加企业终端 | 用户上限 = min(全网容量 × 每单位容量能带的用户数, 10 亿)，回测同样调用（2019–2026 的结果不变）。对照：10 亿户时游戏的每户月均约 25.7 美元，订阅加其他通信约 5,700 亿美元/年；S-1 的宽带 TAM 是 8,700 亿美元（不含中俄，二手） | [ITU](https://www.itu.int/itu-d/reports/statistics/2025/10/15/ff25-subscriptions)、[中新网（工信部 2025 年通信业统计公报）](https://www.chinanews.com.cn/gn/2026/01-28/10560597.shtml)、[UN WPP 2024](https://www.un.org/development/desa/pd/world-population-prospects-2024) |
| 太阳翼：LISA-T 演示值（solarArrayLisaTDemonstrated） | 378.5 W/kg（2018，NASA STMD 技术演示产业日幻灯片“已演示”一栏，含结构的小卫星阵列；打开过原文）；对照现有水平约 130 W/kg；功率 230.9 W，收拢后 461.8 kW/m³。幻灯片没写是哪件硬件、哪次试验。是演示值，不是物理极限 | 阶段一至三太阳翼迭代节点的上限。树上已有的三个节点把 AI1 太阳翼（约 169 W/kg）乘到约 294 W/kg，已经越过 MegaFlex 和 DOE 目标，查到的阵列级数字里只有它更高。薄膜的物理极限留给阶段五 | [NASA](https://soma.larc.nasa.gov/stp/tdmo/pdf_files/LISA-T_NASA_MSFC_0522p.pdf) |
| 散热板：碳-碳推算值（radiatorArealDensityCarbonCarbon） | 1.45 kg/m²（区间 1.45–2；NASA/TP-1998-207427，1998-10，打开过摘要页）。由碳-碳热管原型的几何与传热性能推算，不是整板实测；NASA Glenn 2008 年的目标是 2，优化设计估计 2.2 kg/m²（摘要） | 散热板迭代节点的下限。树上已有的两个节点把 5 kg/m² 压到 2 kg/m²（NASA 1987 的潜力值），再往下只有它有出处 | [NASA NTRS](https://ntrs.nasa.gov/citations/19980236936) |
| Optimus 材料与制造下限（optimusMaterialFloorUsd） | 约 1,000 美元/台（780–1,260），推算值，未核实。整机 56–63 kg × 高产量复杂机械每 kg 14–20 美元；每 kg 成本按 Tesla 2024 年每车成本约 3.5 万美元 ÷ 整备质量约 1.8–2 吨、再去掉电池估算。质量和成本都是二手。人形机器人的精密执行器更多，现实成本多半更高：这是渐近下限，不是预测 | Optimus 成本迭代节点收敛到的下限 | [Electrek](https://electrek.co/2023/12/13/tesla-unveils-optimus-gen-2-next-generation-humanoid-robot/)、[Tesla 10-K](https://ir.tesla.com/_flysystem/s3/sec/000162828025002993/tsla-20250129-gen.pdf) |

**太阳能发电卫星参考系统（DOE/NASA，1978）**

阶段三的 SPS 按 1978 年 10 月 DOE 与 NASA 的《卫星发电系统参考系统报告》建模。数值从 NSS 镜像的 OCR 文本读出，按报告里的图表核对过，有两处 OCR 错误已改正（下表注明）。金额是 1977 年美元。代码只用其中一部分，其余只作核对。

| 项目 | 现实值 | 游戏初值 | 来源 |
| --- | --- | --- | --- |
| 单星送到电网的功率（spsGridPowerPerSatellite） | 5 GW（直流，到电网接口）；整星 5.3 km × 10.4 km，在地球同步轨道上建造，约 6 个月；规划每年建 2 颗，共 300 GW | 整流天线的默认规格，每座 5 GW | [NTRS 19790013367](https://ntrs.nasa.gov/citations/19790013367)、[NSS 镜像](https://nss.org/wp-content/uploads/2017/07/SSP-DOE-1978-space-solar-power-Reference-System-Report.pdf) |
| 单星太阳阵输出（spsArrayOutputPerSatellite） | 9.08 GW（硅电池） | 游戏里一颗 SPS 的规模；套件和结构的每瓦质量都按它折算 | DOE 1978 |
| 单星截获的太阳功率（spsSolarInterceptedPerSatellite） | 70.81 GW（硅）；太阳到电网的总效率：硅 7.06%，砷化镓铝 6.97% | 只作核对 | DOE 1978 |
| 效率链：太阳阵配电（spsArrayDistributionEfficiency） | 0.9368（9.08 GW → 8.50 GW） | 效率链逐环连乘，从太阳阵输出算到电网 | DOE 1978 |
| 效率链：滑环（spsSlipRingEfficiency） | 0.9995（太阳阵与天线之间的旋转接头） | 同上 | DOE 1978 |
| 效率链：天线配电（spsAntennaDistributionEfficiency） | 0.963（OCR 读成“O.SG3”；按连乘核对：9.08 × 0.9368 × 0.9995 × 0.963 × 0.85 × 0.9653 = 6.72 GW，与图上的辐射功率一致） | 同上 | DOE 1978 |
| 效率链：直流转微波（spsDcToRfEfficiency） | 0.85（速调管；效率链图的 OCR 读成“0.05”，按微波传输效率图 Figure 25 改正） | 同上 | DOE 1978 |
| 效率链：发射天线（spsTransmitAntennaEfficiency） | 0.9653（电阻损耗 0.985 × 指向与子阵、波导公差 0.98） | 同上 | DOE 1978 |
| 效率链：大气（spsAtmosphereEfficiency） | 0.98（平均） | 同上 | DOE 1978 |
| 效率链：整流天线收集（spsRectennaCollectionEfficiency） | 0.89（10 km 口径） | 同上 | DOE 1978 |
| 效率链：整流天线微波转直流（spsRectennaRfToDcEfficiency） | 0.88 | 同上 | DOE 1978 |
| 效率链：并网接口（spsGridInterfaceEfficiency） | 0.97 | 同上 | DOE 1978 |
| 微波传输总效率（spsMptsEfficiency） | 0.63（发射机直流输入到整流天线直流输出；= 0.85 × 0.9653 × 0.98 × 0.89 × 0.88；效率链图的 OCR 读成“83.0%”，按参数图 Figure 14 核对） | 只作核对，代码用逐环的值 | DOE 1978 |
| 发射天线辐射的微波功率（spsRadiatedPowerPerSatellite） | 6.72 GW | 只作核对 | DOE 1978 |
| 整星质量（spsMassPerSatelliteSi） | 50,984 吨（硅，含 25% 余量）：太阳阵 27,258 吨、发射天线 13,382 吨、两者接口 147 吨，小计 40,787 吨，余量 10,197 吨；砷化镓铝方案 34,159 吨 | 只作核对 | DOE 1978 |
| 太阳阵质量（spsSolarArrayMassSi） | 27,258 吨（不含余量）：电池毯 22,051、主结构 3,388、次结构 436、配电 1,134、信息管理 50、姿控 200 吨 | 只作核对 | DOE 1978 |
| 发射天线质量（spsAntennaMass） | 13,382 吨（不含余量）：发射子阵 7,178、热控 2,222、配电 2,189、次结构 786、信息管理 630、主结构 250、姿控 128 吨 | 只作核对 | DOE 1978 |
| 结构质量（spsStructureMassSi） | 4,860 吨（推算：太阳阵与天线的主、次结构 3,388 + 436 + 250 + 786） | 和配电质量合计 ÷ 太阳阵输出，再乘月面结构系数，就是月面造的 SPS 结构每瓦质量 | DOE 1978 |
| 配电质量（spsPowerDistributionMassSi） | 3,323 吨（推算：1,134 + 2,189） | 同上 | DOE 1978 |
| 发射子阵质量（spsTransmitterSubarrayMass） | 7,178 吨（1 km 口径相控阵，7,220 个约 10 m × 10 m 的子阵，速调管功放加开槽波导） | 地球造的发射机电子件每瓦质量 = 它 ÷ 太阳阵输出（约 0.79 g/W）× 0.1（固态功放比速调管轻，游戏性常数，待核），也就是 SPS 套件约 0.079 g/W | DOE 1978 |
| 质量余量（spsMassContingency） | 25% | 只作核对 | DOE 1978 |
| 微波频率（spsFrequency） | 2.45 GHz | 只作核对 | DOE 1978 |
| 发射天线口径（spsTransmitAntennaDiameter） | 1 km | 只作核对 | DOE 1978 |
| 整流天线面积（spsRectennaAreaPerSatellite） | 78.54 km²（10 km × 13 km，对应单星 5 GW，约 15.7 km²/GW）；纬度高时地面面积最多再加约 35 km² | 整流天线的占地按功率比例折算 | DOE 1978 |
| 波束中心功率密度上限（spsBeamCenterPowerDensity） | 230 W/m²（23 mW/cm²）；整流天线边缘 1 mW/cm²，第一旁瓣约 0.08 mW/cm²（距中心约 9 km） | 只作核对 | DOE 1978 |
| 设计寿命（spsDesignLife） | 30 年，没有残值，也不计处置成本 | 只作核对；游戏按每年退化 2%、碰撞 0.1% 计损耗 | DOE 1978 |

## M5 补充：小行星带、水星、戴森群与套娃脑

做阶段四至六时补查的数（2026-12-07），都已写进 `src/data/start2027.ts` 和 `src/sim/physics.ts`。标法同上；“待核”是查不到现成数、游戏取的设定值，区间和查到的数写在现实值一栏。

**工程与材料**

| 项目 | 现实值 | 游戏初值 | 来源 |
| --- | --- | --- | --- |
| 戴森群采集面的面密度（filmArealDensity） | 没有整套采集面的现成数。查到的：裸薄膜钙钛矿电池约 0.005 kg/m²（JKU 2024-09，44 W/g、20.1%，自行换算）；Caltech 空间太阳能整星设计 0.16 kg/m²（2022-06，设计值）；已做出的功率瓦片 4.5 kg/m²（Caltech 2018-06）。Armstrong & Sandberg 2013 的反射膜 3.92 kg/m² 只见二手转述 | 1 kg/m²，设定，待核（区间 0.16–4.5）；把质量换成面积 | [arXiv 2206.08373](https://arxiv.org/abs/2206.08373)、[Caltech](https://chic.caltech.edu/publication/ultralight-energy-converter-tile-for-the-space-solar-power-initiative/)、[JKU](https://research.jku.at/en/publications/resilient-ultrathin-and-high-specific-power-flexible-quasi-2d-per/) |
| 采集面的光电效率（filmEfficiency） | 薄膜钙钛矿冠军 20.1%（JKU 2024-09，地面光强）；四结聚光电池 47.6%（Fraunhofer ISE 2022-05，665 倍聚光）；太空光强（AM0）下的薄膜记录没查到 | 0.25，设定，待核（区间 0.2–0.476）；科技节点“采集薄膜”乘在它算出的 W/kg 上 | [JKU](https://research.jku.at/en/publications/resilient-ultrathin-and-high-specific-power-flexible-quasi-2d-per/)、[Fraunhofer ISE](https://www.ise.fraunhofer.de/en/press-media/press-releases/2022/fraunhofer-ise-develops-the-worlds-most-efficient-solar-cell-with-47-comma-6-percent-efficiency.html) |
| 计算芯片的最高工作温度（chipMaxTempK） | 商用硅约 125 °C（398 K）以上可靠性明显变差（打开过原文）；Honeywell 硅 SOI 连续 225 °C（厂商自称）；NASA Glenn 的 SiC JFET 集成电路在 500 °C 空气中连续工作一年（约 200 个晶体管） | 398 K；节点“耐温芯片”加 100 K。阶段六终局要求第 1 层不超过它 | [arXiv 2404.03510](https://arxiv.org/abs/2404.03510) |
| 计算层的面密度（computeLayerArealDensity） | 芯片层的面密度没查到；散热板潜力值 2 kg/m²（NASA 1987）、碳-碳推算 1.45 kg/m² | 2 kg/m²，设定，待核（区间 1.45–3，上沿给芯片留余量） | [NASA NTRS](https://ntrs.nasa.gov/citations/19870010920) |
| 今天的芯片离兰道尔极限的倍数（landauerEfficiency） | 推算值：H100 级约 1.4×10¹² FLOP/J × 300 K 兰道尔能量 2.87×10⁻²¹ J/bit × 每 FLOP 擦除的比特数 N；N 没有公认值，取 1–32 时为 4×10⁻⁹–1.3×10⁻⁷。逻辑门层面离下限“一千倍以上”（IEEE Spectrum 2025-01，没标出处）；CMOS 物理上限约为现有能效的 200 倍 | 6.4×10⁻⁸（N = 16），推算，待核；只进文明报告的比特率，不进门槛 | [IEEE Spectrum](https://spectrum.ieee.org/reversible-computing)、[arXiv 2312.08595](https://arxiv.org/abs/2312.08595) |
| AU 尺度激光送电的端到端效率（powerBeamEfficiencyAu） | 没有 AU 尺度的实验。微波直流到直流 54%（JPL 1975）；激光到电 20% 以上（DARPA 2025-05，短距离）；Caltech 整星设计端到端 7–14%。衍射估计：1.06 µm 激光跨 2.5×10¹¹ m，收发口径各约 0.7 km，微波要各约 157 km，所以按激光 | 0.3，设定，待核（区间 0.07–0.54） | [NASA NTRS](https://ntrs.nasa.gov/citations/19760009531)、[DARPA](https://www.darpa.mil/news/2025/darpa-program-distance-record-power-beaming)、[arXiv 2206.08373](https://arxiv.org/abs/2206.08373) |

**自复制**

| 项目 | 现实值 | 游戏初值 | 来源 |
| --- | --- | --- | --- |
| 自复制工厂进口的配套占新工厂质量的比例（replicationVitaminShare） | 进口 4–10%（材料闭合度 90–96%，Freitas & Merkle 转述 NASA 1980 之前的引导研究，打开过原文）；NASA 1980 月面工厂的设计目标是完全闭合，100 吨种子里造芯片的设施约 7 吨 | 0.05 作起步值；成熟闭合度靠科技推进，芯片厂建成后为 0 | [Kinematic Self-Replicating Machines 3.13.2.2](https://www.molecularassembler.com/KSRM/3.13.2.2.htm)、[Advanced Automation for Space Missions 第 5 章](https://en.wikisource.org/wiki/Advanced_Automation_for_Space_Missions/Chapter_5) |
| 种子套件里地球配套的比例（replicationSeedVitaminShare） | 没有现成数；按工厂起步时的进口占比取（4–10%） | 0.05，设定，待核 | 同上 |
| 自复制每 kg 的能耗（replicationEnergyPerKg） | 常见材料的隐含能：钢 20.1、铝 155、玻璃 15、铜 42 MJ/kg（维基百科转述 Hammond & Jones 2006，原件没打开）；含芯片与机器人的整机没查到 | 0.5 GJ/kg，设定，待核（区间 0.05–1.6 GJ/kg）；一轮 0.5 年时持续用电约 32 W/kg。舰队用电不随倍增时间变，否则功率读数会泄露它 | [Wikipedia](https://en.wikipedia.org/wiki/Embodied_energy) |

**水星、太阳与其他天体**

| 项目 | 现实值 | 游戏初值 | 来源 |
| --- | --- | --- | --- |
| 水星铁核占质量的份额（mercuryCoreMassShare） | 约 0.74（0.69–0.81），推算值：用 Margot 等 2018 的核半径 2002 km（占行星半径 0.8209）、核密度约 7245 kg/m³、幔加壳密度约 3182 kg/m³ 自行计算（打开过原文） | 0.74 | [arXiv 1806.02024](https://arxiv.org/abs/1806.02024) |
| 水星可采质量份额（mercuryMinableShare） | 幔加壳约 0.26；取 0.8 意味着要采一部分铁核 | 0.8，设定，待核（区间 0.26–1）；阶段五按拆整颗水星、含铁核实现 | 同上 |
| 太阳高能粒子事件总通量随日心距衰减的指数（flareDistanceExponent） | 总通量 R^−α，α 约 1.4–2.7；峰值通量 α 约 2–3.7（Parker Solar Probe 与 Solar Orbiter 的统计，打开过原文）；0.1 AU 以内没查到 | 2；水星轨道（0.387 AU）的事件频率约为地球轨道的 6.7 倍 | [ESA Solar Orbiter](https://www.cosmos.esa.int/web/solar-orbiter/-/science-nugget-radial-dependence-of-solar-energetic-particle-peak-fluxes-and-fluences)、[arXiv 1706.05443](https://arxiv.org/abs/1706.05443) |
| 小行星带总质量（ASTEROID\_BELT\_MASS\_KG） | (4.008 ± 0.029)×10⁻⁴ 个地球质量（3σ），约 2.39×10²¹ kg（EPM2017，Pitjeva & Pitjev 2018，摘要页核实） | 2.39×10²¹ kg；小行星带的代表半径 2.7 AU | [arXiv 1811.05191](https://arxiv.org/abs/1811.05191) |
| 火星、金星的质量与逃逸速度 | 火星 6.4169×10²³ kg、5.03 km/s；金星 4.8673×10²⁴ kg、10.36 km/s（2026-12-07 打开 NSSDC 数据页核实） | 第二物质来源的可采量与提升能 | [NASA NSSDC 火星](https://nssdc.gsfc.nasa.gov/planetary/factsheet/marsfact.html)、[金星](https://nssdc.gsfc.nasa.gov/planetary/factsheet/venusfact.html) |
