/**
 * 2027-01-01 起点数据（现实锚定的初始状态）。
 *
 * 这个文件只放数据，不放逻辑。每一项都是 Datum：游戏初值 value（基本单位）、
 * 现实日期 asOf、来源 source。数值只在现实变了、或数据表 START_2027.md 变了的时候才改；
 * 调游戏节奏改 balance.ts，不要动这里。
 * 数据表日期：2026-12-05。世界线先验在 priors.ts，物理常数在 physics.ts。
 *
 * 约定：
 * - 基本单位：美元、瓦、千克、个、秒；年化量写成每年（/yr）。
 * - 「设定值」「推算值」在 note 里写明；value 与现实值不同（取整、取保守）时，现实值写在 real。
 * - 日期类数据用 Datum<string>，ISO 字符串；季度或“年中”落到季度首月或月份，原话写在 note。
 * - 「物理与工程常数」里没有日期的行，asOf 取来源的发表年份（或 2026，即整理年份）。
 * - verified 只出现在五个需要核对原始出处的条目上：true 表示已打开权威页面确认，
 *   false 表示没找到或只有二手转述（原因在 note）。
 */

export interface Datum<T = number> {
  /** 游戏初值，已换算成基本单位 */
  value: T;
  /** 'USD' | 'USD/yr' | 'W' | 'kg' | 'count' | 'count/yr' | 'USD/kg' | 'bit/s' | 'h' | 'day' | 'ratio' ... */
  unit: string;
  /** 简短中文名 */
  label: string;
  /** 现实数字的日期：'YYYY-MM-DD' | 'YYYY-MM' | 'YYYY' */
  asOf: string;
  /** 来源 URL 或引用，与 START_2027.md 原文一致 */
  source: string;
  /** 数据表「现实值」格，游戏值是取整或保守版本时附上 */
  real?: string;
  /** 数据表给出区间时 */
  range?: [number, number];
  note?: string;
  /** 仅用于需要核对原始出处的五项 */
  verified?: boolean;
}

type Group = Record<string, Datum<number | string>>;

const Q3_LETTER = 'https://www.sec.gov/Archives/edgar/data/1318605/000162828026066738/exhibit9914.htm';
const SPCX_10Q = 'https://www.sec.gov/Archives/edgar/data/1181412/000162828026066880/spcx-20260930.htm';
const WIKI_STARSHIP = 'https://en.wikipedia.org/wiki/List_of_Starship_launches';

