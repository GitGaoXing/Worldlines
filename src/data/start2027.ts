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
 * - verified 只出现在需要核对原始出处的条目上：true 表示已打开权威页面确认，
 *   false 表示没找到或只有二手转述（原因在 note）。M0 核对了五项；M2 补的工程数里凡是只有二手转述的也标 false。
 * - TESLA_COMP_PLAN 是一张表（12 档门槛），不是单个 Datum，放在文件末尾，asOf 和 source 写在表上。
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
const SUNCATCHER = 'https://arxiv.org/html/2511.19468v2';
const FCC_STARMIND = 'https://docs.fcc.gov/public/attachments/DA-26-1273A1.txt';
const EPOCH_DC_COST = 'https://epoch.ai/data-insights/ai-datacenter-cost-breakdown';
const SEMIANALYSIS_SPACE = 'https://newsletter.semianalysis.com/p/to-boldly-go-the-case-for-space-datacenters';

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
  debt: {
    value: 95e8, unit: 'USD', label: 'Tesla 债务与融资租赁', asOf: '2026-09-30', source: Q3_LETTER,
    real: '资产负债表合计 95.23 亿美元，其中无追索权债务 92.65 亿',
  },
  revenue9m2026: {
    value: 787e8, unit: 'USD', label: 'Tesla 2026 前三季度营收', asOf: '2026-09-30', source: Q3_LETTER,
  },
  revenueAutomotive9m2026: {
    value: 573.1e8, unit: 'USD', label: 'Tesla 2026 前三季度汽车营收', asOf: '2026-09-30', source: Q3_LETTER,
    note: '含租赁、监管积分和 FSD 订阅',
  },
  revenueEnergy9m2026: {
    value: 84.28e8, unit: 'USD', label: 'Tesla 2026 前三季度能源营收', asOf: '2026-09-30', source: Q3_LETTER,
    note: '储能加光伏',
  },
  revenueServices9m2026: {
    value: 129.31e8, unit: 'USD', label: 'Tesla 2026 前三季度服务及其他营收', asOf: '2026-09-30', source: Q3_LETTER,
  },
  opexRd9m2026: {
    value: 70.78e8, unit: 'USD', label: 'Tesla 2026 前三季度研发费用', asOf: '2026-09-30', source: Q3_LETTER,
  },
  opexSga9m2026: {
    value: 58.3e8, unit: 'USD', label: 'Tesla 2026 前三季度销售与管理费用', asOf: '2026-09-30', source: Q3_LETTER,
  },
  autoRevenuePerVehicle: {
    value: 4.33e4, unit: 'USD', label: '每辆车对应的汽车营收（推算）', asOf: '2026-09-30', source: Q3_LETTER,
    real: '573.1 亿美元 ÷ 132.5 万辆 ≈ 43,300 美元', note: '推算值；汽车营收里含租赁、监管积分和 FSD 订阅，不是整车售价',
  },
  energyRevenuePerWh: {
    value: 0.234, unit: 'USD/Wh', label: '每 Wh 储能部署对应的能源营收（推算）', asOf: '2026-09-30', source: Q3_LETTER,
    real: '84.28 亿美元 ÷ 36.0 GWh ≈ 0.234 美元/Wh', note: '推算值；能源营收里含光伏',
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
  cash: {
    value: 900e8, unit: 'USD', label: 'SpaceX 现金与有价证券', asOf: '2026-09-30', source: SPCX_10Q,
    real: '现金及等价物 512.94 亿美元，有价证券 385.61 亿美元，合计 898.55 亿',
  },
  debt: {
    value: 388e8, unit: 'USD', label: 'SpaceX 债务与融资租赁', asOf: '2026-09-30', source: SPCX_10Q,
    real: '流动部分 26.98 亿美元，非流动部分 361.46 亿美元，合计 388.44 亿',
    note: '各项债务的本金、利率和未动用授信没有查到',
  },
  xaiNotesRate: {
    value: 0.125, unit: 'ratio/yr', label: 'XAI 担保优先票据的票面利率', asOf: '2026-09-30', source: SPCX_10Q,
    real: '12.5%', note: '10-Q 里债务工具的名称带利率；游戏里用作信誉最低时的发债利率',
  },
  revenue9m2026: {
    value: 270.83e8, unit: 'USD', label: 'SpaceX 2026 前三季度营收', asOf: '2026-09-30', source: SPCX_10Q,
  },
  operatingCashFlow9m2026: {
    value: 130.97e8, unit: 'USD', label: 'SpaceX 2026 前三季度经营现金流', asOf: '2026-09-30', source: SPCX_10Q,
  },
  capex9m2026: {
    value: 480.69e8, unit: 'USD', label: 'SpaceX 2026 前三季度购置固定资产', asOf: '2026-09-30', source: SPCX_10Q,
  },
  depreciation9m2026: {
    value: 89.34e8, unit: 'USD', label: 'SpaceX 2026 前三季度折旧与摊销', asOf: '2026-09-30', source: SPCX_10Q,
  },
  operatingIncomeQ3: {
    value: 27.91e8, unit: 'USD', label: 'SpaceX 2026 Q3 营业利润', asOf: '2026-09-30', source: SPCX_10Q,
    real: 'Q3 营业利润 27.91 亿美元；前三季度合计 7.05 亿',
  },
  operatingCashMargin: {
    value: 0.48, unit: 'ratio', label: 'SpaceX 经营现金流占营收（推算）', asOf: '2026-09-30', source: SPCX_10Q,
    real: '130.97 亿 ÷ 270.83 亿 ≈ 48%', note: '推算值；用来定起点的经营成本',
  },
  revenueSpaceQ3: {
    value: 17.67e8, unit: 'USD', label: 'SpaceX 2026 Q3 发射与航天板块营收', asOf: '2026-09-30', source: SPCX_10Q,
  },
  revenueConnectivityQ3: {
    value: 52.48e8, unit: 'USD', label: 'SpaceX 2026 Q3 通信板块营收', asOf: '2026-09-30', source: SPCX_10Q,
    note: 'Starlink 订阅之外还有终端销售、企业与政府业务',
  },
  aiSolutionsRevenueQ3: {
    value: 70.22e8, unit: 'USD', label: 'SpaceX 2026 Q3 AI 板块：解决方案与基础设施', asOf: '2026-09-30', source: SPCX_10Q,
    note: '算力出租和 Grok 的订阅、接口收入合在这一项里，没有分开披露；Google 的租约 2026-10 才开始，不在 Q3 里',
  },
  aiAdvertisingRevenueQ3: {
    value: 5.38e8, unit: 'USD', label: 'SpaceX 2026 Q3 AI 板块：广告', asOf: '2026-09-30', source: SPCX_10Q,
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
    note: '约数：每次约 1 亿美元 ÷ 运力 100 吨，不复用、一年 6 飞。论文的不复用基线见 engineering.launchCostNoReuse',
  },
  starshipPayload: {
    value: 100e3, unit: 'kg', label: 'Starship 单次运力（游戏初值）', asOf: '2026-12-04', source: WIKI_STARSHIP,
    real: 'V3 的公开说法在 100–200 吨之间，没有官方数字', note: '设定值：每次约 1 亿美元 ÷ 约 1,000 美元/kg',
    range: [100e3, 200e3], verified: false,
  },
  starshipPayloadTarget: {
    value: 200e3, unit: 'kg', label: 'Starship 目标运力（Google 论文采用）', asOf: '2025-11', source: SUNCATCHER,
    real: '论文按 200 吨算',
  },
  starshipVehicleCost: {
    value: 90e6, unit: 'USD', label: 'Starship 整箭造价（游戏初值）', asOf: '2025-11',
    source: SUNCATCHER + '; https://payloadspace.com/payload-research-starships-progress-and-exploring-expendable-configuration/',
    real: '论文：不复用约 460 美元/kg、运力 200 吨，折合每次约 9,200 万美元；Payload Research 估计整箭约 9,000 万美元',
    note: '设定值：论文没有给整箭造价，这里由它的不复用成本乘运力反推；Payload Research 的数字只有二手转述', verified: false,
  },
  starshipFlightFailures: {
    value: 5, unit: 'count', label: 'Starship 15 次综合飞行里失败的次数', asOf: '2026-11-13', source: WIKI_STARSHIP,
    real: '10 次成功（其中 3 次损失了助推器或飞船），5 次失败；最近 6 次都成功',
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
  starlinkDemandCap: {
    value: 1e9, unit: 'count', label: 'Starlink 宽带订户的需求上限（可服务市场）', asOf: '2025-12-31',
    source: 'https://www.itu.int/itu-d/reports/statistics/2025/10/15/ff25-subscriptions（ITU Facts and Figures 2025：全球固定宽带 20 份/百人）; '
      + 'https://www.chinanews.com.cn/gn/2026/01-28/10560597.shtml（工信部《2025 年通信业统计公报》：三家基础电信企业固定宽带用户 6.91 亿户）; '
      + 'https://www.un.org/development/desa/pd/world-population-prospects-2024（UN WPP 2024：世界人口 82 亿，2024）',
    range: [5e8, 2e9], real: '不含中俄的现有付费固定宽带约 9.1 亿条线，凑整 10 亿',
    note: 'M4 修复 G1（R-30）补。推算值：ITU 20 份/百人 × 82 亿人 ≈ 16.4 亿条固定宽带，减中国 6.91 亿、俄罗斯约 0.39 亿'
      + '（2024，数据聚合站转述 ITU，未核实）≈ 9.1 亿；新接入的家庭和企业、车船机终端往上加，光纤在城市的成本优势往下减，两头大致抵消，取 10 亿。'
      + '口径：只算宽带终端订阅（与 starlinkSubscribers 同口径：一台终端一份服务），手机直连不算（ARPU 低一个量级，游戏没有单独的直连线）。'
      + '常数：不随人口、住户增长（2027–2045 年约 +15–25%，远小于区间宽度）。区间：下端约为现有市场的一半，'
      + '上端约等于不含中俄的全部住户（约 17.5–18 亿户，SpaceX S-1 的 TAM 口径经二手报道转述，未核实）加企业终端。'
      + '对照：游戏的 ARPU 曲线在 10 亿户时约 25.7 美元/月，订阅加其他通信约 5,700 亿美元/年；S-1 的宽带 TAM 是 8,700 亿美元（不含中俄，二手）。'
      + '调研记录见 M4 修复 G1 的 cap_research.md',
    verified: false,
  },
  starlinkInOrbit: {
    value: 11179, unit: 'count', label: 'Starlink 在轨卫星', asOf: '2026-12', source: 'https://planet4589.org/space/con/star/stats.html',
  },
  starlinkOperating: {
    value: 9278, unit: 'count', label: 'Starlink 在运行卫星', asOf: '2026-12', source: 'https://planet4589.org/space/con/star/stats.html',
  },
  starshipStarlinkV3FullLoad: {
    value: 60, unit: 'count', label: '满载的 Starship 一次带的 Starlink V3 数', asOf: '2026-09-28',
    source: 'https://www.lightreading.com/satellite/starship-reaches-orbit-releases-26-high-capacity-v3-starlink-satellites',
    note: 'M2 补。媒体转述 SpaceX 的说法（最多 60 颗）；首次入轨部署那次带了 26 颗，不是满载。没打开 SpaceX 原文', verified: false,
  },
  starlinkV3CapacityVsV2: {
    value: 10, unit: 'ratio', label: 'Starlink V3 单颗下行容量相对 V2 的倍数', asOf: '2026-09-28',
    source: 'https://www.lightreading.com/satellite/starship-reaches-orbit-releases-26-high-capacity-v3-starlink-satellites',
    real: 'V3 下行约 1 Tbit/s，约为 V2 的 10 倍；上行约 160 Gbit/s，约 22 倍',
    note: 'M2 补。媒体转述 SpaceX 的说法，没打开 SpaceX 原文。M2 B 第二轮起游戏的 Starlink 上限改按容量（bit/s）算，这一项不再进入方程，只留作对照', verified: false,
  },
  starlinkNetworkCapacity: {
    value: 800e12, unit: 'bit/s', label: 'Starlink 全网下行容量（SpaceX 口径）', asOf: '2026-06-30',
    source: 'https://www.ispreview.co.uk/index.php/2026/08/spacex-updates-on-starlinks-v3-broadband-and-v2-mobile-satellite-plans.html',
    real: '约 800 Tbps（9,600 颗宽带卫星）',
    note: 'M2 B 第二轮补。调研文件里最新的 SpaceX 口径点，不外推到 2027-01-01（所以游戏起点的容量偏低约半年的增长，按 2025 年中“每周新增 5 Tbps 以上”约少 100–150 Tbps）。'
      + '只读到搜索摘要，ISPreview 对抓取返回 403，没打开原文。历史序列见 history.ts starlinkCapacity', verified: false,
  },
  starlinkV3Downlink: {
    value: 1e12, unit: 'bit/s', label: 'Starlink V3 单颗下行容量', asOf: '2025-07-15',
    source: 'https://en.wikipedia.org/wiki/Starlink; https://www.theregister.com/2025/07/16/starlink_network_update/',
    real: '1 Tbit/s 下行、160–200 Gbit/s 上行（约为 V2 mini 的 10 倍）',
    note: 'M2 B 第二轮补。Wikipedia 与 The Register 转述 SpaceX 的说法（两页都打开过），不是 SpaceX 原文；是设计值，到 2026-12-05 V3 在运行 0 颗（McDowell）', verified: false,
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
    value: 1.3, unit: 'OOM effective compute', label: 'Grok 落后前沿的有效算力', asOf: '2026-12',
    source: 'https://epoch.ai/eci; https://metr.org/time-horizons/',
    real: 'Epoch 能力指数：Grok 4.7 是 156.2（2026-09-21），2026 年底的前沿纪录是 172.9（Claude Fable 5.2，2026-11-09），差 16.7 分。METR 的时间跨度榜上没有 Grok',
    note: '推算值，不是直接测量：16.7 分按约每 5 分一次时间跨度翻倍是 3.3 次（时间跨度差 1.0 个量级），除以 κ = 0.75 得 1.3 个量级有效算力；'
      + '换算比例和两个读数的区间都算上，合理范围约 1.1–1.5。对照：Grok 4.7 的分数与 GPT-5.2 Pro（157.3，2025-12）相当，即落后前沿约 11 个月。'
      + 'Grok 4（2025-07，146.9）发布时离纪录只差 0.5 分；此后前沿每年约涨 17 分，Grok 每年约 8 分。xAI 发新模型后要重估。v1 是设定值 1。'
      + 'xAI 分数最高的模型不是最新的 4.7，而是上一版 Grok 4.6（2026-08-12，157.6，区间 155.7–159.8）：按它算差 15.2 分，约 3.0 次翻倍，折 1.2 个量级。'
      + '两种算法都在 1.1–1.5 之内，取值不动（按最新版本算，与 grokVersion 一致）。'
      + '口径（2026-12-06 推演侧复核）：κ 是逐世界线抽样的先验（0.55–0.95），这里按 κ 中位 0.75 换算；同一个 1.0 个量级的时间跨度差，'
      + '在 κ = 0.55 的世界线上是 1.8 个量级，κ = 0.95 上是 1.05。游戏在所有世界线上按观测固定开局差距（markets.ts 的设计），只影响平衡，不影响推演。',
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
  fccAuthorizedSatellites: {
    value: 1e6, unit: 'count', label: 'FCC 批准的 Starmind 卫星数', asOf: '2026-11-25', source: FCC_STARMIND,
    real: '100 万颗，轨道高度 500–1,002 km', note: '批文没有给卫星质量、散热板温度、电池类型和单次发射颗数',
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
    real: 'GPT-6 Astra 40 h（区间 13–2,645），Opus 5.5 39 h（12–1,253）', range: [13, 2645],
    note: 'METR 实测到的最高值，量到 2026 年 9 月发布的模型；11 月发布的三款前沿模型（Claude Fable 5.2、GPT-6.2 Astra、Gemini 4 Neon）还没有读数。'
      + '世界模型 2027 年初的起点不是这一项，而是 priors.ts 的 H0_MEDIAN（估计值 60 h，推算过程写在那里）。',
  },
  frontierDoublingTime: {
    value: 110, unit: 'day', label: '时间跨度最近翻倍时间', asOf: '2026-11-20',
    source: 'https://metr.org/blog/2026-11-20-q4-2026-capability-update/',
  },
  metrDoublingSince2019: {
    value: 196, unit: 'day', label: '时间跨度 2019 年以来的平均翻倍时间', asOf: '2026-01-29',
    source: 'https://metr.org/blog/2026-01-29-time-horizon-1-1/',
    note: 'v1.6 口径修正 base 的标定窗：κ 先验按这条 2019–2026 整段趋势标定（196 天 ≈ 0.75 OOM/年视界增速）。priors.ts 的 PARADIGM_BASE_G 引用这一项。',
  },
  paradigmCatchupRate: {
    value: 0.7, unit: 'OOM/yr', label: '起点进行中范式追赶的剩余速率 R（先验中位）', asOf: '2026-12-19',
    range: [0.25, 1.6],
    source: 'https://metr.org/blog/2026-11-20-q4-2026-capability-update/；推导见 sync/drafts/pre-ar-acceleration.md §2',
    note: '推算值：2026 年底读数 105–116 天翻倍 ≈ 1.0 OOM/年视界增速，超出修正后模型无跃迁中位'
      + '（c·κ·1.17 ≈ 0.62，1.17 是起点处 G_CS 年增速中位）的差额折回 G 得 R ≈ 0.7；'
      + '区间宽度来自读数区间与归因不确定。先验在 priors.ts 的 PARADIGM_R_PRIOR，引用这一项。',
  },
  paradigmCatchupYears: {
    value: 1.0, unit: 'yr', label: '起点进行中范式追赶的剩余时长 T_init（先验中位）', asOf: '2026-12-19',
    range: [0.4, 2.5],
    source: 'https://epoch.ai/gradient-updates/why-gpt5-used-less-training-compute-than-gpt45-but-gpt6-probably-wont；sync/drafts/pre-ar-acceleration.md §2',
    note: '推算值：post-training 快速扩展“likely can\'t be sustained for much more than a year”（Epoch，原文 2026-12-19 已核）；'
      + '上尾留给环境生成等续命。先验在 priors.ts 的 PARADIGM_TINIT_PRIOR，引用这一项。',
  },
  aiDataCenterPower: {
    value: 35e9, unit: 'W', label: '全球 AI 数据中心 IT 功率', asOf: '2026-12', source: 'https://epoch.ai/data/data-centers',
    real: '约 35 GW', range: [21e9, 54e9],
    note: '推算值：Epoch 跟踪的 101 个站点合计 16.3 GW，按其 46% 覆盖率推算。Epoch 给覆盖率的 90% 区间是 30–79%，对应 21–54 GW',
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
  usIgYield: {
    value: 0.0599, unit: 'ratio/yr', label: '美国投资级公司债收益率', asOf: '2026-12-03',
    source: 'https://fred.stlouisfed.org/series/BAMLC0A0CMEY', real: '5.99%', note: '游戏里用作信誉最高时的发债利率',
  },
  usHyYield: {
    value: 0.0842, unit: 'ratio/yr', label: '美国高收益债收益率', asOf: '2026-12-03',
    source: 'https://fred.stlouisfed.org/series/BAMLH0A0HYM2EY', real: '8.42%',
  },
  fedFundsUpper: {
    value: 0.04, unit: 'ratio/yr', label: '联邦基金目标利率上限', asOf: '2026-10-28',
    source: 'https://www.federalreserve.gov/newsevents/pressreleases/monetary20261028a.htm', range: [0.0375, 0.04], real: '3.75%–4.00%',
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
  primaryEnergyUseW: {
    value: 600.31 * 3.169e10, unit: 'W', label: '全球总能源供应（平均功率，世界模型的 E_WORLD0_W）', asOf: '2025',
    source: 'https://www.energyinst.org/__data/assets/file/0004/1827616/Statistical-Review-of-World-Energy-PDF-Report.pdf',
    real: '2025 年全球总能源供应（TES）600.31 EJ（2024 年 592.18 EJ，增 1.7%）',
    note: '世界模型 v1.3.1 加：工业复制的上限 = (地面上限 10¹⁵ W + 当时的太空功率) / 这一项（priors.ts 的 E_WORLD0_W，原型同值）。'
      + '来源：Energy Institute《Statistical Review of World Energy 2026》（第 75 版，2026-06-30 发布）完整版 PDF 第 23 页「Total energy Supply」表的 Total World 行，'
      + '2026-12-07 打开原文核对。口径：表注写明只含商品能源（含发电用的现代可再生能源），不含传统生物质；EI 自 2025 年起改用物理能量含量法'
      + '（非燃烧的可再生能源按发电量计，不再按化石燃料等效折算），所以比旧口径的“一次能源消费”小。IEA 的总能源供应另计传统生物质，没有核对。'
      + '换算：按 1 EJ/年 = 3.169×10¹⁰ W，600.31 × 3.169×10¹⁰ W ≈ 1.902×10¹³ W；推算值。',
    verified: true,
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
  spaceComputeLifetimeYears: {
    value: 5, unit: 'yr', label: '在轨算力设备的寿命（SemiAnalysis 的假设）', asOf: '2026', source: SEMIANALYSIS_SPACE,
    real: '假设可用 5 年，辐射造成的可用率 95%，冗余约 20%',
  },
  dataCenterServerCostShare: {
    value: 0.56, unit: 'ratio', label: '数据中心造价里服务器的占比', asOf: '2026', source: EPOCH_DC_COST,
    real: '服务器 56%，设施约 30%，网络约 13%', note: '游戏里芯片单价 = 每瓦造价 × 这个占比，机房造价是其余部分',
  },
  dataCenterTcoPerWattYear: {
    value: 8.5, unit: 'USD/W/yr', label: '数据中心的年化总成本（每瓦 IT 功率）', asOf: '2026', source: EPOCH_DC_COST,
    real: '1 GW 的年化总成本约 85 亿美元：服务器约 60%，设施 16%，网络 14%，能源 7%', note: '推算值：85 亿美元 ÷ 1 GW；用作算力现货租金的成本底',
  },
  dataCenterEnergyCostPerWattYear: {
    value: 0.594, unit: 'USD/W/yr', label: '数据中心的年电费（每瓦 IT 功率）', asOf: '2026-05-14', source: EPOCH_DC_COST,
    real: '1 GW 的年化总成本 85.14 亿美元里，能源约 5.94 亿美元/年，占 7.0%',
    note: 'M2 补。推算值：5.94 亿美元 ÷ 1 GW；2026-12-05 打开原页面核对过。用来给开局之后新增的地面机房记电费', verified: true,
  },
  gasPlantCostPerWatt: {
    value: 1.6, unit: 'USD/W', label: '燃气电厂造价（区间中点）', asOf: '2026-04',
    source: 'https://www.bloomberg.com/news/articles/2026-04-01/gas-turbine-prices-surge-crimping-efforts-to-power-data-centers',
    range: [1.116, 2.157], real: '联合循环全项目 1,116–2,157 美元/kW；新机组交期 2–6 年',
    note: '二手转述（Wood Mackenzie、BloombergNEF、GridLab 的数字经搜索摘要），没有打开原文', verified: false,
  },
  megapackPricePerWh: {
    value: 0.3, unit: 'USD/Wh', label: 'Megapack 价格（区间中点）', asOf: '2026', source: 'https://www.teslarati.com/?p=255029',
    range: [0.261, 0.332], real: '261–332 美元/kWh，不含安装', note: '二手转述，没有找到官方报价', verified: false,
  },
  colossus1BuildDays: {
    value: 122, unit: 'day', label: 'Colossus 1 从开工到通电（xAI 自述）', asOf: '2024-09',
    source: 'https://cleanview.co/reports/behind-the-meter-data-centers/full-report/colossus',
    note: '二手转述，没有打开原文', verified: false,
  },
  spaceComputeParityYear: {
    value: '2040', unit: 'year', label: '太空算力与地面成本持平年份（SemiAnalysis 估计）', asOf: '2026',
    source: 'https://newsletter.semianalysis.com/p/to-boldly-go-the-case-for-space-datacenters', note: '原文“2040 年前后”',
  },
} satisfies Group;

/**
 * M4-L：DOE/NASA 1978 年 SPS 参考系统报告（DOE/ER-0023，Satellite Power System Concept Development and Evaluation Program
 * Reference System Report）。前一个是 NTRS 记录，后一个是 NSS 的扫描件镜像（打开的是镜像，数字读自扫描件的 OCR 文字层）。
 */
const SPS_REF_1978 = 'https://ntrs.nasa.gov/citations/19790013367; https://nss.org/wp-content/uploads/2017/07/SSP-DOE-1978-space-solar-power-Reference-System-Report.pdf';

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
  radiatorEmissivity: {
    value: 0.9, unit: 'ratio', label: '散热板发射率', asOf: '2026-04',
    source: 'https://ntrs.nasa.gov/api/citations/20260002733/downloads/20260002733%20TM%20Final.pdf',
    range: [0.8, 0.9], real: '白漆涂层 0.80–0.90', note: '二手转述，没有打开 NASA 技术备忘录原文', verified: false,
  },
  radiatorTempAi1: {
    value: 330, unit: 'K', label: 'AI1 散热板工作温度（推算，区间中点）', asOf: '2026-11-25',
    source: 'Stefan–Boltzmann 定律，自行计算', range: [322, 337],
    note: '推算值：160 m² 的双面散热板（ε = 0.9）散掉 175 kW 要 322 K，散掉 210 kW 要 337 K',
  },
  computePayloadSpecificPower: {
    value: 400, unit: 'W/kg', label: '计算载荷比功率（设定）', asOf: '2026',
    source: 'https://www.hpe.com/int/en/collaterals/collateral.a50009224enw.html',
    real: '地面的 GB200 NVL72 整柜约 1,360–1,470 kg、132 kW，约 90–97 W/kg',
    note: '设定值：在轨载荷不带机柜钢结构和液冷管路，按地面整柜的约 4 倍取，没有公开数据；整柜数字是二手转述', verified: false,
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
  launchCostNoReuse: {
    value: 460, unit: 'USD/kg', label: '入轨成本：不复用（论文，运力 200 吨）', asOf: '2025-11', source: SUNCATCHER, real: '约 460 美元/kg',
    note: '论文里的现价用的是 Falcon 9 的 3,600 美元/kg，没有给 Starship 的现价',
  },
  launchCostReuse10: {
    value: 60, unit: 'USD/kg', label: '入轨成本：复用 10 次（论文，运力 200 吨）', asOf: '2025-11', source: SUNCATCHER, real: '不高于约 60 美元/kg',
  },
  launchCostReuse100: {
    value: 15, unit: 'USD/kg', label: '入轨成本：复用 100 次（论文，运力 200 吨）', asOf: '2025-11', source: SUNCATCHER, real: '低于约 15 美元/kg',
  },
  launchCostPropellantFloor: {
    value: 8, unit: 'USD/kg', label: '入轨成本的地板：推进剂（论文，运力 200 吨）', asOf: '2025-11', source: SUNCATCHER, real: '推进剂约 8 美元/kg',
  },
  launchRefurbishFraction: {
    value: 0.01, unit: 'ratio', label: '每次翻修成本占整箭造价（论文基线）', asOf: '2025-11', source: SUNCATCHER,
    real: '约 1%；敏感性分析取 15% 时，复用 100 次的成本升到 38 美元/kg',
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
  // ---- M3-C 科技树的现实锚点（调研日期 2026-12-05；verified 标明有没有打开过原文）----
  researcherCostPerYear: {
    value: 1.5e6, unit: 'USD/yr', label: '研发人均年成本参考值：OpenAI 人均股权薪酬（2025）', asOf: '2025',
    source: 'https://finance.yahoo.com/news/openai-paying-workers-1-5-154647420.html', verified: false,
    note: '出处：Yahoo 转载 Fortune 对 WSJ 分析的转述（2026-02-18），打开过转载页，WSJ 原文没有打开。口径差异：这是股权薪酬，不是全口径研发人均成本（没有现金薪酬、算力、办公、管理摊销，也不限于研究员）；调研没有找到专门的研究员口径数字。'
      + '游戏里只用它把研究线的钱折算成研发人年，量级对即可；之前地基里是 100 万美元的设定值。',
  },
  solarArrayLiteratureMax: {
    value: 165, unit: 'W/kg', label: '航天器太阳翼阵列比功率：文献调研范围上限（含结构）', asOf: '2026',
    source: 'https://arxiv.org/abs/2604.27197', range: [30, 165], verified: true,
    note: 'Turyshev，Table 5；打开过，但只读了前一半，预印本',
  },
  solarArrayRosaArchitectureForecast: {
    value: 218, unit: 'W/kg', label: '太阳翼比功率：ROSA 架构预测值（非实测）', asOf: '2026-08',
    source: 'https://arxiv.org/pdf/2608.11113', verified: true,
    note: '打开过原文（Maraqten 等，2026-08-11）：第 2.3.2 节写 ROSA 约 218 W/kg，是预测值，不是实测；'
      + '原始出处是该节引用的 Mejía Escobar & Algora 综述（Joule 9 (2025) 102194），综述本身没有打开。综述称可展开阵列阵列级 > 100 W/kg',
  },
  solarArrayMegaFlexForecast: {
    value: 250, unit: 'W/kg', label: '太阳翼比功率：MegaFlex 预测值（非实测）', asOf: '2026-08',
    source: 'https://arxiv.org/pdf/2608.11113', verified: true,
    note: '打开过原文：同一节写 MegaFlex 约 250 W/kg，预测值，引自同一篇 Joule 2025 综述；同节另引 NASA TechPort 9879：MegaFlex 翼级目标 200 W/kg。'
      + 'MegaFlex 的原始论文 AIAA 2016-1947 没有读到（页面 403）',
  },
  solarArrayDoe2035Target: {
    value: 200, unit: 'W/kg', label: '太阳翼比功率：DOE 空间光伏研讨会 2035 年阵列级目标（下限）', asOf: '2026',
    source: 'https://www.energy.gov/documents/2026-ieso-space-photovoltaics-workshop', verified: false,
    note: '二手摘要，PDF 无法解析；同一来源的钙钛矿超薄电池裸电池 2–3 万 W/kg 是裸电池，不能与阵列比',
  },
  radiatorArealDensityHiPeR: {
    value: 3.5, unit: 'kg/m2', label: '散热板面密度：Airbus HiPeR 柔性薄膜热管板（上限，不含支撑结构）', asOf: '2021',
    source: 'https://www.airbus.com/sites/default/files/2021-09/datasheet-hiper.pdf', verified: false,
    note: '只读到搜索摘要（PDF 解析失败）：质量小于 3.5 kg/m²，+50 °C 蒸汽温度下单面 370 W/m²',
  },
  radiatorArealDensityUnm: {
    value: 3.19, unit: 'kg/m2', label: '散热板面密度：UNM 热管板（区间中点）', asOf: '2020',
    source: 'https://isnps.unm.edu/reports/ISNPS_Tech_Report_99.pdf', range: [3.08, 3.3], verified: false,
    note: '只读到搜索摘要；板温 500–600 K（核电用途），远高于计算芯片所需，仅作量级对照',
  },
  radiatorDropletEstimate: {
    value: 10, unit: 'kg/kW', label: '液滴散热器比质量（1987 年分析的估计，非实测）', asOf: '1987',
    source: 'https://ntrs.nasa.gov/api/citations/19870010920/downloads/19870010920.pdf', range: [0.1, 10], verified: false,
    note: '只读到搜索摘要；没有找到在轨实测，所以树上这个节点按 D 级、阶段四以后',
  },
  chipJunctionNeededForSmallRadiator: {
    value: 175, unit: 'degC', label: '缩小散热板所需的芯片工作温度（评论文章）', asOf: '2026-03',
    source: 'https://satnews.com/2026/03/17/the-physics-wall-orbiting-data-centers-face-a-massive-cooling-challenge/', verified: false,
    note: '只读到搜索摘要：辐射面积正比于 1/T⁴。H100 的 nvidia-smi 最大运行温度 85 °C（二手博客）。车规与宇航级结温上限没有找到来源',
  },
  trilliumTidTolerance: {
    value: 15e3, unit: 'rad(Si)', label: 'Trillium TPU 质子束试验：总电离剂量无硬失效', asOf: '2025-11',
    source: 'https://research.google/blog/exploring-a-space-based-scalable-ai-infrastructure-system-design/', verified: true,
    note: '67 MeV 质子；5 年任务要求约 750 rad(Si)，HBM 在 2 krad 起出现异常（约 3 倍余量）',
  },
  leoDosePerYearSso: {
    value: 150, unit: 'rad(Si)/yr', label: '太阳同步轨道年剂量（约 10 mm 铝等效屏蔽）', asOf: '2025-11',
    source: SUNCATCHER, verified: true, note: '与 750 rad / 5 年一致',
  },
  falcon9PadTurnaroundSlc40: {
    value: 45, unit: 'h', label: 'Falcon 9 同一发射台最短间隔（SLC-40）', asOf: '2026-01',
    source: 'https://spaceflightnow.com/2026/01/14/live-coverage-spacex-to-launch-midweek-starlink-mission-on-falcon-9-rocket-from-cape-canaveral/',
    verified: true, note: '打开过原文。同年 11 月 SLC-4E 的纪录是 32 小时（另一页，打开过）；摘要称 SLC-40 纪录可能已更低，没核',
  },
  falcon9BoosterTurnaround: {
    value: 9, unit: 'day', label: 'Falcon 9 同一助推器最短周转', asOf: '2025-03',
    source: 'https://www.yahoo.com/news/spacex-sets-rocket-record-friday-125613104.html', verified: false, note: '只读到搜索摘要',
  },
  starshipPadTurnaroundTarget: {
    value: 18, unit: 'day', label: 'Starship 发射台所需周转（NASA 监察报告引用，区间中点）', asOf: '2026-09',
    source: 'https://www.ecoticias.com/en/starship-flew-for-the-13th-time-with-a-clean-splashdown-but-the-mars-test-that-matters-most-still-has-not-happened/36794/',
    range: [12, 24], verified: false, note: '二手转述 2026-03 的 NASA 监察报告；已实现的最短间隔没有官方数字（Flight 12 → 13 含推迟约 63 天，低权威二手）',
  },
  learningRatePvItrpv2026: {
    value: 0.26, unit: 'ratio/doubling', label: '学习率：光伏组件（ITRPV 2026，1976–2025）', asOf: '2026-06',
    source: 'https://www.pv-tech.org/itrpv-2026-solar-industry-maintains-historic-learning-curve-despite-market-turbulence/', verified: true,
    note: '打开过原文；上一版 24.9%。与 learningRatePv 的区间 0.20–0.27 一致',
  },
  // ---- M4 修复 G8 可重复节点的物理极限（调研 2026-12-06；调度方 QB-7：设计里标“待核”的上下限进 START 之前先查出处）----
  // CMOS 上限（chipEfficiencyCmosHeadroom）与月面倍增的下限（selfReplicationTime 一年）沿用上面已有的条目，核对结果见各节点的说明。
  solarArrayLisaTDemonstrated: {
    value: 378.5, unit: 'W/kg', label: '太阳翼阵列比功率：NASA LISA-T 演示值（小卫星阵列，含结构）', asOf: '2018',
    source: 'https://soma.larc.nasa.gov/stp/tdmo/pdf_files/LISA-T_NASA_MSFC_0522p.pdf', verified: true,
    note: '打开过原文（NASA STMD 2018 技术演示产业日幻灯片）：“已演示”一栏质量 378.5 W/kg，对照现有水平约 130 W/kg；功率 230.9 W（6U 级，现有约 80 W），'
      + '收拢 461.8 kW/m³。幻灯片没写是哪件硬件、哪次试验。G8 太阳翼迭代用它作阶段一至三的阵列级上限：节点表已有的三个节点把 AI1 太阳翼'
      + '（约 169 W/kg）乘到约 294 W/kg，已越过 solarArrayMegaFlexForecast 的 250（预测值；NASA TechPort 9879 给 MegaFlex 的翼级目标是 200 W/kg）'
      + '与 DOE 2035 目标 200，查到的阵列级数字里只有它比树走得更远。是演示值，不是物理极限；薄膜的物理极限（效率 × 太阳常数 ÷ 面密度）留给阶段五',
  },
  radiatorArealDensityCarbonCarbon: {
    value: 1.45, unit: 'kg/m2', label: '散热板面密度：碳-碳复合材料热管散热板（由原型推算）', asOf: '1998-10',
    source: 'https://ntrs.nasa.gov/citations/19980236936', range: [1.45, 2], verified: true,
    note: 'Juhasz，NASA/TP-1998-207427（NASA Lewis）。打开过原文摘要页：由实测的碳-碳热管原型的几何与传热性能推算出 1.45 kg/m²，不是整板实测。'
      + 'G8 散热板迭代用它作下限：节点表已有的两个节点把 5 kg/m² 的热管板压到 radiatorArealDensityPotential 的 2 kg/m²（NASA 1987，原文核对过），'
      + '再往下只有这个推算值有出处。区间上沿取 1987 年的潜力值 2；NASA Glenn 2008 年的碳-碳散热板目标 2、优化设计估计 2.2 kg/m²（ntrs 20080048181，摘要）',
  },
  optimusMaterialFloorUsd: {
    value: 1000, unit: 'USD', label: 'Optimus 单位成本的材料与制造下限（推算）', asOf: '2025-01',
    source: 'https://electrek.co/2023/12/13/tesla-unveils-optimus-gen-2-next-generation-humanoid-robot/; https://ir.tesla.com/_flysystem/s3/sec/000162828025002993/tsla-20250129-gen.pdf',
    range: [780, 1260], verified: false,
    note: '推算值：整机质量 × 高产量复杂机械每 kg 的制造成本。质量：第一代约 73 kg（2022 AI Day），第二代 Tesla 称轻 10 kg（约 63 kg；第三方规格页写 56–57 kg，'
      + 'Tesla 没有公布），都是二手。每 kg 成本：Tesla 2024 年三、四季度每车成本约 3.5 万美元（季度更新，二手摘要）÷ 整备质量约 1.8–2 吨 ≈ 17–19 美元/kg，'
      + '去掉电池约 14 美元/kg；整备质量没有核对。56–63 kg × 14–20 美元/kg ≈ 780–1,260 美元。人形机器人每 kg 的精密执行器更多，现实成本多半更高：这是渐近的下限，不是预测',
  },
  // ---- M4-L 太阳能发电卫星（SPS）：DOE/NASA 1978 年参考系统（DOE/ER-0023，1978-10；调研 2026-12-06）----
  // 打开的是 NSS 的扫描件镜像（NTRS 的 PDF 太大，抓不下来），数字读自扫描件的 OCR 文字层；OCR 读错的数（一张图里的“0.05”“83.0%”）
  // 用另一张图和连乘核对过，写在 note。参考系统有硅（聚光比 1）和砷化镓铝（聚光比 2）两个方案，这里取硅方案，另一个写在 real / note。
  spsGridPowerPerSatellite: {
    value: 5e9, unit: 'W', label: 'SPS 参考系统：单星送到电网接口的功率', asOf: '1978-10', source: SPS_REF_1978, verified: true,
    real: '现代对照（只作对照，不进计算；2026-12-06 打开原页核对）：Caltech SSPD-1（2023-01-03 发射）上的 MAPLE 于 2023-03-03 在轨演示无线输电，'
      + '点亮接收端的 LED，地面 Moore 实验室屋顶的接收机按预期时间与频率收到信号，未公布功率与效率'
      + '（https://www.caltech.edu/about/news/in-a-first-caltechs-space-solar-power-demonstrator-wirelessly-transmits-power-in-space）；'
      + 'ESA SOLARIS 是 2022-09 提出的研发计划，目标是 2025 年决定欧洲是否启动空间太阳能电站计划'
      + '（https://esa.int/Enabling_Support/Space_Engineering_Technology/SOLARIS/Plan_to_research_solar_power_from_space）',
    note: '原文“5 GW DC to the utility interface”；整星 5.3 km × 10.4 km，在 GEO 上建造（约 6 个月）。规划假设每年建 2 颗、共 300 GW，1977 年美元',
  },
  spsArrayOutputPerSatellite: {
    value: 9.08e9, unit: 'W', label: 'SPS 参考系统：单星太阳阵输出（硅）', asOf: '1978-10', source: SPS_REF_1978, verified: true,
    note: '效率链图（Figure 5）：阵列输出 9.08 GW → 阵列配电 → 8.50 GW → 滑环 → 天线配电 → 直流转微波 → 发射天线 → 辐射 6.72 GW → 大气 → 整流天线收集、整流 → 并网 → 5 GW',
  },
  spsSolarInterceptedPerSatellite: {
    value: 70.81e9, unit: 'W', label: 'SPS 参考系统：单星截获的太阳功率（硅）', asOf: '1978-10', source: SPS_REF_1978, verified: true,
    real: '砷化镓铝方案 71.77 GW', note: '太阳 → 电网的总效率：硅 7.06%、砷化镓铝 6.97%',
  },
  spsArrayDistributionEfficiency: {
    value: 0.9368, unit: 'ratio', label: 'SPS 效率链：太阳阵配电', asOf: '1978-10', source: SPS_REF_1978, verified: true,
    note: '效率链图（Figure 5）：9.08 GW × 0.9368 ≈ 8.50 GW',
  },
  spsSlipRingEfficiency: {
    value: 0.9995, unit: 'ratio', label: 'SPS 效率链：滑环（太阳阵与天线之间的旋转接头）', asOf: '1978-10', source: SPS_REF_1978, verified: true,
    note: '效率链图（Figure 5）',
  },
  spsAntennaDistributionEfficiency: {
    value: 0.963, unit: 'ratio', label: 'SPS 效率链：天线配电', asOf: '1978-10', source: SPS_REF_1978, verified: true,
    note: 'OCR 读成“O.SG3”；9.08 × 0.9368 × 0.9995 × 0.963 × 0.85 × 0.9653 = 6.72 GW，与图上的辐射功率一致',
  },
  spsDcToRfEfficiency: {
    value: 0.85, unit: 'ratio', label: 'SPS 效率链：直流转微波（速调管）', asOf: '1978-10', source: SPS_REF_1978, verified: true,
    note: '效率链图的 OCR 读成“0.05”；按微波传输效率图（Figure 25，DC-RF CONVERSION 0.85）和上面的连乘核对',
  },
  spsTransmitAntennaEfficiency: {
    value: 0.9653, unit: 'ratio', label: 'SPS 效率链：发射天线', asOf: '1978-10', source: SPS_REF_1978, verified: true,
    note: '= 天线电阻损耗 0.985 × 机械指向与子阵、波导公差 0.98',
  },
  spsAtmosphereEfficiency: {
    value: 0.98, unit: 'ratio', label: 'SPS 效率链：大气（平均）', asOf: '1978-10', source: SPS_REF_1978, verified: true,
    note: '效率链图（Figure 5）与微波传输效率图（Figure 25）一致',
  },
  spsRectennaCollectionEfficiency: {
    value: 0.89, unit: 'ratio', label: 'SPS 效率链：整流天线收集（10 km 口径）', asOf: '1978-10', source: SPS_REF_1978, verified: true,
    note: '效率链图（Figure 5）与微波传输效率图（Figure 25）一致',
  },
  spsRectennaRfToDcEfficiency: {
    value: 0.88, unit: 'ratio', label: 'SPS 效率链：整流天线微波转直流', asOf: '1978-10', source: SPS_REF_1978, verified: true,
    note: '效率链图（Figure 5）与微波传输效率图（Figure 25）一致',
  },
  spsGridInterfaceEfficiency: {
    value: 0.97, unit: 'ratio', label: 'SPS 效率链：并网接口', asOf: '1978-10', source: SPS_REF_1978, verified: true,
    note: '效率链图（Figure 5）：整流天线直流 → 电网接口 5 GW',
  },
  spsMptsEfficiency: {
    value: 0.63, unit: 'ratio', label: 'SPS 微波传输总效率（发射机直流输入 → 整流天线直流输出）', asOf: '1978-10', source: SPS_REF_1978, verified: true,
    note: '0.85 × 0.9653 × 0.98 × 0.89 × 0.88 = 0.630；效率链图的 OCR 读成“83.0%”，按参数图（Figure 14，MPTS EFFICIENCY 63%）核对。只作核对，代码用逐环的值',
  },
  spsRadiatedPowerPerSatellite: {
    value: 6.72e9, unit: 'W', label: 'SPS 参考系统：发射天线辐射的微波功率', asOf: '1978-10', source: SPS_REF_1978, verified: true,
    note: '效率链图（Figure 5）；= 太阳阵输出 × 阵列配电 × 滑环 × 天线配电 × 直流转微波 × 发射天线（只作核对）',
  },
  spsMassPerSatelliteSi: {
    value: 50.984e6, unit: 'kg', label: 'SPS 参考系统：整星质量（硅，含 25% 余量）', asOf: '1978-10', source: SPS_REF_1978, verified: true,
    real: '砷化镓铝方案 34.159 × 10⁶ kg', note: '质量表（×10⁶ kg）：太阳阵 27.258、发射天线 13.382、阵列与天线接口 0.147，小计 40.787，余量 10.197',
  },
  spsSolarArrayMassSi: {
    value: 27.258e6, unit: 'kg', label: 'SPS 参考系统：太阳阵质量（硅，不含余量）', asOf: '1978-10', source: SPS_REF_1978, verified: true,
    note: '其中（×10⁶ kg）电池毯 22.051、主结构 3.388、次结构 0.436、配电 1.134、信息管理 0.050、姿控 0.200',
  },
  spsAntennaMass: {
    value: 13.382e6, unit: 'kg', label: 'SPS 参考系统：发射天线质量（不含余量）', asOf: '1978-10', source: SPS_REF_1978, verified: true,
    note: '其中（×10⁶ kg）发射子阵 7.178、热控 2.222、配电 2.189、次结构 0.786、信息管理 0.630、主结构 0.250、姿控 0.128',
  },
  spsStructureMassSi: {
    value: 4.86e6, unit: 'kg', label: 'SPS 参考系统：结构质量（太阳阵与天线的主、次结构，不含余量）', asOf: '1978-10', source: SPS_REF_1978, verified: true,
    note: '推算值：质量表 3.388 + 0.436 + 0.250 + 0.786（×10⁶ kg）',
  },
  spsPowerDistributionMassSi: {
    value: 3.323e6, unit: 'kg', label: 'SPS 参考系统：配电质量（太阳阵与天线，不含余量）', asOf: '1978-10', source: SPS_REF_1978, verified: true,
    note: '推算值：质量表 1.134 + 2.189（×10⁶ kg）',
  },
  spsTransmitterSubarrayMass: {
    value: 7.178e6, unit: 'kg', label: 'SPS 参考系统：发射子阵质量（速调管、波导，不含余量）', asOf: '1978-10', source: SPS_REF_1978, verified: true,
    note: '1 km 口径相控阵，7,220 个约 10 m × 10 m 的子阵，速调管功放、开槽波导',
  },
  spsMassContingency: {
    value: 0.25, unit: 'ratio', label: 'SPS 参考系统：质量余量', asOf: '1978-10', source: SPS_REF_1978, verified: true,
    note: '原文“including a 25% contingency factor”；质量表 10.197 / 40.787 = 0.25',
  },
  spsFrequency: {
    value: 2.45e9, unit: 'Hz', label: 'SPS 微波频率', asOf: '1978-10', source: SPS_REF_1978, verified: true,
    note: '原文“Systems operating frequency is 2.45 GHz”',
  },
  spsTransmitAntennaDiameter: {
    value: 1000, unit: 'm', label: 'SPS 发射天线口径', asOf: '1978-10', source: SPS_REF_1978, verified: true,
    note: '1 km 口径相控阵（子阵见 spsTransmitterSubarrayMass）',
  },
  spsRectennaAreaPerSatellite: {
    value: 78.54e6, unit: 'm2', label: 'SPS 整流天线面积（赤道，对应单星 5 GW）', asOf: '1978-10', source: SPS_REF_1978, verified: true,
    note: '整流天线 10 km × 13 km，基本面积 78.54 km²（约 15.7 km²/GW）；纬度高时地面面积最多再加约 35 km²（约 50%）',
  },
  spsBeamCenterPowerDensity: {
    value: 230, unit: 'W/m2', label: 'SPS 波束中心功率密度上限', asOf: '1978-10', source: SPS_REF_1978, verified: true,
    real: '23 mW/cm²（报告假定的电离层上限）', note: '整流天线边缘 1 mW/cm²；第一旁瓣约 0.08 mW/cm²（距中心约 9 km）',
  },
  spsDesignLife: {
    value: 30, unit: 'yr', label: 'SPS 参考系统设计寿命', asOf: '1978-10', source: SPS_REF_1978, verified: true,
    note: '原文“System life is 30 years with no salvage value or disposition costs”',
  },
  // ---- M5：阶段四至六的现实锚点（M5 设计第 21 节 R-1…R-8、R-11；R-9、R-10 在 physics.ts）----
  // 地基 F5 先放占位，R5 查过出处后填（2026-12-07）：查不到现成数的是设定值，verified: false，区间和查到的数写在 note。
  // 键名与单位不动（读点按键名接线）。设计稿把它们写成 START.space.* / START.compute.*，这里统一放 engineering 组（物理与工程常数）。
  filmArealDensity: {
    value: 1, unit: 'kg/m2', label: '戴森群采集面的面密度（膜、结构、控制合计）', asOf: '2026-12',
    source: 'https://arxiv.org/abs/2206.08373; https://chic.caltech.edu/publication/ultralight-energy-converter-tile-for-the-space-solar-power-initiative/; https://research.jku.at/en/publications/resilient-ultrathin-and-high-specific-power-flexible-quasi-2d-per/',
    real: '裸薄膜电池约 0.005；整星设计 0.16；已做出的功率瓦片 4.5 kg/m²', range: [0.16, 4.5], verified: false,
    note: 'M5 R5。设定值，待核：整套采集面没有现成数，取 1 kg/m²，区间从整星设计值到已做出的瓦片。查到的：裸薄膜钙钛矿电池约 0.005 kg/m²（JKU 2024-09，44 W/g、20.1%，自行换算）；'
      + 'Caltech 空间太阳能整星设计 0.16 kg/m²（arXiv 2206.08373，2022-06，设计值）；已做出的功率瓦片 4.5 kg/m²（Caltech 2018-06；另一个库写 1.5，未判明）。'
      + 'Armstrong & Sandberg 2013 的反射膜 3.92 kg/m² 只见二手转述。设计 6.4、7.2 用它把质量换成面积',
  },
  filmEfficiency: {
    value: 0.25, unit: 'ratio', label: '采集面的光电效率', asOf: '2024-09',
    source: 'https://research.jku.at/en/publications/resilient-ultrathin-and-high-specific-power-flexible-quasi-2d-per/; https://www.ise.fraunhofer.de/en/press-media/press-releases/2022/fraunhofer-ise-develops-the-worlds-most-efficient-solar-cell-with-47-comma-6-percent-efficiency.html',
    range: [0.2, 0.476], verified: false,
    note: 'M5 R5。设定值，待核。查到的（都打开过原文）：薄膜钙钛矿冠军 20.1%（JKU 2024-09，地面光强）；四结聚光电池 47.6%（Fraunhofer ISE 2022-05，665 倍聚光）；'
      + '激光下 GaAs 薄膜 68.9%（Fraunhofer ISE 2021-06，单色光，不适用于太阳光）。太空光强（AM0）下的薄膜记录没查到。节点 collectionFilm 的 filmWPerKg 乘在它算出的 W/kg 上',
  },
  chipMaxTempK: {
    value: 398, unit: 'K', label: '计算芯片的最高工作温度（商用硅）', asOf: '2024-04', source: 'https://arxiv.org/abs/2404.03510',
    real: '商用硅约 125 °C（398 K）以上可靠性明显变差', range: [398, 773], verified: true,
    note: 'M5 R5，打开过原文。节点 hotChips 的 chipTempGainK（+100 K）加在它上面，到 498 K，与 Honeywell 硅 SOI 连续 225 °C（498 K，厂商产品页，自称）一致。'
      + '区间上沿 773 K：NASA Glenn 的 SiC JFET 集成电路在 500 °C 空气中连续工作一年（2016–2019，只有约 200 个晶体管），不进初值。金刚石场效应管 285–500 °C（1994）。阶段六终局要求第 1 层 ≤ 它',
  },
  landauerEfficiency: {
    value: 6.4e-8, unit: 'ratio', label: '今天的芯片离兰道尔极限的倍数（每 FLOP 的兰道尔能量 ÷ 实际能耗）', asOf: '2026-12',
    source: '自行计算：H100 级约 1.4e12 FLOP/J × 300 K 兰道尔能量 2.87e-21 J/bit × 每 FLOP 擦除 16 比特; https://spectrum.ieee.org/reversible-computing; https://arxiv.org/abs/2312.08595',
    range: [4e-9, 1.3e-7], verified: false,
    note: 'M5 R5。推算值，待核：每 FLOP 擦除的比特数 N 没有公认值，比值 = N × 4.0e-9，N 取 1–32 时为 4e-9–1.3e-7，取 N = 16。'
      + '逻辑门层面离下限“一千倍以上”（IEEE Spectrum 2025-01，打开过，没标出处）；CMOS 物理上限约为现有能效的 200 倍（arXiv 2312.08595，打开过）。只进文明报告的比特率，不进门槛',
  },
  powerBeamEfficiencyAu: {
    value: 0.3, unit: 'ratio', label: 'AU 尺度激光送电的端到端效率', asOf: '2025-05',
    source: 'https://ntrs.nasa.gov/citations/19760009531; https://www.darpa.mil/news/2025/darpa-program-distance-record-power-beaming; https://arxiv.org/abs/2206.08373',
    range: [0.07, 0.54], verified: false,
    note: 'M5 R5。设定值，待核；没有 AU 尺度的实验。查到的：微波直流到直流 54%（JPL 1975，NASA NTRS 摘要）；激光到电 20% 以上（DARPA 2025-05，短距离）；'
      + 'Caltech 空间太阳能整星设计端到端 7–14%（arXiv 2206.08373）。衍射估计（自行计算）：1.06 µm 激光跨 2.5e11 m，发射与接收口径各约 0.7 km；5.8 GHz 微波各约 157 km，所以按激光。设计 6.3 的 BEAM_EFF_2P7AU',
  },
  replicationVitaminShare: {
    value: 0.05, unit: 'ratio', label: '自复制工厂要从外面进口的“配套”占新工厂质量的比例（起步时）', asOf: '2026-12',
    source: 'https://www.molecularassembler.com/KSRM/3.13.2.2.htm; https://en.wikisource.org/wiki/Advanced_Automation_for_Space_Missions/Chapter_5',
    real: '进口 4–10%（材料闭合度 90–96%）', range: [0.04, 0.1], verified: true,
    note: 'M5 R5，打开过原文：Freitas & Merkle（Kinematic Self-Replicating Machines 3.13.2.2）转述 NASA 1980 之前的引导研究，材料闭合度最多 90–96%，即进口 4–10%；'
      + 'NASA 1980 月面工厂（Advanced Automation for Space Missions 第 5 章）的设计目标是完全闭合，100 吨种子里造芯片的设施约 7 吨。value 取 0.05 作起步值。'
      + '成熟后的闭合度靠科技推进（设计稿的 1e-3 是科技目标，不是现实数）；芯片厂（微型 Terafab）建成后为 0。设计 6.1 的 BELT_VITAMIN_KG_PER_KG',
  },
  replicationSeedVitaminShare: {
    value: 0.05, unit: 'ratio', label: '种子套件里地球配套的比例', asOf: '2026-12', source: 'https://www.molecularassembler.com/KSRM/3.13.2.2.htm',
    range: [0.04, 0.1], verified: false,
    note: 'M5 R5。设定值，待核：种子从月面产线来，地球只配月面和小行星带都造不了的高技术件，比例按工厂起步时的进口占比取（4–10%，见 replicationVitaminShare）。'
      + 'NASA 1980 种子里造芯片的设施约占 7%（第 5 章）。设计 6.1 的 BELT_SEED_VITAMIN_KG_PER_KG（占位原为 1e-2）',
  },
  replicationEnergyPerKg: {
    value: 0.5e9, unit: 'J/kg', label: '自复制每 kg 的能耗：采矿、精炼、制造', asOf: '2026-12', source: 'https://en.wikipedia.org/wiki/Embodied_energy',
    range: [0.05e9, 1.6e9], verified: false,
    note: 'M5 R5。设定值，待核。常见材料的隐含能：钢 20.1、铝 155、玻璃 15、铜 42 MJ/kg（维基百科转述 Hammond & Jones ICE 2006，原件没打开）；含芯片与机器人的整机没查到，'
      + '取 0.5 GJ/kg（比常见金属高约一个量级，给芯片与加工留余量）。一轮 0.5 年时持续用电约 32 W/kg，一年一轮约 16 W/kg（设计稿原来的 100 W/kg 对应 1.6 GJ/kg、一轮 0.5 年）。'
      + '舰队用电不随 T 变（否则功率读数泄露 T）',
  },
  mercuryMinableShare: {
    value: 0.8, unit: 'ratio', label: '水星可采质量份额', asOf: '2018', source: 'https://arxiv.org/abs/1806.02024',
    range: [0.26, 1], verified: false,
    note: 'M5 R5。设定值，待核，口径由阶段五的实现定（拆整颗水星，还是只采幔与壳）。Margot 等 2018（打开过）：铁核约占质量 0.74（mercuryCoreMassShare），幔加壳约 0.26；'
      + '0.8 意味着要采一部分铁核。设计 8.3 的 MERCURY_MINABLE_SHARE；不变量 I-12 的上限 = 水星质量 × 它',
  },
  mercuryCoreMassShare: {
    value: 0.74, unit: 'ratio', label: '水星铁核占质量的份额', asOf: '2018', source: 'https://arxiv.org/abs/1806.02024', range: [0.69, 0.81], verified: true,
    note: 'M5 R5。推算值：用 Margot 等 2018 的核半径（2002 km，占行星半径 0.8209）、核密度约 7245 kg/m³、幔加壳密度约 3182 kg/m³ 自行计算（打开过原文）。地壳 17–53 km',
  },
  flareDistanceExponent: {
    value: 2, unit: 'index', label: '太阳高能粒子事件总通量随日心距衰减的指数', asOf: '2024',
    source: 'https://www.cosmos.esa.int/web/solar-orbiter/-/science-nugget-radial-dependence-of-solar-energetic-particle-peak-fluxes-and-fluences; https://arxiv.org/abs/1706.05443',
    real: '总通量 R^−α，α 约 1.4–2.7；峰值通量 α 约 2–3.7', range: [1.4, 2.7], verified: true,
    note: 'M5 R5，打开过原文（ESA Solar Orbiter 科学小品，Parker Solar Probe 0.05–0.78 AU 与 Solar Orbiter 0.29–1.01 AU 的统计）；He 等 2017 给下限 R^−1.7（摘要）。'
      + '0.1 AU 以内与 CME 本身的衰减没查到。value 取 2，区间是总通量的。设计 7.5：事件频率 ∝ (1 AU / r)^它，0.387 AU 时约 6.7 倍',
  },
  computeLayerArealDensity: {
    value: 2, unit: 'kg/m2', label: '计算层的面密度：散热 + 芯片', asOf: '1987', source: 'https://ntrs.nasa.gov/citations/19870010920',
    range: [1.45, 3], verified: false,
    note: 'M5 R5。设定值，待核：沿用散热板潜力值 2 kg/m²（NASA 1987，本文件 radiatorArealDensityPotential）；碳-碳推算 1.45 kg/m²；芯片层的面密度没查到，上沿 3 给芯片留余量。'
      + '设计 8.1 的 BRAIN_LAYER_KG_PER_M2',
  },
} satisfies Group;

export const START = { tesla, spacex, neuralink, boring, world, engineering } as const;

/**
 * Tesla 2025 年 CEO 薪酬方案的 12 档。每解锁一档要同时满足一个市值门槛和一个还没用过的经营目标
 * （经营目标共 12 个，是一个池子：4 个产品目标加 8 个调整后 EBITDA 门槛，不和市值门槛一一对应）。
 * 第 11、12 档另外要求先满足 CEO 继任安排。每档 35,311,992 股。
 */
export const TESLA_COMP_PLAN = {
  asOf: '2025',
  source: 'https://www.sec.gov/Archives/edgar/data/1318605/000110465925087598/tm252289-4_pre14a.htm',
  /** 12 个市值门槛，美元。 */
  marketCapMilestonesUsd: [2.0e12, 2.5e12, 3.0e12, 3.5e12, 4.0e12, 4.5e12, 5.0e12, 5.5e12, 6.0e12, 6.5e12, 7.5e12, 8.5e12],
  /** 8 个调整后 EBITDA 门槛，美元/年（4,000 亿出现三次，照委托书原样）。 */
  adjustedEbitdaMilestonesUsd: [50e9, 80e9, 130e9, 210e9, 300e9, 400e9, 400e9, 400e9],
  /** 4 个产品目标。 */
  productGoals: { vehiclesDelivered: 20e6, fsdSubscriptions: 10e6, botsDelivered: 1e6, robotaxisOperating: 1e6 },
  sharesPerTranche: 35_311_992,
} as const;