const tesla = {
  cash: {
    value: 450e8, unit: 'USD', label: 'Tesla 现金', asOf: '2026-09-30',
    source: 'https://electrek.co/2026/10/22/tesla-cuts-2026-capex-guidance-q3-cash-flow/',
    real: '现金与投资 454 亿美元，另有 300 亿美元未动用授信',
  },
  undrawnCredit: {
    value: 300e8, unit: 'USD', label: 'Tesla 未动用授信', asOf: '2026-09-30',
    source: 'https://electrek.co/2026/10/22/tesla-cuts-2026-capex-guidance-q3-cash-flow/',
  },
  revenue9m2026: {
    value: 787e8, unit: 'USD', label: 'Tesla 2026 前三季度营收', asOf: '2026-09-30', source: Q3_LETTER,
  },
  revenueAnnual: {
    value: 1050e8, unit: 'USD/yr', label: 'Tesla 年营收', asOf: '2026-09-30', source: Q3_LETTER,
    real: '2026 年前三季度营收 787 亿美元',
  },
  freeCashFlow9m2026: {
    value: 18.8e8, unit: 'USD', label: 'Tesla 2026 前三季度自由现金流', asOf: '2026-09-30', source: Q3_LETTER,
  },
  freeCashFlowAnnual: {
    value: 25e8, unit: 'USD/yr', label: 'Tesla 年自由现金流', asOf: '2026-09-30', source: Q3_LETTER,
    real: '前三季度 18.8 亿',
  },
  capex9m2026: {
    value: 130e8, unit: 'USD', label: 'Tesla 2026 前三季度资本开支', asOf: '2026-09-30', source: Q3_LETTER,
  },
  capexGuidance2026: {
    value: 200e8, unit: 'USD/yr', label: 'Tesla 2026 全年资本开支指引', asOf: '2026-09-30', source: Q3_LETTER,
    note: '约数',
  },
  deliveries: {
    value: 1.85e6, unit: 'count/yr', label: 'Tesla 汽车年交付', asOf: '2026-09-30',
    source: 'https://electrek.co/2026/01/02/tesla-tsla-releases-q4-delivery-results/; Q3 股东信 ' + Q3_LETTER,
    real: '2025 年 163.6 万辆；2026 年前三季度 132.5 万辆',
  },
  deliveries2025: {
    value: 1.636e6, unit: 'count/yr', label: 'Tesla 2025 年交付', asOf: '2025',
    source: 'https://electrek.co/2026/01/02/tesla-tsla-releases-q4-delivery-results/',
  },
  deliveries9m2026: {
    value: 1.325e6, unit: 'count', label: 'Tesla 2026 前三季度交付', asOf: '2026-09-30', source: Q3_LETTER,
  },
  storage: {
    value: 50e9, unit: 'Wh/yr', label: 'Tesla 储能年部署', asOf: '2026-09-30', source: Q3_LETTER,
    real: '2025 年 46.7 GWh；2026 年前三季度 36.0 GWh', note: '50 GWh = 50e9 Wh',
  },
  storage2025: {
    value: 46.7e9, unit: 'Wh/yr', label: 'Tesla 2025 年储能部署', asOf: '2025', source: Q3_LETTER,
  },
  storage9m2026: {
    value: 36.0e9, unit: 'Wh', label: 'Tesla 2026 前三季度储能部署', asOf: '2026-09-30', source: Q3_LETTER,
  },
  robotaxiFleet: {
    value: 1800, unit: 'count', label: 'Robotaxi 车队', asOf: '2026-11-26',
    source: 'https://electrek.co/2026/11/09/tesla-robotaxi-san-antonio-launch-geofence/; https://teslanorth.com/2026/11/30/kimbal-musk-tesla-robotaxi-fleet-austin-dallas',
    real: '得州登记 1,107 辆 Cybercab 和 734 辆 Model Y（合计 1,841）',
  },
  robotaxiCities: {
    value: 8, unit: 'count', label: 'Robotaxi 无人监督运营城市', asOf: '2026-11-09',
    source: 'https://electrek.co/2026/11/09/tesla-robotaxi-san-antonio-launch-geofence/',
  },
  cybercabRegisteredTexas: {
    value: 1107, unit: 'count', label: '得州登记 Cybercab', asOf: '2026-11-26',
    source: 'https://teslanorth.com/2026/11/30/kimbal-musk-tesla-robotaxi-fleet-austin-dallas',
  },
  modelYRobotaxiRegisteredTexas: {
    value: 734, unit: 'count', label: '得州登记 Model Y（Robotaxi）', asOf: '2026-11-26',
    source: 'https://teslanorth.com/2026/11/30/kimbal-musk-tesla-robotaxi-fleet-austin-dallas',
  },
  cybercabProductionStart: {
    value: '2026-04', unit: 'date', label: 'Cybercab 得州投产', asOf: '2026-04',
    source: 'https://electrek.co/2026/04/23/tesla-cybercab-production-starts-no-nhtsa-2500-vehicle-cap/',
  },
  cybercabDesignCapacity: {
    value: 125000, unit: 'count/yr', label: 'Cybercab 设计产能', asOf: '2026-04',
    source: 'https://electrek.co/2026/04/23/tesla-cybercab-production-starts-no-nhtsa-2500-vehicle-cap/',
    real: '设计产能超过 12.5 万辆/年', note: '下限，原文是“超过”',
  },
  cybercabActualRate: {
    value: 150, unit: 'count/week', label: 'Cybercab 实际周产量', asOf: '2026-04',
    source: 'https://electrek.co/2026/04/23/tesla-cybercab-production-starts-no-nhtsa-2500-vehicle-cap/',
    note: '推算值，不是官方数字',
  },
  cybercabProduction: {
    value: 8000, unit: 'count/yr', label: 'Cybercab 年产（游戏初值）', asOf: '2026-04',
    source: 'https://electrek.co/2026/04/23/tesla-cybercab-production-starts-no-nhtsa-2500-vehicle-cap/',
    real: '实际约 150 辆/周（推算值）', note: '游戏里可扩产',
  },
  fsdSubscribers: {
    value: 1.8e6, unit: 'count', label: 'FSD 活跃订阅', asOf: '2026-09-30', source: Q3_LETTER,
    real: '174 万（2026 年 Q3）',
  },
  optimusProduction: {
    value: 2e4, unit: 'count/yr', label: 'Optimus 年产（游戏初值）', asOf: '2026-10-21',
    source: 'https://electrek.co/2026/09/25/tesla-optimus-production-ramp-hands-ai-generalization-problems/',
    real: '2026-10-21 宣布在 Fremont 进入“早期生产”；周产量没有官方数字，非官方估计为数百台',
    note: '设定值，灵巧手和泛化能力待研究解锁。核对（2026-12）：Tesla Q3 2026 更新只说 Fremont “早期爬坡”，没有给周产量；'
      + '媒体（The Information 经 Electrek 转述）估计数百台/周，约合 2 万台/年的量级，管理层内部目标是年底前产线能力超过 1,000 台/周。'
      + '没有找到一手官方数字，只有二手转述，所以 verified=false。',
    verified: false,
  },
  optimusStart: {
    value: '2026-10-21', unit: 'date', label: 'Optimus Fremont 早期生产宣布', asOf: '2026-10-21',
    source: 'https://electrek.co/2026/09/25/tesla-optimus-production-ramp-hands-ai-generalization-problems/',
  },
  optimusExternalDeliveryTarget: {
    value: '2027-12', unit: 'date', label: 'Optimus 对外交付目标', asOf: '2026-10-21',
    source: 'https://electrek.co/2026/09/25/tesla-optimus-production-ramp-hands-ai-generalization-problems/',
    note: '原文“2027 年底”',
  },
  terafabAnnounced: {
    value: '2026-03-21', unit: 'date', label: 'Terafab 宣布日', asOf: '2026-03-21',
    source: 'https://electrek.co/2026/03/22/tesla-spacex-terafab-chip-factory-ai-desperation/',
    note: '目前仍是框架协议；试产线在 Giga Texas，主厂址在得州 Grimes 县',
  },
  terafabBuildMonths: {
    value: 24, unit: 'month', label: 'Terafab 建设期（区间中点）', asOf: '2026-12',
    source: 'https://electrek.co/2026/12/02/tesla-spacex-terafab-merger-delay-asml-intel/',
    range: [18, 30], note: '游戏初值是区间 18–30 个月，value 取中点仅作默认；未建成，可立项',
  },
  terafabBuilt: {
    value: 0, unit: 'count', label: 'Terafab 已建成产能（0 = 未建成）', asOf: '2026-12-02',
    source: 'https://electrek.co/2026/12/02/tesla-spacex-terafab-merger-delay-asml-intel/',
  },
  terafabTestChips: {
    value: '2027-06', unit: 'date', label: 'Terafab 测试芯片', asOf: '2026-12-02',
    source: 'https://electrek.co/2026/03/22/tesla-spacex-terafab-chip-factory-ai-desperation/; https://electrek.co/2026/12/02/tesla-spacex-terafab-merger-delay-asml-intel/',
    note: '原文“约 2027 年年中”',
  },
  terafabVolume: {
    value: '2028-07', unit: 'date', label: 'Terafab 量产', asOf: '2026-12-02',
    source: 'https://electrek.co/2026/03/22/tesla-spacex-terafab-chip-factory-ai-desperation/; https://electrek.co/2026/12/02/tesla-spacex-terafab-merger-delay-asml-intel/',
    note: '原文“约 2028 年 Q3”，取 Q3 首月',
  },
  terafabPhaseOneInvestment: {
    value: 16.8e9, unit: 'USD', label: 'Terafab 一期投资', asOf: '2026-08-06',
    source: 'https://electrek.co/2026/03/22/tesla-spacex-terafab-chip-factory-ai-desperation/; https://electrek.co/2026/12/02/tesla-spacex-terafab-merger-delay-asml-intel/; https://gov.texas.gov/news/post/governor-abbott-announces-spacex-expansion-in-grimes-county',
    real: '各方说法从一期 168 亿美元到长期“超过 1,000 亿”不等',
    note: '核对（2026-12）：打开 https://electrek.co/2026-08-06/tesla-spacex-terafab-grimes-county-16-8-billion/ ，原文“initial phase at roughly $16.8 billion”，没有给总额；'
      + '搜索摘要（二手）称 5 月 SpaceX 县级文件写明投资 550 亿美元、最多 1,190 亿美元（最多四期），3 月宣布时的标题数字是 250 亿美元。'
      + '没有一手文件（县文件、州长办公室页面未能核到数字），只有 Electrek 等二手报道，所以 verified=false。长期总额的 1,000 亿美元量级与 550–1,190 亿区间一致。',
    verified: false,
  },
  terafabLongTermInvestment: {
    value: 100e9, unit: 'USD', label: 'Terafab 长期投资（“超过 1,000 亿”）', asOf: '2026-12',
    source: 'https://electrek.co/2026/12/02/tesla-spacex-terafab-merger-delay-asml-intel/',
    range: [55e9, 119e9], note: '数据表原文是长期“超过 1,000 亿”，下限；range 是搜索摘要里的二手区间（550–1,190 亿），未核到一手文件',
    verified: false,
  },
  marketCap: {
    value: 1.58e12, unit: 'USD', label: 'Tesla 市值', asOf: '2026-11-27',
    source: 'https://www.sec.gov/Archives/edgar/data/1318605/000110465925087598/tm252289-4_pre14a.htm',
    real: '约 1.58 万亿美元', note: '数据表“同现实值”；市值来自行情，薪酬方案结构来自委托书',
  },
  compPlanTiers: {
    value: 12, unit: 'count', label: '2025 薪酬方案档数', asOf: '2025',
    source: 'https://www.sec.gov/Archives/edgar/data/1318605/000110465925087598/tm252289-4_pre14a.htm',
  },
  compPlanFirstTierMarketCap: {
    value: 2.0e12, unit: 'USD', label: '薪酬方案第一档市值门槛', asOf: '2025',
    source: 'https://www.sec.gov/Archives/edgar/data/1318605/000110465925087598/tm252289-4_pre14a.htm',
  },
  compPlanTiersUnlocked: {
    value: 0, unit: 'count', label: '已解锁薪酬档数', asOf: '2026-11-27',
    source: 'https://www.sec.gov/Archives/edgar/data/1318605/000110465925087598/tm252289-4_pre14a.htm',
  },
} satisfies Group;

const spacex = {
  // —— 上市与财务 ——
  ipoPrice: {
    value: 135, unit: 'USD/share', label: 'SpaceX IPO 定价', asOf: '2026-06-11',
    source: 'https://www.thestar.com.my/tech/tech-news/2026/06/12/musk039s-spacex-raises-75-billion-in-largest-ipo-ever',
  },
  ipoProceeds: {
    value: 750e8, unit: 'USD', label: 'SpaceX IPO 募资', asOf: '2026-06-11',
    source: 'https://www.thestar.com.my/tech/tech-news/2026/06/12/musk039s-spacex-raises-75-billion-in-largest-ipo-ever',
  },
  marketCap: {
    value: 1.79e12, unit: 'USD', label: 'SpaceX 市值', asOf: '2026-12-04', source: 'https://stockanalysis.com/stocks/spcx/',
  },
  revenueQ1: { value: 46.9e8, unit: 'USD', label: 'SpaceX 2026 Q1 营收', asOf: '2026-03-31', source: SPCX_10Q },
  revenueQ2: { value: 78e8, unit: 'USD', label: 'SpaceX 2026 Q2 营收', asOf: '2026-06-30', source: SPCX_10Q },
  revenueQ3: { value: 146e8, unit: 'USD', label: 'SpaceX 2026 Q3 营收', asOf: '2026-09-30', source: SPCX_10Q },
  aiSegmentRevenueQ3: {
    value: 75.6e8, unit: 'USD', label: 'SpaceX 2026 Q3 AI 板块营收', asOf: '2026-09-30', source: SPCX_10Q,
  },
  aiCapexQ3: {
    value: 164e8, unit: 'USD', label: 'SpaceX 2026 Q3 资本开支', asOf: '2026-09-30', source: SPCX_10Q,
    note: '数据表写“Q3 里 AI 板块营收 75.6 亿，资本开支 164 亿”；资本开支口径（是否仅 AI 板块）原文未区分，按数据表照录',
  },
  revenueAnnualized: {
    value: 600e8, unit: 'USD/yr', label: 'SpaceX 年化营收', asOf: '2026-09-30', source: SPCX_10Q,
    real: '2026 年 Q1–Q3 营收 46.9、78、146 亿美元', note: '游戏初值，取整',
  },
  aiCapexPerYear: {
    value: 660e8, unit: 'USD/yr', label: 'SpaceX AI 资本开支（年化）', asOf: '2026-09-30', source: SPCX_10Q,
    real: 'Q3 资本开支 164 亿；游戏初值每月 55 亿', note: '55 亿美元/月 × 12 = 660 亿/年；PLAN.md 起点表写“约 660 亿”，一致',
  },
  aiCapexPerMonth: {
    value: 55e8, unit: 'USD/month', label: 'SpaceX AI 资本开支（每月）', asOf: '2026-09-30', source: SPCX_10Q,
  },

  // —— 发射：Falcon ——
  falconLaunches2025: {
    value: 165, unit: 'count/yr', label: 'Falcon 2025 年发射', asOf: '2025', source: 'https://en.wikipedia.org/wiki/Falcon_9',
  },
  falconLaunches2026Ytd: {
    value: 129, unit: 'count', label: 'Falcon 2026 年累计发射', asOf: '2026-12-04', source: 'https://en.wikipedia.org/wiki/Falcon_9',
  },
  falconLaunchesPerYear: {
    value: 150, unit: 'count/yr', label: 'Falcon 年发射（游戏初值）', asOf: '2026-12-04', source: 'https://en.wikipedia.org/wiki/Falcon_9',
    real: '2025 年 165 次，2026 年到 12 月 4 日 129 次',
  },
  falconInternalCostPerKg: {
    value: 1500, unit: 'USD/kg', label: 'Falcon 内部成本', asOf: '2026-12-04', source: 'https://en.wikipedia.org/wiki/Falcon_9',
    note: '数据表游戏初值“约 1,500 美元/kg”',
  },
  falcon9ListPrice: {
    value: 74e6, unit: 'USD', label: 'Falcon 9 报价', asOf: '2026-12-04', source: 'https://en.wikipedia.org/wiki/Falcon_9',
  },

  // —— 发射：Starship ——
  starshipFlightsTotal: {
    value: 15, unit: 'count', label: 'Starship 累计综合飞行', asOf: '2026-12-04', source: WIKI_STARSHIP,
  },
  starshipFlights2026: {
    value: 4, unit: 'count', label: 'Starship 2026 年飞行（全部 V3）', asOf: '2026-12-04', source: WIKI_STARSHIP,
  },
  starshipFirstOrbit: {
    value: '2026-09-28', unit: 'date', label: 'Starship 首次入轨', asOf: '2026-09-28',
    source: 'https://spaceflightnow.com/2026/09/28/starship-returns-to-earth-rocket-splashes-down-north-of-hawaii-after-three-hour-flight/',
  },
  starshipFirstDeployedStarlinkV3: {
    value: 26, unit: 'count', label: '首次入轨部署 Starlink V3 数', asOf: '2026-09-28',
    source: 'https://spaceflightnow.com/2026/09/28/starship-returns-to-earth-rocket-splashes-down-north-of-hawaii-after-three-hour-flight/',
  },
  starshipFirstCatch: {
    value: '2026-11-14', unit: 'date', label: 'Starship 首次塔臂接住飞船', asOf: '2026-11-14',
    source: 'https://www.aljazeera.com/news/2026/11/15/almost-magic-as-spacex-craft-caught-mid-air-why-it-matters',
  },
  starshipShipReflights: {
    value: 0, unit: 'count', label: '飞船复飞次数', asOf: '2026-12-04', source: WIKI_STARSHIP, note: '还没有飞船复飞',
  },
  starshipOrbitalRefuelings: {
    value: 0, unit: 'count', label: '在轨加注次数', asOf: '2026-12-04', source: WIKI_STARSHIP, note: '还没有做过在轨加注',
  },
  starshipActualCadenceWeeks: {
    value: 8, unit: 'week', label: 'Starship 实际飞行间隔', asOf: '2026-12-04', source: WIKI_STARSHIP,
    range: [7, 9], real: '实际节奏是 7–9 周一飞', note: 'value 取区间中点，仅供参考',
  },
  starshipPads: {
    value: 1, unit: 'count', label: 'Starship 发射台数（游戏初值）', asOf: '2026-12-04', source: WIKI_STARSHIP,
  },
  starshipFlightsPerYear: {
    value: 6, unit: 'count/yr', label: 'Starship 年飞行次数（游戏初值）', asOf: '2026-12-04', source: WIKI_STARSHIP,
    real: '实际节奏 7–9 周一飞', note: '复用和加注待解锁',
  },
  starshipCostPerFlight: {
    value: 1e8, unit: 'USD', label: 'Starship 每次发射成本', asOf: '2026-12-04', source: WIKI_STARSHIP,
  },
  starshipCostPerKg: {
    value: 1000, unit: 'USD/kg', label: 'Starship 入轨成本', asOf: '2026-12-04', source: WIKI_STARSHIP,
    note: '约数；与 engineering.launchCostStarshipNow 同一数据表数字',
  },
  starshipFaaCapStarbase: {
    value: 25, unit: 'count/yr', label: 'FAA 年发射上限：Starbase', asOf: '2025-05',
    source: WIKI_STARSHIP + '; https://www.govinfo.gov/content/pkg/FR-2025-05-12/html/2025-08232.htm',
    note: '核对（2026-12）：打开 Federal Register 2025-05-12 FAA 公告（2025-08232），原文“up to 25 annual launches, up to 25 annual landings of Starship (second stage)”，'
      + '与数据表一致；Space.com 报道称 FAA 2025 年 5 月的 mitigated FONSI/ROD（https://www.faa.gov/media/94336）将 Starbase 从每年 5 次提到 25 次，该 FAA 页面 403 未能直接打开。',
    verified: true,
  },
  starshipFaaCapLc39a: {
    value: 44, unit: 'count/yr', label: 'FAA 年发射上限：LC-39A', asOf: '2026-01',
    source: WIKI_STARSHIP,
    note: '未核实：FAA 的 LC-39A Final EIS/ROD（faa.gov/space/stakeholder_engagement/spacex_starship_ksc 及 ROD PDF）打开都返回 403，Federal Register 2026-02-03 公告（2026-02108）PDF 无法解析。'
      + '搜索摘要（二手，转述 Federal Register 公告和 FAA ROD）称 FAA 在 2026-01 发布 Final EIS 和 ROD，批准每年最多 44 次发射和 44 次着陆，数字与数据表一致，但我没有亲自打开一手文件。',
    verified: false,
  },

  // —— Starlink ——
  starlinkSubscribers: {
    value: 13.6e6, unit: 'count', label: 'Starlink 用户', asOf: '2026-09-30',
    source: 'https://s21.q4cdn.com/184289198/files/content_files/SpaceX-Third-Quarter-2026-Webcast-Transcript.pdf',
    real: '1,360 万', note: '数据表“同现实值”',
  },
  starlinkArpu: {
    value: 69, unit: 'USD/month', label: 'Starlink 每户月均收入', asOf: '2026-09-30',
    source: 'https://s21.q4cdn.com/184289198/files/content_files/SpaceX-Third-Quarter-2026-Webcast-Transcript.pdf',
  },
  starlinkInOrbit: {
    value: 11179, unit: 'count', label: 'Starlink 在轨卫星', asOf: '2026-12', source: 'https://planet4589.org/space/con/star/stats.html',
  },
  starlinkOperating: {
    value: 9278, unit: 'count', label: 'Starlink 在运行卫星', asOf: '2026-12', source: 'https://planet4589.org/space/con/star/stats.html',
  },

  // —— 算力 ——
  computePower: {
    value: 1.7e9, unit: 'W', label: 'SpaceX 地面算力铭牌功率', asOf: '2026-09-30',
    source: SPCX_10Q + '; https://epoch.ai/data/ai-data-centers/directory/colossus-2',
    real: '1.7 GW', note: '一年前是 0.6 GW',
  },
  computePowerYearAgo: {
    value: 0.6e9, unit: 'W', label: 'SpaceX 一年前算力铭牌功率', asOf: '2025-09-30', source: SPCX_10Q,
  },
  colossus2H100Equivalent: {
    value: 1.48e6, unit: 'count', label: 'Colossus 2 H100 当量', asOf: '2026-12',
    source: 'https://epoch.ai/data/ai-data-centers/directory/colossus-2', real: '约 148 万',
  },

  // —— 算力出租 ——
  leaseAnthropicPerMonth: {
    value: 12.5e8, unit: 'USD/month', label: 'Anthropic 每月租金', asOf: '2026-06',
    source: 'https://www.sec.gov/Archives/edgar/data/1181412/000162828026040364/spaceexplorationtechnologib.htm',
  },
  leaseAnthropicEnd: {
    value: '2029-05', unit: 'date', label: 'Anthropic 租约到期', asOf: '2026-06',
    source: 'https://www.sec.gov/Archives/edgar/data/1181412/000162828026040364/spaceexplorationtechnologib.htm',
  },
  leaseGooglePerMonth: {
    value: 9.2e8, unit: 'USD/month', label: 'Google 每月租金', asOf: '2026-06-05',
    source: 'https://techcrunch.com/2026/06/05/google-will-pay-spacex-920m-per-month-for-compute/',
  },
  leaseGoogleStart: {
    value: '2026-10', unit: 'date', label: 'Google 租约起始', asOf: '2026-06-05',
    source: 'https://techcrunch.com/2026/06/05/google-will-pay-spacex-920m-per-month-for-compute/',
  },
  leaseGoogleEnd: {
    value: '2029-06', unit: 'date', label: 'Google 租约到期', asOf: '2026-06-05',
    source: 'https://techcrunch.com/2026/06/05/google-will-pay-spacex-920m-per-month-for-compute/',
  },
  leaseRevenuePerYear: {
    value: 260e8, unit: 'USD/yr', label: '算力出租年租金（游戏初值）', asOf: '2026-10',
    source: 'https://www.sec.gov/Archives/edgar/data/1181412/000162828026040364/spaceexplorationtechnologib.htm; https://techcrunch.com/2026/06/05/google-will-pay-spacex-920m-per-month-for-compute/',
    real: '(12.5 + 9.2) 亿/月 × 12 = 260.4 亿/年', note: '取整',
  },
  leasedComputeShare: {
    value: 0.3, unit: 'ratio', label: '出租占用算力比例', asOf: '2026-10',
    source: 'https://www.sec.gov/Archives/edgar/data/1181412/000162828026040364/spaceexplorationtechnologib.htm',
    real: '约三成', note: '数据表游戏初值“占用约三成算力”',
  },

  // —— Grok ——
  grokVersion: {
    value: 'Grok 4.7', unit: 'name', label: 'Grok 最新版本', asOf: '2026-09-21', source: 'https://spacexsi.com/news',
  },
  grokAaIndex: {
    value: 35, unit: 'index', label: 'Grok 的 Artificial Analysis 智能指数', asOf: '2026-12', source: 'https://artificialanalysis.ai/leaderboards/models',
  },
  frontierAaIndex: {
    value: 63.5, unit: 'index', label: '领先三家的 Artificial Analysis 智能指数（区间中点）', asOf: '2026-12',
    source: 'https://artificialanalysis.ai/leaderboards/models', range: [62, 65], real: '领先的三家是 62–65',
  },
  grokGapToFrontier: {
    value: 1, unit: 'OOM effective compute', label: 'Grok 落后前沿的有效算力', asOf: '2026-12',
    source: 'https://spacexsi.com/news; https://artificialanalysis.ai/leaderboards/models',
    real: 'METR 的时间跨度榜上没有 Grok', note: '设定值：落后前沿约 1 个量级有效算力，不是测量值',
  },

  // —— 轨道数据中心（FCC Starmind） ——
  orbitalComputeInitial: {
    value: 0, unit: 'W', label: '在轨算力', asOf: '2026-12-04',
    source: 'https://docs.fcc.gov/public/attachments/DA-26-1273A1.txt; https://en.wikipedia.org/wiki/Starmind_(satellite)',
  },
  fccApproval: {
    value: '2026-11-25', unit: 'date', label: 'FCC 批准 Starmind 星座', asOf: '2026-11-25',
    source: 'https://docs.fcc.gov/public/attachments/DA-26-1273A1.txt',
  },
  fccFirstSatelliteDeadline: {
    value: '2033-11-25', unit: 'date', label: 'FCC 首星入轨期限', asOf: '2026-11-25',
    source: 'https://docs.fcc.gov/public/attachments/DA-26-1273A1.txt',
  },
  fccDeploy10pctDeadline: {
    value: '2035', unit: 'year', label: 'FCC 部署 10% 期限', asOf: '2026-11-25',
    source: 'https://docs.fcc.gov/public/attachments/DA-26-1273A1.txt', note: '原文“2035 年前”，截止日具体到日未给出',
  },
  fccDeploy50pctDeadline: {
    value: '2038', unit: 'year', label: 'FCC 部署 50% 期限', asOf: '2026-11-25',
    source: 'https://docs.fcc.gov/public/attachments/DA-26-1273A1.txt', note: '原文“2038 年前”',
  },
  fccDeployAllDeadline: {
    value: '2040', unit: 'year', label: 'FCC 全部部署期限', asOf: '2026-11-25',
    source: 'https://docs.fcc.gov/public/attachments/DA-26-1273A1.txt', note: '原文“2040 年前全部”',
  },
  fccDeploy10pctFraction: {
    value: 0.1, unit: 'ratio', label: 'FCC 2035 年前部署比例', asOf: '2026-11-25', source: 'https://docs.fcc.gov/public/attachments/DA-26-1273A1.txt',
  },
  fccDeploy50pctFraction: {
    value: 0.5, unit: 'ratio', label: 'FCC 2038 年前部署比例', asOf: '2026-11-25', source: 'https://docs.fcc.gov/public/attachments/DA-26-1273A1.txt',
  },
  ai1AvgComputePower: {
    value: 175e3, unit: 'W', label: 'AI1 卫星平均算力功率（设计值）', asOf: '2026-11-25',
    source: 'https://docs.fcc.gov/public/attachments/DA-26-1273A1.txt; https://en.wikipedia.org/wiki/Starmind_(satellite)',
  },
  ai1SolarArrayPower: {
    value: 210e3, unit: 'W', label: 'AI1 太阳翼功率（设计值）', asOf: '2026-11-25',
    source: 'https://docs.fcc.gov/public/attachments/DA-26-1273A1.txt; https://en.wikipedia.org/wiki/Starmind_(satellite)',
  },
  ai1RadiatorArea: {
    value: 160, unit: 'm2', label: 'AI1 散热板面积（设计值）', asOf: '2026-11-25',
    source: 'https://docs.fcc.gov/public/attachments/DA-26-1273A1.txt; https://en.wikipedia.org/wiki/Starmind_(satellite)',
  },
  ai1FirstFlightTarget: {
    value: '2027-10', unit: 'date', label: 'AI1 首飞目标', asOf: '2026-11-25',
    source: 'https://en.wikipedia.org/wiki/Starmind_(satellite)', note: '原文“2027 年 Q4”，取 Q4 首月；还没有发射；游戏初值 AI1 已定型',
  },

  // —— 与 Tesla 合并 ——
  teslaMergerStatus: {
    value: 'evaluating', unit: 'status', label: '与 Tesla 合并状态', asOf: '2026-12-03',
    source: 'https://electrek.co/2026/11/30/tesla-tsla-stock-spacex-merger-january-rush/',
    real: '双方的委员会在评估换股合并，到 2026-12-03 还没有协议', note: '游戏里是开局的第一个决策事件',
  },
} satisfies Group;

const neuralink = {
  implants: {
    value: 35, unit: 'count', label: 'Neuralink 植入人数', asOf: '2026-11-25',
    source: 'https://neuralink.com/updates/neuralink-receives-fda-approval-to-launch-link-pivotal-study/',
    real: '官方口径“超过 30 人”',
  },
  linkPivotalApproval: {
    value: '2026-11-25', unit: 'date', label: 'FDA 批准 LINK 关键性试验', asOf: '2026-11-25',
    source: 'https://neuralink.com/updates/neuralink-receives-fda-approval-to-launch-link-pivotal-study/',
  },
  bandwidth: {
    value: 10, unit: 'bit/s', label: '人机带宽（游戏初值）', asOf: '2026',
    source: 'https://neuralink.com/updates/pretraining-on-50000-hours/; https://neuralink.com/updates/two-years-of-telepathy/',
    real: '光标控制纪录 11.32 bit/s',
  },
  bandwidthRecord: {
    value: 11.32, unit: 'bit/s', label: '光标控制纪录', asOf: '2026',
    source: 'https://neuralink.com/updates/pretraining-on-50000-hours/; https://neuralink.com/updates/two-years-of-telepathy/',
  },
  electrodesN1: {
    value: 1024, unit: 'count', label: 'N1 电极数', asOf: '2026',
    source: 'https://neuralink.com/updates/pretraining-on-50000-hours/; https://neuralink.com/updates/two-years-of-telepathy/',
  },
  electrodesNext: {
    value: 3000, unit: 'count', label: '下一代电极数', asOf: '2026',
    source: 'https://neuralink.com/updates/pretraining-on-50000-hours/; https://neuralink.com/updates/two-years-of-telepathy/',
  },
  valuation: {
    value: 300e8, unit: 'USD', label: 'Neuralink 估值（游戏初值）', asOf: '2026-12',
    source: 'https://www.businessinsider.jp/article/2607-investors-valuing-elon-musks-neuralink-at-42-billion/',
    range: [290e8, 420e8], real: '二级市场成交价对应 290–420 亿',
  },
  lastRoundSize: {
    value: 6.5e8, unit: 'USD', label: 'Neuralink 上一轮融资', asOf: '2025-06',
    source: 'https://www.businessinsider.jp/article/2607-investors-valuing-elon-musks-neuralink-at-42-billion/',
  },
  lastRoundValuation: {
    value: 90e8, unit: 'USD', label: 'Neuralink 上一轮估值', asOf: '2025-06',
    source: 'https://www.businessinsider.jp/article/2607-investors-valuing-elon-musks-neuralink-at-42-billion/', real: '约 90 亿',
  },
} satisfies Group;

const MILE_M = 1609.344;

const boring = {
  vegasLoopLength: {
    value: 3.5 * MILE_M, unit: 'm', label: 'Vegas Loop 运营里程', asOf: '2026-12', source: 'https://www.boringcompany.com/vegas-loop', real: '3.5 英里',
  },
  vegasLoopStations: {
    value: 14, unit: 'count', label: 'Vegas Loop 站数', asOf: '2026-12', source: 'https://www.boringcompany.com/vegas-loop',
  },
  nashvilleBoringStart: {
    value: '2026-02-25', unit: 'date', label: 'Nashville 开始掘进', asOf: '2026-02-25', source: 'https://www.boringcompany.com/vegas-loop',
    note: '数据表该行来源为 Vegas Loop、D 轮公告、Prufrock 三个页面，未单独给 Nashville 页面',
  },
  seriesDRaise: {
    value: 30e8, unit: 'USD', label: 'Boring D 轮融资', asOf: '2026-09-09', source: 'https://www.boringcompany.com/series-d',
  },
  seriesDValuation: {
    value: 230e8, unit: 'USD', label: 'Boring 估值', asOf: '2026-09-09', source: 'https://www.boringcompany.com/series-d',
  },
  prufrockTargetSpeed: {
    value: MILE_M, unit: 'm/week', label: 'Prufrock 公开目标掘进速度', asOf: '2026-12', source: 'https://www.boringcompany.com/prufrock',
    real: '目标每周 1 英里，实际速度没有公布',
  },
  tunnelingSpeed: {
    value: MILE_M / 3, unit: 'm/week', label: '掘进速度（游戏初值，取目标的三分之一）', asOf: '2026-12', source: 'https://www.boringcompany.com/prufrock',
    note: '设定值：公开目标的三分之一，实际速度未公布',
  },
} satisfies Group;

const world = {
  frontierTimeHorizon: {
    value: 40, unit: 'h', label: '前沿模型时间跨度（50% 成功率）', asOf: '2026-11-20',
    source: 'https://metr.org/blog/2026-11-20-q4-2026-capability-update/',
  },
  frontierDoublingTime: {
    value: 110, unit: 'day', label: '时间跨度最近翻倍时间', asOf: '2026-11-20',
    source: 'https://metr.org/blog/2026-11-20-q4-2026-capability-update/',
  },
  aiDataCenterPower: {
    value: 35e9, unit: 'W', label: '全球 AI 数据中心 IT 功率', asOf: '2026-12', source: 'https://epoch.ai/data/data-centers',
    real: '约 35 GW', note: '推算值：Epoch 跟踪的 101 个站点合计 16.3 GW，按其 46% 覆盖率推算',
  },
  aiDataCenterTrackedPower: {
    value: 16.3e9, unit: 'W', label: 'Epoch 跟踪站点合计 IT 功率', asOf: '2026-12', source: 'https://epoch.ai/data/data-centers',
  },
  aiDataCenterTrackedSites: {
    value: 101, unit: 'count', label: 'Epoch 跟踪站点数', asOf: '2026-12', source: 'https://epoch.ai/data/data-centers',
  },
  aiDataCenterCoverage: {
    value: 0.46, unit: 'ratio', label: 'Epoch 覆盖率', asOf: '2026-12', source: 'https://epoch.ai/data/data-centers',
  },
  aiChipStock: {
    value: 32e6, unit: 'H100e', label: 'AI 芯片累计存量（H100 当量）', asOf: '2026-06-30',
    source: 'https://epoch.ai/data-insights/agentic-inference-capacity-growth', real: '累计售出约 3,200 万 H100 当量（2026 年 Q2）',
  },
  aiChipStockGrowth: {
    value: 2.6, unit: 'ratio/yr', label: 'AI 芯片存量年增长倍数', asOf: '2026-06-30',
    source: 'https://epoch.ai/data-insights/agentic-inference-capacity-growth', note: '每年 ×2.6',
  },
  aiCapexBigFour: {
    value: 730e9, unit: 'USD/yr', label: '四大云厂商 AI 资本开支（2026，区间中点）', asOf: '2026',
    source: 'https://www.thedeepfeed.ai/posts/2026-10-29-hyperscaler-capex-hits-supply/', range: [720e9, 740e9], real: '约 7,200–7,400 亿美元',
  },
  aiCapexWithSpaceX: {
    value: 815e9, unit: 'USD/yr', label: 'AI 资本开支含 SpaceX（2026，区间中点）', asOf: '2026',
    source: 'https://www.thedeepfeed.ai/posts/2026-10-29-hyperscaler-capex-hits-supply/', range: [800e9, 830e9], real: '约 8,000–8,300 亿美元',
  },
  aiCapexShareOfWorldOutput: {
    value: 0.0065, unit: 'ratio', label: 'AI 资本开支占世界产出', asOf: '2026',
    source: 'https://www.thedeepfeed.ai/posts/2026-10-29-hyperscaler-capex-hits-supply/', real: '0.65%',
  },
  anthropicRunRate: {
    value: 81e9, unit: 'USD/yr', label: 'Anthropic 年化收入', asOf: '2026-10-31',
    source: 'https://247wallst.com/investing/2026/11/11/anthropic-says-its-revenue-run-rate-jumped-to-an-81-billion-run-rate/',
  },
  openaiRunRate: {
    value: 70e9, unit: 'USD/yr', label: 'OpenAI 年化收入', asOf: '2026-09',
    source: 'https://www.thestar.com.my/tech/tech-news/2026/09/29/openai039s-annual-recurring-revenue-nears-70-billion-axios-reports',
    real: '年化接近 700 亿', note: '“接近 700 亿”，取 700 亿',
  },
  worldOutput: {
    value: 128.0e12, unit: 'USD/yr', label: '世界产出（名义）', asOf: '2026-10', source: 'IMF《世界经济展望》2026 年 10 月',
  },
  worldOutputGrowth: {
    value: 0.031, unit: 'ratio/yr', label: '世界产出增速', asOf: '2026-10', source: 'IMF《世界经济展望》2026 年 10 月',
  },
  laborShare: {
    value: 0.523, unit: 'ratio', label: '劳动报酬占比', asOf: '2026-10', source: 'IMF《世界经济展望》2026 年 10 月',
  },
  primaryEnergy: {
    value: 600e18, unit: 'J/yr', label: '世界一次能源消费', asOf: '2025',
    source: '调研汇总，M0 核对原始出处',
    real: '一次能源 600 EJ',
    note: '核对（2026-12）：Energy Institute《世界能源统计年鉴 2026》（2026-06-30 发布）官方摘要 PDF 打开返回 403；'
      + '搜索摘要和 https://dieselnet.com/news/2026/07energyreview.php （打开，转述 EI 摘要“total energy supply (TES) exceeded 600 EJ in 2025”，较 2024 增 1.7%）及 '
      + 'https://news.rice.edu/news/2026/global-energy-demand-hits-record-high-raising-new-questions-energy-policy （打开，“600 exajoules”）一致。'
      + '数量级与取整都吻合，但没能打开 EI 原文，只有二手转述，所以 verified=false。',
    verified: false,
  },
  primaryEnergyAvgPower: {
    value: 19e12, unit: 'W', label: '一次能源平均功率', asOf: '2025', source: '调研汇总，M0 核对原始出处',
    note: '600 EJ / 一年 ≈ 19 TW；推算值',
  },
  electricityGeneration: {
    value: 32200e12 * 3600, unit: 'J/yr', label: '世界发电量', asOf: '2025',
    source: '调研汇总，M0 核对原始出处',
    real: '发电量 32,200 TWh（= 32,200e12 Wh × 3600 J/Wh ≈ 1.16e20 J）',
    note: '核对（2026-12）：打开 https://ember-energy.org/latest-insights/global-electricity-review-2026/electricity-demand-and-supply-trends/ ，'
      + '原文“Global electricity demand increased by 2.8% (+849 TWh) in 2025, to a new record high of 31,779 TWh”，该页没有给发电总量。'
      + '31,779 TWh 比数据表 32,200 TWh 低约 1.3%（需求口径与发电口径不同，且发电量含损耗；IEA/EI 的发电量口径可能更接近 32,200）。'
      + '量级一致但不是同一口径，没有找到明确写 32,200 TWh 的权威页面，保留数据表值，verified=false。',
    verified: false,
  },
  electricityGenerationTwh: {
    value: 32200, unit: 'TWh/yr', label: '世界发电量（TWh）', asOf: '2025', source: '调研汇总，M0 核对原始出处',
    note: '与 electricityGeneration 同一个数，便于核对原表',
  },
  electricityAvgPower: {
    value: 3.7e12, unit: 'W', label: '发电平均功率', asOf: '2025', source: '调研汇总，M0 核对原始出处', note: '推算值',
  },
  solarAdditions: {
    value: 664e9, unit: 'W/yr', label: '光伏年新增装机', asOf: '2025',
    source: 'https://www.pv-magazine.com/2026/06/22/global-solar-additions-reached-664-gw-in-2025/',
  },
  solarModuleCapacity: {
    value: 1600e9, unit: 'W/yr', label: '光伏组件年产能（区间中点）', asOf: '2025',
    source: 'https://www.pv-magazine.com/2026/06/22/global-solar-additions-reached-664-gw-in-2025/',
    range: [1300e9, 1900e9], real: '约 1,300–1,900 GW/年',
  },
  gridQueueMedianYears: {
    value: 5, unit: 'yr', label: '美国并网排队中位时间（下限）', asOf: '2026',
    source: 'https://eta-publications.lbl.gov/publications/queued-2026-edition-characteristics', real: '超过 5 年',
  },
  cowosNow: {
    value: 130e3, unit: 'wafer/month', label: '台积电 CoWoS 月产能', asOf: '2026-09',
    source: 'https://www.trendforce.com/news/2026-09-14/news-tsmc-reportedly-targets-22-2nm-16-3nm-capacity-boost-by-mid-2027-cowos-to-double-by-2028/',
  },
  cowos2027: {
    value: 200e3, unit: 'wafer/month', label: 'CoWoS 2027 年月产能（下限）', asOf: '2026-09',
    source: 'https://www.trendforce.com/news/2026-09-14/news-tsmc-reportedly-targets-22-2nm-16-3nm-capacity-boost-by-mid-2027-cowos-to-double-by-2028/', real: '2027 年 20 万片以上',
  },
  cowos2028: {
    value: 260e3, unit: 'wafer/month', label: 'CoWoS 2028 年月产能', asOf: '2026-09',
    source: 'https://www.trendforce.com/news/2026-09-14/news-tsmc-reportedly-targets-22-2nm-16-3nm-capacity-boost-by-mid-2027-cowos-to-double-by-2028/',
  },
  dataCenterCostPerWatt: {
    value: 38, unit: 'USD/W', label: '数据中心造价（每瓦 IT 功率）', asOf: '2026',
    source: 'https://epoch.ai/data-insights/ai-datacenter-cost-breakdown', real: '每 GW IT 功率约 380 亿美元', note: '380 亿 / 1e9 W = 38 USD/W',
  },
  humanoidShipmentsH1: {
    value: 22e3, unit: 'count', label: '人形机器人 2026 上半年出货（下限）', asOf: '2026-06-30',
    source: 'https://counterpointresearch.com/en/insights/global-humanoid-robot-shipments-soar-nearly-300-percent-yoy-in-h1-2026', real: '超过 2.2 万台',
  },
  humanoidShipments2026: {
    value: 50e3, unit: 'count/yr', label: '人形机器人 2026 全年出货预计（下限）', asOf: '2026',
    source: 'https://counterpointresearch.com/en/insights/global-humanoid-robot-shipments-soar-nearly-300-percent-yoy-in-h1-2026', real: '全年预计超过 5 万台',
  },
  massToOrbitGlobal2025: {
    value: 2950e3, unit: 'kg/yr', label: '2025 年全球入轨质量（区间中点）', asOf: '2025',
    source: '调研汇总，M0 核对原始出处',
    range: [2700e3, 3200e3], real: '约 2,700–3,200 吨',
    note: '核对（2026-12）：搜索摘要（SEC 上 SpaceX S-1/A，https://www.sec.gov/Archives/edgar/data/1181412/000162828026040364/spaceexplorationtechnologib.htm ，页面过大无法取文）称其写“approximately 2,600 metric tons launched to orbit worldwide in 2025, of which over 80% by SpaceX”，'
      + '低于数据表区间下沿 2,700；Motley Fool 转述为 3,194 吨；BryceTech 只算航天器质量约 2,712 吨（口径不同）。各口径差别大，未找到一手文件确认 2,700–3,200 区间，保留数据表值，verified=false。',
    verified: false,
  },
  massToOrbitSpaceX2025: {
    value: 2213e3, unit: 'kg/yr', label: '2025 年 SpaceX 入轨质量', asOf: '2025',
    source: '调研汇总，M0 核对原始出处',
    real: '2,213 吨',
    note: '搜索摘要称 SpaceX S-1 系列文件写明 2025 年 2,213 公吨（2024 年 1,699，2023 年 1,210；其中内部载荷 1,901、客户载荷 312）。'
      + '该 SEC 文件页面过大（超过 10 MB）无法由工具打开，因而没有亲眼确认，只有搜索摘要，verified=false。数字与数据表一致。',
    verified: false,
  },
  suncatcherPrototypeLaunch: {
    value: '2026-10-01', unit: 'date', label: 'Google Suncatcher 原型发射', asOf: '2026-10-01',
    source: 'https://blog.google/innovation-and-ai/models-and-research/google-research/project-suncatcher-prototype/',
  },
  suncatcherBreakevenLaunchCost: {
    value: 200, unit: 'USD/kg', label: 'Google 认为划算的发射成本上限', asOf: '2026-10-01',
    source: 'https://blog.google/innovation-and-ai/models-and-research/google-research/project-suncatcher-prototype/', real: '降到 200 美元/kg 以下才划算',
  },
  spaceComputeCostRatio: {
    value: 4, unit: 'ratio', label: '太空算力成本 / 地面（SemiAnalysis 估计）', asOf: '2026',
    source: 'https://newsletter.semianalysis.com/p/to-boldly-go-the-case-for-space-datacenters',
  },
  spaceComputeParityYear: {
    value: '2040', unit: 'year', label: '太空算力与地面成本持平年份（SemiAnalysis 估计）', asOf: '2026',
    source: 'https://newsletter.semianalysis.com/p/to-boldly-go-the-case-for-space-datacenters', note: '原文“2040 年前后”',
  },
} satisfies Group;

const engineering = {
  radiatorPlateFlux300K: {
    value: 830, unit: 'W/m2', label: '双面散热板散热（ε=0.9，300 K）', asOf: '2026',
    source: 'Stefan–Boltzmann 定律，自行计算', note: '推算值：2εσT⁴，用于卫星质量配比',
  },
  radiatorPlateFlux350K: {
    value: 1530, unit: 'W/m2', label: '双面散热板散热（ε=0.9，350 K）', asOf: '2026',
    source: 'Stefan–Boltzmann 定律，自行计算', note: '推算值：2εσT⁴',
  },
  radiatorArealDensityIss: {
    value: 15.5, unit: 'kg/m2', label: '散热板面密度：ISS（区间中点）', asOf: '2021',
    source: 'https://www.nasa.gov/wp-content/uploads/2021/02/473486main_iss_atcs_overview.pdf; https://ntrs.nasa.gov/citations/19870010920',
    range: [14, 17], real: 'ISS 是 14–17 kg/m²',
  },
  radiatorArealDensityHeatPipe: {
    value: 5, unit: 'kg/m2', label: '散热板面密度：热管式', asOf: '1987',
    source: 'https://www.nasa.gov/wp-content/uploads/2021/02/473486main_iss_atcs_overview.pdf; https://ntrs.nasa.gov/citations/19870010920', real: '约 5 kg/m²',
  },
  radiatorArealDensityPotential: {
    value: 2, unit: 'kg/m2', label: '散热板面密度：潜力', asOf: '1987',
    source: 'https://www.nasa.gov/wp-content/uploads/2021/02/473486main_iss_atcs_overview.pdf; https://ntrs.nasa.gov/citations/19870010920', real: '潜力约 2 kg/m²',
  },
  solarArraySpecificPowerIss: {
    value: 28, unit: 'W/kg', label: '太阳翼比功率：ISS', asOf: '2026',
    source: 'https://en.wikipedia.org/wiki/Electrical_system_of_the_International_Space_Station; https://rdw.com/product-archive/power/rosa/', real: '约 28 W/kg',
  },
  solarArraySpecificPowerRosa: {
    value: 97.5, unit: 'W/kg', label: '太阳翼比功率：ROSA（区间中点）', asOf: '2026',
    source: 'https://en.wikipedia.org/wiki/Electrical_system_of_the_International_Space_Station; https://rdw.com/product-archive/power/rosa/', range: [71, 124], real: 'ROSA 是 71–124 W/kg',
  },
  satelliteSpecificPowerCritics: {
    value: 23, unit: 'W/kg', label: '整星比功率：批评方（区间中点）', asOf: '2026-04',
    source: 'https://arxiv.org/abs/2604.27197; https://starcloudinc.github.io/wp.pdf', range: [17, 29], real: '批评方算出 17–29 W/kg',
  },
  satelliteSpecificPowerAi1: {
    value: 72.5, unit: 'W/kg', label: '整星比功率：AI1 设计值折算（区间中点）', asOf: '2026-11-25',
    source: 'https://arxiv.org/abs/2604.27197; https://starcloudinc.github.io/wp.pdf', range: [55, 90], real: 'AI1 的设计值折算约 55–90 W/kg',
  },
  satelliteSpecificPowerStarcloud: {
    value: 250, unit: 'W/kg', label: '整星比功率：Starcloud 白皮书隐含（下限）', asOf: '2026',
    source: 'https://arxiv.org/abs/2604.27197; https://starcloudinc.github.io/wp.pdf', real: '隐含 250 W/kg 以上', note: '下限',
  },
  satelliteSpecificPowerStart: {
    value: 60, unit: 'W/kg', label: '整星比功率（游戏初值）', asOf: '2026-12',
    source: 'https://arxiv.org/abs/2604.27197; https://starcloudinc.github.io/wp.pdf', real: '分歧很大：17–29（批评方）、55–90（AI1）、250+（Starcloud）',
    note: '设定值：分歧很大，游戏初值取 60 W/kg',
  },
  chipEfficiencyH100: {
    value: 1.4e12, unit: 'FLOP/J', label: '芯片能效：H100（FP16）', asOf: '2023-12', source: 'https://arxiv.org/abs/2312.08595', note: '用作 η',
  },
  chipEfficiencyCmosHeadroom: {
    value: 200, unit: 'ratio', label: 'CMOS 能效上限相对 H100 的倍数', asOf: '2023-12', source: 'https://arxiv.org/abs/2312.08595',
    real: 'CMOS 的上限约为 H100 的 200 倍', note: '用作 η_max / η；η_max ≈ 200 × 1.4e12 = 2.8e14 FLOP/J',
  },
  learningRatePv: {
    value: 0.235, unit: 'ratio/doubling', label: '学习率：光伏组件（区间中点）', asOf: '2026',
    source: 'https://ourworldindata.org/learning-curve; https://dspace.mit.edu/handle/1721.1/132660; https://doi.org/10.1093/pnasnexus/pgag217',
    range: [0.20, 0.27], real: '累计产量每翻一倍，成本下降 20–27%',
  },
  learningRateLithium: {
    value: 0.20, unit: 'ratio/doubling', label: '学习率：锂电', asOf: '2026',
    source: 'https://ourworldindata.org/learning-curve; https://dspace.mit.edu/handle/1721.1/132660; https://doi.org/10.1093/pnasnexus/pgag217', real: '约 20%',
  },
  learningRateLaunch: {
    value: 0.21, unit: 'ratio/doubling', label: '学习率：发射', asOf: '2026',
    source: 'https://ourworldindata.org/learning-curve; https://dspace.mit.edu/handle/1721.1/132660; https://doi.org/10.1093/pnasnexus/pgag217', real: '约 21%',
  },
  learningRateLaunchSameFamily: {
    value: 0.06, unit: 'ratio/doubling', label: '学习率：同一火箭家族内的发射', asOf: '2026',
    source: 'https://ourworldindata.org/learning-curve; https://dspace.mit.edu/handle/1721.1/132660; https://doi.org/10.1093/pnasnexus/pgag217', real: '同一火箭家族内只有约 6%',
  },
  launchCostStarshipNow: {
    value: 1000, unit: 'USD/kg', label: '入轨成本：Starship 目前', asOf: '2025-11', source: 'https://arxiv.org/abs/2511.19468', real: '约 1,000 美元/kg',
  },
  launchCostReuse10: {
    value: 60, unit: 'USD/kg', label: '入轨成本：复用 10 次', asOf: '2025-11', source: 'https://arxiv.org/abs/2511.19468', real: '约 60 美元/kg',
  },
  launchCostReuse100: {
    value: 15, unit: 'USD/kg', label: '入轨成本：复用 100 次', asOf: '2025-11', source: 'https://arxiv.org/abs/2511.19468', real: '约 15 美元/kg',
  },
  launchCostPropellantFloor: {
    value: 8, unit: 'USD/kg', label: '入轨成本的地板：推进剂', asOf: '2025-11', source: 'https://arxiv.org/abs/2511.19468', real: '其中推进剂约 8 美元/kg',
  },
  selfReplicationSeedMass: {
    value: 100e3, unit: 'kg', label: 'NASA 1980 种子工厂质量', asOf: '1980',
    source: 'https://en.wikisource.org/wiki/Advanced_Automation_for_Space_Missions/Chapter_5.3', real: '100 吨',
  },
  selfReplicationTime: {
    value: 1, unit: 'yr', label: 'NASA 1980 种子工厂复制周期', asOf: '1980',
    source: 'https://en.wikisource.org/wiki/Advanced_Automation_for_Space_Missions/Chapter_5.3', note: 'T_ind 的锚点',
  },
  pvEnergyPaybackTime: {
    value: 1, unit: 'yr', label: '光伏能量回收期', asOf: '2026',
    source: 'https://www.ise.fraunhofer.de/content/dam/ise/de/documents/publications/studies/Photovoltaics-Report.pdf', real: '约 1 年', note: 'T_sp 的锚点',
  },
  massDriverExitVelocity: {
    value: 2.4e3, unit: 'm/s', label: '月面质量投射器出口速度', asOf: '1975', source: 'https://settlement.nss.org/75SummerStudy/Chapt5.html', real: '2.4 km/s',
  },
  massDriverThroughput: {
    value: 1.1e9, unit: 'kg/yr', label: '月面质量投射器年投射量', asOf: '1975', source: 'https://settlement.nss.org/75SummerStudy/Chapt5.html', real: '每年 110 万吨',
  },
  massDriverPower: {
    value: 192e6, unit: 'W', label: '月面质量投射器耗电', asOf: '1975', source: 'https://settlement.nss.org/75SummerStudy/Chapt5.html', real: '192 MW',
  },
  elonTimeHardware: {
    value: 3, unit: 'ratio', label: '“Elon 时间”：硬件（区间中点）', asOf: '2026',
    source: 'https://en.wikipedia.org/wiki/Falcon_Heavy', range: [2, 4], real: '硬件 2–4 倍', note: '由维基百科公开日期计算，推算值',
  },
  elonTimeFalconHeavy: {
    value: 3, unit: 'ratio', label: '“Elon 时间”：Falcon Heavy', asOf: '2026', source: 'https://en.wikipedia.org/wiki/Falcon_Heavy', note: '推算值',
  },
  elonTimeModel3: {
    value: 2, unit: 'ratio', label: '“Elon 时间”：Model 3 周产 5,000 辆', asOf: '2026', source: 'https://en.wikipedia.org/wiki/Falcon_Heavy', note: '推算值',
  },
  elonTimeCybertruck: {
    value: 2, unit: 'ratio', label: '“Elon 时间”：Cybertruck', asOf: '2026', source: 'https://en.wikipedia.org/wiki/Falcon_Heavy', note: '推算值',
  },
  elonTimeSemi: {
    value: 3.25, unit: 'ratio', label: '“Elon 时间”：Semi（区间中点）', asOf: '2026', source: 'https://en.wikipedia.org/wiki/Falcon_Heavy', range: [2.5, 4], real: 'Semi 2.5–4 倍', note: '推算值',
  },
  elonTimeStarshipOrbit: {
    value: 10.5, unit: 'ratio', label: '“Elon 时间”：Starship 入轨（区间中点）', asOf: '2026', source: WIKI_STARSHIP, range: [7, 14], real: 'Starship 入轨 7–14 倍', note: '推算值',
  },
  elonTimeAutonomy: {
    value: 8, unit: 'ratio', label: '“Elon 时间”：自动驾驶（下限）', asOf: '2026',
    source: 'https://en.wikipedia.org/wiki/List_of_predictions_for_autonomous_Tesla_vehicles_by_Elon_Musk', real: '自动驾驶 8 倍以上', note: '下限，原文“8 倍以上”；推算值',
  },
} satisfies Group;

export const START = { tesla, spacex, neuralink, boring, world, engineering } as const;
