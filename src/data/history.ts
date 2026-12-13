/**
 * 2019 → 2026 历史时间序列，用于世界模型回测：把正常从 2027 年起跑的模型改到
 * 2019 年起跑，比较它的 80% 区间和这段时间的实际历史。
 *
 * 这个文件只放数据，不放逻辑。每个数值都来自本次收集时打开过的网页，URL 写在 source 里；
 * 数值只在来源变化时才改。collection date（本次收集日期）：2026-12-05。
 *
 * 约定同 start2027.ts：基本单位（W、kg、USD、USD/yr、FLOP、FLOP/s、hours、count、
 * count/yr、USD/kg），t 用小数年（2027.0 = 2027-01-01），一年的流量记在年中（+0.5），
 * 年末的存量记在下一年初（+1.0）。quality: primary = 测量机构或 filing 本身；
 * secondary = 媒体/聚合器转述；estimate = 分析师或第三方估计。
 *
 * 已知口径不一致，留痕以供回测时注意：
 * - frontierTrainingCompute 的数值全部来自 Epoch AI 自己的估计方法（硬件推算/规模法则），
 *   不是论文直接报告的数字（GPT-3、GPT-4 等本身未公布训练 FLOP）；Epoch 给每条估计标了
 *   Speculative/Likely/Confident/Low-precision 等置信度，写在各点的 note 里。
 * - timeHorizon 的早期点（GPT-2、GPT-4 各版本）来自 METR 论文/博客的二手转述
 *   （AlignmentForum 对 METR 图表的总结），不是直接读到 METR 原始数据表；METR 的
 *   TH1.1 修订把 GPT-4 的数值下调了 35%–57%，两版都保留在 note 里。
 * - aiCapex 的四大云厂商合计数来自第三方按季度 10-Q/10-K 数字汇总的追踪表
 *   （davemanuel.com），不是直接读各公司财报逐项加总，2026 年只有前三季度。
 * - starlinkSubscribers 的早期点（2021 年 6 万)来自媒体转述 Quilty Space 的说法，
 *   没找到 SpaceX 官方公告页。
 */

export interface HistoryPoint {
  t: number;
  value: number;
  asOf: string;
  source: string;
  label?: string;
  quality: 'primary' | 'secondary' | 'estimate';
  note?: string;
  /** 是否打开过原文（M2 第二轮起新加的点标这个；老的点没有标）。 */
  opened?: boolean;
}

/** Starlink 订户 22 点表的一个点：月份数据记在月中 t = 年 + (月 − 0.5)/12。 */
function starlinkTablePoint(y: number, m: number, value: number, note?: string): HistoryPoint {
  return {
    t: y + (m - 0.5) / 12, value, asOf: `${y}-${String(m).padStart(2, '0')}`, source: 'https://en.wikipedia.org/wiki/Starlink',
    quality: 'secondary', opened: true, ...(note ? { note } : {}),
  };
}

export interface HistorySeries {
  key: string;
  label: string;
  unit: string;
  definition: string;
  points: HistoryPoint[];
  trend?: { perYear?: number; doublingDays?: number; span: string; source: string; note?: string }[];
}

export const HISTORY = {
  timeHorizon: {
    key: 'timeHorizon',
    label: 'METR 时间跨度',
    unit: 'h',
    definition:
      'METR 测得的前沿模型在其任务集上 50% 成功率对应的人类完成时长（小时）。2026 年的方法版本是 ' +
      'TH1.1 + TH2 池化；更早的点来自初版论文（2025-03）用的旧方法，口径不完全一致，详见各点 note。',
    points: [
      {
        t: 2019.12,
        value: 2 / 3600,
        asOf: '2019-02',
        source: 'https://www.lesswrong.com/posts/qHztdHtoXixCWAr7z/a-nother-look-at-metr-s-time-horizon-tasks-of-the-same',
        label: 'GPT-2',
        quality: 'secondary',
        note: '二手转述 METR 原论文图表：GPT-2 的 50% 时间跨度约 2 秒。原始 METR 页面未在本次检索中确认到该值。',
      },
      {
        t: 2023.2,
        value: 3.5 / 60,
        asOf: '2023-03-14',
        source: 'https://metr.org/blog/2026-1-29-time-horizon-1-1',
        label: 'GPT-4 (0314)',
        quality: 'primary',
        note: 'METR TH1.1 修订值 3.5 分钟；初版论文（2025-03）给出的是 5.4 分钟，下调 35%。',
      },
      {
        t: 2023.85,
        value: 3.6 / 60,
        asOf: '2023-11-06',
        source: 'https://metr.org/blog/2026-1-29-time-horizon-1-1',
        label: 'GPT-4 Turbo (1106)',
        quality: 'primary',
        note: 'METR TH1.1 修订值 3.6 分钟；初版论文给出的是 8.5 分钟，下调 57%。',
      },
      {
        t: 2025.15,
        value: 50 / 60,
        asOf: '2025-02-24',
        source: 'https://arxiv.org/html/2503.14499v1',
        label: 'Claude 3.7 Sonnet',
        quality: 'primary',
        note: 'METR 原论文（v1，2025-03）的头条例子，约 50 分钟；另一处总结写作「约 1 小时」。',
      },
      {
        t: 2025.29,
        value: 110 / 60,
        asOf: '2025-04-16',
        source: 'https://arxiv.org/html/2503.14499v3',
        label: 'o3',
        quality: 'primary',
        note: 'METR 论文 v3（改名 Long Software Tasks）给出的当前前沿模型时间跨度，约 110 分钟。',
      },
      {
        t: 2025.6,
        value: 2 + 17 / 60,
        asOf: '2025-08-07',
        source: 'https://metr.org/time-horizons/',
        label: 'GPT-5',
        quality: 'primary',
        note: 'METR 时间跨度页面给出的唯一文字直述数值：约 2 小时 17 分。',
      },
      {
        t: 2026.88,
        value: 39,
        asOf: '2026-11-20',
        source: 'https://metr.org/blog/2026-11-20-q4-2026-capability-update/',
        label: 'Opus 5.5',
        quality: 'primary',
        note: 'TH1.1+TH2 池化估计，95% 置信区间 12–1253 小时；发布日期未在本次检索中确认，用更新发布日近似。',
      },
      {
        t: 2026.88,
        value: 40,
        asOf: '2026-11-20',
        source: 'https://metr.org/blog/2026-11-20-q4-2026-capability-update/',
        label: 'GPT-6 Astra',
        quality: 'primary',
        note: '95% 置信区间 13–2645 小时，与 START_2027.md 引用的锚点一致（40 小时，最近翻倍时间 110 天）。发布日期未确认，用更新发布日近似。',
      },
    ],
    trend: [
      {
        doublingDays: 110,
        span: 'TH1.1+TH2 合并任务集的拟合趋势（页面没有给拟合的起止年份）',
        source: 'https://metr.org/blog/2026-11-20-q4-2026-capability-update/',
        note: '3.61 个月，95% CI 2.08–4.94 个月（63–150 天）；页面说它和此前 TH1.1 的 105 天相近。页面没有用“长期”或“近期”来称呼它。',
      },
      {
        doublingDays: 50,
        span: 'TH2 可验证子集（页面没有给拟合的起止年份）',
        source: 'https://metr.org/blog/2026-11-20-q4-2026-capability-update/',
        note: '1.65 个月，95% CI 0.79–3.99 个月（24–121 天），比合并任务集的趋势快。METR 说这可能与近期加速一致，也可能有别的解释；页面同时说综合指标上没有看到明显的加速或减速。',
      },
      {
        doublingDays: 213,
        span: '初版论文趋势（2019–2025）',
        source: 'https://arxiv.org/html/2503.14499v1',
        note: '约 7 个月的翻倍时间。',
      },
    ],
  },

  frontierTrainingCompute: {
    key: 'frontierTrainingCompute',
    label: '前沿训练算力',
    unit: 'FLOP',
    definition:
      'Epoch AI 对代表性/前沿大模型训练算力的估计（多数为硬件推算或规模法则推算，非论文直接报告）。' +
      '每点的置信度标在 note 里。',
    points: [
      {
        t: 2020.41,
        value: 3.1e23,
        asOf: '2020-05-28',
        source: 'https://epoch.ai/data-insights/longest-training-run',
        label: 'GPT-3 175B (davinci)',
        quality: 'estimate',
      },
      {
        t: 2021.93,
        value: 6.3e23,
        asOf: '2021-12-08',
        source: 'https://epoch.ai/data-insights/longest-training-run',
        label: 'Gopher (280B)',
        quality: 'estimate',
      },
      {
        t: 2022.24,
        value: 5.8e23,
        asOf: '2022-03-29',
        source: 'https://epoch.ai/data-insights/longest-training-run',
        label: 'Chinchilla',
        quality: 'estimate',
      },
      {
        t: 2022.25,
        value: 2.5e24,
        asOf: '2022-04-04',
        source: 'https://epoch.ai/data-insights/longest-training-run',
        label: 'PaLM (540B)',
        quality: 'estimate',
      },
      {
        t: 2023.2,
        value: 2.1e25,
        asOf: '2023-03-15',
        source: 'https://epoch.ai/data-insights/models-over-1e25-flop',
        label: 'GPT-4',
        quality: 'estimate',
        note: 'Epoch 置信度：Speculative。',
      },
      {
        t: 2023.93,
        value: 5.0e25,
        asOf: '2023-12-06',
        source: 'https://epoch.ai/data-insights/models-over-1e25-flop',
        label: 'Gemini 1.0 Ultra',
        quality: 'estimate',
        note: 'Epoch 置信度：Speculative。',
      },
      {
        t: 2024.56,
        value: 3.8e25,
        asOf: '2024-07-23',
        source: 'https://epoch.ai/data-insights/models-over-1e25-flop',
        label: 'Llama 3.1-405B',
        quality: 'estimate',
        note: 'Epoch 置信度：Confident（四条里置信度最高的一条）。',
      },
      {
        t: 2024.62,
        value: 3.0e25,
        asOf: '2024-08-13',
        source: 'https://epoch.ai/data-insights/models-over-1e25-flop',
        label: 'Grok-2',
        quality: 'estimate',
        note: 'Epoch 置信度：Confident。',
      },
      {
        t: 2025.13,
        value: 4.6e26,
        asOf: '2025-02-17',
        source: 'https://epoch.ai/data-insights/models-over-1e25-flop',
        label: 'Grok-3',
        quality: 'estimate',
        note: 'Epoch 置信度：Confident；Epoch 称其为该数据集中第一个超过 1e26 FLOP 的模型。',
      },
      {
        t: 2025.16,
        value: 2.1e26,
        asOf: '2025-02-27',
        source: 'https://epoch.ai/data-insights/models-over-1e25-flop',
        label: 'GPT-4.5',
        quality: 'estimate',
        note: 'Epoch 置信度：Speculative。',
      },
      {
        t: 2025.26,
        value: 5.2e25,
        asOf: '2025-04-05',
        source: 'https://epoch.ai/data-insights/models-over-1e25-flop',
        label: 'Llama 4 Behemoth (preview)',
        quality: 'estimate',
        note: 'Epoch 置信度：Likely。',
      },
      {
        t: 2025.54,
        value: 5e26,
        asOf: '2025-07',
        source: 'https://epoch.ai/data-insights/models-over-1e25-flop',
        label: 'Grok 4',
        quality: 'estimate',
        note: 'Epoch 称这是目前已知最大的训练算力，约 5×10^26 FLOP；确切发布月份未在本次检索中核实。',
      },
    ],
    trend: [
      {
        perYear: 4.5,
        span: '前沿语言模型训练算力，2020 年至今',
        source: 'https://epoch.ai/blog/training-compute-of-frontier-ai-models-grows-by-4-5x-per-year',
        note: 'Epoch 的区间是 4–6x/年，折合约每 5.2 个月翻倍；Epoch 另一页给出 2010–2024 全部 notable 模型约 4.1–4.4x/年。',
      },
    ],
  },

  falconPricePerKg: {
    key: 'falconPricePerKg',
    label: 'Falcon 9 挂牌单价',
    unit: 'USD/kg',
    definition:
      'Falcon 9 对外挂牌发射报价 ÷ 官方宣传的 LEO 可复用运力（17,400 kg），按价格调整年份取点。' +
      '这是挂牌价，不是 SpaceX 内部成本，也不按具体任务的实际载荷折算。',
    points: [
      {
        t: 2016.5,
        value: 62e6 / 17400,
        asOf: '2016',
        source: 'https://www.fool.com/investing/2016/05/28/spacex-raises-launch-prices.aspx',
        label: 'Falcon 9 报价 6200 万美元（2019–2021 维持不变）',
        quality: 'secondary',
        note: '2016 年提价到 6200 万美元后，直到 2022 年 3 月之前报价未再变动，故 2019–2021 取同一单价。',
      },
      {
        t: 2022.2,
        value: 67e6 / 17400,
        asOf: '2022-03',
        source: 'https://www.space.com/spacex-raises-prices-launch-starlink-inflation',
        label: 'Falcon 9 报价 6700 万美元',
        quality: 'secondary',
      },
      {
        t: 2024.42,
        value: 69.75e6 / 17400,
        asOf: '2024-06',
        source: 'https://wccftech.com/inflation-bites-as-spacex-forced-to-hike-rocket-launch-prices-by-20/',
        label: 'Falcon 9 报价 6975 万美元',
        quality: 'secondary',
      },
      {
        t: 2026.0,
        value: 74e6 / 17400,
        asOf: '2026',
        source: 'https://en.wikipedia.org/wiki/Falcon_9',
        label: 'Falcon 9 报价 7400 万美元',
        quality: 'secondary',
        note: '与 START_2027.md 引用的 2026 年报价一致（约 7,400 万美元）。',
      },
    ],
  },

  spacexInternalCostPerKg: {
    key: 'spacexInternalCostPerKg',
    label: 'SpaceX 内部/边际成本',
    unit: 'USD/kg',
    definition: '第三方对 SpaceX 自身发射成本（而非对外报价）的估计，按 LEO 运力折算，Falcon 9 和 Starship 分列。',
    points: [
      {
        t: 2026.1,
        value: 629,
        asOf: '2026',
        source: 'https://www.nextbigfuture.com/2026/02/spacex-falcon-9-true-cost-to-launch-is-about-300-per-pound-which-is-25-of-selling-price-to-customers.html',
        label: 'Falcon 9 内部成本估计（约每磅 300 美元≈629 美元/kg）',
        quality: 'estimate',
        note: '文章称该成本约为对外报价的 25%。',
      },
      {
        t: 2026.1,
        value: 1000,
        asOf: '2026',
        source: 'https://keeptrack.space/deep-dive/how-much-does-a-falcon-9-launch-cost',
        label: 'Starship 当前成本估计（约 1,000 美元/kg）',
        quality: 'estimate',
        note: '与 START_2027.md 引用的 Starship 入轨成本地板一致（约 1,000 美元/kg，复用 10 次约 60 美元/kg）。',
      },
    ],
  },

  falconLaunchesPerYear: {
    key: 'falconLaunchesPerYear',
    label: 'Falcon 年发射次数',
    unit: 'count/yr',
    definition: 'Falcon 9（含部分年份的 Falcon Heavy）每年发射次数，用于学习曲线的累计产量驱动。',
    points: [
      { t: 2019.5, value: 13, asOf: '2019', source: 'https://stemgeeks.net/@bluerobo/2025-rocket-launches-in-review', quality: 'secondary' },
      { t: 2020.5, value: 25, asOf: '2020', source: 'https://stemgeeks.net/@bluerobo/2025-rocket-launches-in-review', quality: 'secondary' },
      { t: 2021.5, value: 31, asOf: '2021', source: 'https://stemgeeks.net/@bluerobo/2025-rocket-launches-in-review', quality: 'secondary' },
      { t: 2022.5, value: 61, asOf: '2022', source: 'https://stemgeeks.net/@bluerobo/2025-rocket-launches-in-review', quality: 'secondary' },
      { t: 2023.5, value: 95, asOf: '2023', source: 'https://stemgeeks.net/@bluerobo/2025-rocket-launches-in-review', quality: 'secondary' },
      { t: 2024.5, value: 133, asOf: '2024', source: 'https://stemgeeks.net/@bluerobo/2025-rocket-launches-in-review', quality: 'secondary' },
      {
        t: 2025.5,
        value: 165,
        asOf: '2025',
        source: 'https://www.space.com/space-exploration/private-spaceflight/spacex-shatters-its-rocket-launch-record-yet-again-167-orbital-flights-in-2025',
        quality: 'secondary',
        note: '与 START_2027.md 一致（2025 年发射 165 次）。',
      },
      {
        t: 2026.92,
        value: 129,
        asOf: '2026-12-04',
        source: 'https://en.wikipedia.org/wiki/Falcon_9',
        quality: 'secondary',
        note: '2026 年到 12 月 4 日的累计次数（未满全年），与 START_2027.md 一致。',
      },
    ],
  },

  starlinkSubscribers: {
    key: 'starlinkSubscribers',
    label: 'Starlink 订户数',
    unit: 'count',
    definition: 'Starlink 活跃订户（消费者+企业，按公开里程碑公告或财报口径）累计数。',
    points: [
      {
        t: 2021.0,
        value: 6e4,
        asOf: '2021',
        source: 'https://www.yahoo.com/news/starlink-doubled-subscribers-2024-making-165600649.html',
        quality: 'secondary',
        note: '二手转述 Quilty Space 的说法（2021 年「首发公告」6 万订户），未找到 SpaceX 官方公告页。',
      },
      {
        t: 2023.0,
        value: 1e6,
        asOf: '2022-12-19',
        source: 'https://www.satellitetoday.com/connectivity/2022/12/19/spacex-starlink-internet-service-surpasses-1m-subscribers/',
        quality: 'secondary',
        note: 'SpaceX 在 X 上宣布突破 100 万活跃订户。',
      },
      {
        t: 2023.73,
        value: 2e6,
        asOf: '2023-09-23',
        source: 'https://www.satellitetoday.com/broadband/2023/09/25/starlink-surpasses-2-million-subscribers/',
        quality: 'secondary',
      },
      {
        t: 2025.0,
        value: 4.6e6,
        asOf: '2024-12',
        source: 'https://techblog.comsoc.org/2025/12/30/starlink-doubles-subscriber-base-expands-to-to-42-new-countries-territories-other-markets/',
        quality: 'secondary',
        note: '2024 年末进展报告，约 460 万订户。',
      },
      {
        t: 2026.0,
        value: 9e6,
        asOf: '2025-12',
        source: 'https://techblog.comsoc.org/2025/12/30/starlink-doubles-subscriber-base-expands-to-to-42-new-countries-territories-other-markets/',
        quality: 'secondary',
        note: '2025 年末超过 900 万活跃用户，覆盖 155 个国家/地区；该文称订户数在 2025 年内几乎翻倍。',
      },
      {
        t: 2026.75,
        value: 13.6e6,
        asOf: '2026-09-30',
        source: 'https://broadbandbreakfast.com/starlink-reaches-13-6-million-subscribers-globally-as-spacex-revenue-jumps-161/',
        quality: 'primary',
        note: '对应 SpaceX 2026 年 Q3 财报，与 START_2027.md 的 2027 起点锚点完全一致（1,360 万）。',
      },
    ],
  },

  starlinkSubscribersTable: {
    key: 'starlinkSubscribersTable',
    label: 'Starlink 订户（22 点表）',
    unit: 'count',
    definition:
      'Wikipedia「Starlink」条目的订户表（订户 = 一条在用的服务线路），2021-02 到 2026-09 共 22 点（M2 第二轮加，打开过原文；表的脚注没有逐条核对）。'
      + '多数点是“突破 X 万”式的取整公告。游戏按容量拟合 (r, k)（companies.ts starlinkGrowthParams）和回测（backtest2019.ts）都用它；'
      + '上面 starlinkSubscribers 的 6 个点不动（ARPU 弹性仍用它）。',
    points: [
      starlinkTablePoint(2021, 2, 10e3, '公测阶段（FCC 文件经媒体转述的约 1 万户）。'),
      starlinkTablePoint(2021, 6, 100e3),
      starlinkTablePoint(2021, 11, 140e3),
      starlinkTablePoint(2022, 2, 250e3),
      starlinkTablePoint(2022, 6, 500e3),
      starlinkTablePoint(2022, 9, 700e3),
      starlinkTablePoint(2022, 12, 1.0e6, 'SpaceX 2022-12-19 宣布突破 100 万。'),
      starlinkTablePoint(2023, 5, 1.5e6),
      starlinkTablePoint(2023, 9, 2.0e6),
      starlinkTablePoint(2023, 12, 2.3e6),
      starlinkTablePoint(2024, 3, 2.6e6),
      starlinkTablePoint(2024, 5, 3.0e6),
      starlinkTablePoint(2024, 9, 4.0e6),
      starlinkTablePoint(2024, 12, 4.4e6),
      starlinkTablePoint(2025, 3, 5.0e6),
      starlinkTablePoint(2025, 6, 6.0e6),
      starlinkTablePoint(2025, 8, 7.0e6),
      starlinkTablePoint(2025, 11, 8.0e6),
      starlinkTablePoint(2025, 12, 8.9e6),
      starlinkTablePoint(2026, 3, 10.3e6),
      starlinkTablePoint(2026, 6, 12.0e6),
      {
        t: 2026.75, value: 13.6e6, asOf: '2026-09-30', source: 'https://en.wikipedia.org/wiki/Starlink', quality: 'secondary', opened: true,
        note: '首段原话 13.6 million consumer subscribers as of September 30, 2026；与 starlinkSubscribers 的末点相同。',
      },
    ],
  },

  starlinkCapacity: {
    key: 'starlinkCapacity',
    label: 'Starlink 全网容量（SpaceX 口径）',
    unit: 'bit/s',
    definition:
      'SpaceX 公布的 Starlink 全网（累计）下行容量，bit/s（数字按 Tbps 公布，×1e12；M2 第二轮加；调研文件 starlink_capacity.json 类别 B）。2024 年底以前没有找到 SpaceX 口径的数。'
      + '一篇博客（potsandpansbyccg.com 2026-01-14）给过 2022 年底约 40、2025 年底约 445（单位写作 TB），与 SpaceX 年报的 600 以上冲突，质量低，不收。',
    points: [
      {
        t: 2025.0, value: 350e12, asOf: '2024-12',
        source: 'https://www.ispreview.co.uk/index.php/2025/01/starlink-2024-report-details-1tbps-speed-leo-v3-broadband-satellites.html',
        quality: 'secondary', opened: false,
        note: 'SpaceX 2024 年度进展报告经 ISPreview 转述（“接近 350 Tbps”）；ISPreview 对抓取返回 403，只读到搜索摘要。',
      },
      {
        t: 2025.537, value: 450e12, asOf: '2025-07-15', source: 'https://www.theregister.com/2025/07/16/starlink_network_update/',
        quality: 'secondary', opened: true, note: 'Starlink 2025-07-15 网络更新经 The Register 转述（“nearly 450 Tbps”），当时在轨 7,800 多颗，每周新增 5 Tbps 以上。',
      },
      {
        t: 2026.0, value: 600e12, asOf: '2025-12',
        source: 'https://driveteslacanada.ca/news/starlink-caps-off-breakout-2025-with-record-growth-faster-speeds-and-global-expansion/',
        quality: 'secondary', opened: true,
        note: 'SpaceX 2025 年度进展报告经媒体转述（“超过 600 Tbps”，取 600 为下限值）；报告 PDF 太大没打开。另有摘要说 2025 年新增约 270 Tbps，与 450→600 不一致。',
      },
      {
        t: 2026.5, value: 800e12, asOf: '2026-06-30',
        source: 'https://www.ispreview.co.uk/index.php/2026/08/spacex-updates-on-starlinks-v3-broadband-and-v2-mobile-satellite-plans.html',
        quality: 'secondary', opened: false, note: '9,600 颗宽带卫星合计下行约 800 Tbps，只读到搜索摘要（ISPreview 403）。',
      },
    ],
  },

  starlinkArpu: {
    key: 'starlinkArpu',
    label: 'Starlink 每户月均收入',
    unit: 'USD/month',
    definition: 'Starlink 消费者业务每条活跃线路的月均收入（公司口径 ARPU）。游戏用它和订户数拟合「规模越大、每户收入越低」的弹性。',
    points: [
      {
        t: 2024.0,
        value: 99,
        asOf: '2023-12',
        source: 'https://en.wikipedia.org/wiki/Starlink',
        quality: 'secondary',
        note: 'Wikipedia 订户表转引公司口径；同一行的订户数 230 万。',
      },
      {
        t: 2025.0,
        value: 91,
        asOf: '2024-12',
        source: 'https://en.wikipedia.org/wiki/Starlink',
        quality: 'secondary',
        note: 'Wikipedia 订户表转引公司口径；同一行的订户数 440 万。',
      },
      {
        t: 2025.25,
        value: 86,
        asOf: '2025-03',
        source: 'https://en.wikipedia.org/wiki/Starlink',
        quality: 'secondary',
        note: 'Wikipedia 订户表转引公司口径；同一行的订户数 500 万。',
      },
      {
        t: 2026.0,
        value: 81,
        asOf: '2025-12',
        source: 'https://en.wikipedia.org/wiki/Starlink',
        quality: 'secondary',
        note: 'Wikipedia 订户表转引公司口径；同一行的订户数 890 万。',
      },
      {
        t: 2026.25,
        value: 66,
        asOf: '2026-03',
        source: 'https://en.wikipedia.org/wiki/Starlink',
        quality: 'secondary',
        note: 'Wikipedia 订户表转引公司口径；同一行的订户数 1,030 万。',
      },
      {
        t: 2026.75,
        value: 69,
        asOf: '2026-09-30',
        source: 'https://s21.q4cdn.com/184289198/files/content_files/SpaceX-Third-Quarter-2026-Webcast-Transcript.pdf',
        quality: 'secondary',
        note: '与 START 的起点值一致（69 美元）；2026 年 5 月全线涨价 5–10 美元，所以比 3 月的 66 美元高。SEC 10-Q 里读到的章节没找到这个数。',
      },
    ],
  },

  aiCapex: {
    key: 'aiCapex',
    label: '全球 AI 资本开支',
    unit: 'USD/yr',
    definition:
      'Amazon + Microsoft + Alphabet + Meta 四家公司当年资本开支合计（第三方按季度 SEC 文件数字汇总，' +
      '口径是公司全部资本开支，不是专门拆分出的 AI 开支；2026 年只有前三季度，未年化）。',
    points: [
      { t: 2019.5, value: 69.1e9, asOf: '2019', source: 'https://www.davemanuel.com/big-tech-ai-spending-tracker.php', quality: 'secondary' },
      { t: 2020.5, value: 95.2e9, asOf: '2020', source: 'https://www.davemanuel.com/big-tech-ai-spending-tracker.php', quality: 'secondary' },
      { t: 2021.5, value: 127.6e9, asOf: '2021', source: 'https://www.davemanuel.com/big-tech-ai-spending-tracker.php', quality: 'secondary' },
      { t: 2022.5, value: 151.1e9, asOf: '2022', source: 'https://www.davemanuel.com/big-tech-ai-spending-tracker.php', quality: 'secondary' },
      { t: 2023.5, value: 147.3e9, asOf: '2023', source: 'https://www.davemanuel.com/big-tech-ai-spending-tracker.php', quality: 'secondary' },
      {
        t: 2024.5,
        value: 228.3e9,
        asOf: '2024',
        source: 'https://www.davemanuel.com/big-tech-ai-spending-tracker.php',
        quality: 'secondary',
        note: '另一来源（cfodive 引用）给出四家合计 246 亿美元，口径差异未核实。',
      },
      {
        t: 2025.5,
        value: 376.1e9,
        asOf: '2025',
        source: 'https://www.davemanuel.com/big-tech-ai-spending-tracker.php',
        quality: 'secondary',
      },
      {
        t: 2026.75,
        value: 496.7e9,
        asOf: '2026-09',
        source: 'https://www.davemanuel.com/big-tech-ai-spending-tracker.php',
        quality: 'secondary',
        note: '只是 2026 年前三季度（Q1–Q3）合计，不是全年值；全年预测约 7,200–7,400 亿美元见 START_2027.md（不同来源口径）。',
      },
    ],
  },

  aiChipStock: {
    key: 'aiChipStock',
    label: 'AI 芯片存量',
    unit: 'count',
    definition: '全球 AI 加速芯片累计存量，换算成 H100 当量（H100e）。',
    points: [
      {
        t: 2025.0,
        value: 15e6,
        asOf: '2025',
        source: 'https://epoch.ai/latest/introducing-the-ai-chip-sales-data-explorer',
        label: '超过 1,500 万 H100 当量（已售）',
        quality: 'estimate',
      },
      {
        t: 2026.5,
        value: 27.6e6,
        asOf: '2026-06',
        source: 'https://cryptobriefing.com/epoch-ai-chips-billion-ai-agents/',
        label: '约 2,760 万 H100 当量（已售）',
        quality: 'secondary',
        note: '二手转述 Epoch 数据；与 START_2027.md 引用的「2026 Q2 约 3,200 万」有差距，未找到 Epoch 一手页面核实具体数字。',
      },
    ],
    trend: [
      {
        perYear: 3.4,
        span: '自 2022 年起，每 7 个月翻倍',
        source: 'https://epoch.ai/trends-in-ai',
        note: 'Epoch 2026-02-05 更新的趋势面板给出的数字；与 START_2027.md 引用的「每年增长 2.6 倍」不完全一致，两者口径（售出量 vs 存量）可能不同。',
      },
    ],
  },

  nvidiaInstalledCompute: {
    key: 'nvidiaInstalledCompute',
    label: 'NVIDIA 数据中心芯片累计算力',
    unit: 'FLOP/s',
    definition:
      'Epoch AI 按 NVIDIA 财报和数据中心数据集估计的数据中心芯片累计（在用）算力，各代芯片相加。' +
      '只含 NVIDIA，不含 Google TPU 等；与 aiChipStock（全部厂商累计售出、H100 当量）口径不同。',
    points: [
      {
        t: 2019.0,
        value: 2.4e19 + 2.2e18,
        asOf: '2019-01-01',
        source: 'https://epoch.ai/data-insights/nvidia-chip-production',
        label: '2019Q1：Volta 2.4e19 + Pascal 2.2e18',
        quality: 'estimate',
        note: '页面数据表 2019Q1 行（与 2018Q4 行相同）各代相加；回测的 2019 起点算力。2026-12-05 收集。',
      },
      {
        t: 2019.75,
        value: 5.2e19 + 2.2e18 + 1.4e17,
        asOf: '2019-10-01',
        source: 'https://epoch.ai/data-insights/nvidia-chip-production',
        label: '2019Q4：Volta 5.2e19 + Pascal 2.2e18 + Quadro RTX 5000 1.4e17',
        quality: 'estimate',
        note: '与 2019Q1 相比，0.75 年里每年约 0.42 个量级（2.65 倍）。',
      },
      {
        t: 2024.75,
        value: 3.0e21 + 8.2e20 + 8.1e19 + 4.4e17 + 2.2e18 + 1.4e17,
        asOf: '2024-10-01',
        source: 'https://epoch.ai/data-insights/nvidia-chip-production',
        label: '2024Q4：Hopper 3.0e21 + Ampere 8.2e20 + Volta 8.1e19 + 其他',
        quality: 'estimate',
        note: '页面最后一个季度；正文写“约 400 万 H100 当量”（中位 3.9e21 FLOP/s，90% 区间 3.6e21–4.7e21），2019 年以来每年 2.3 倍（90% 区间 2.2–2.5），页面发布于 2025-02-13。',
      },
    ],
    trend: [
      {
        perYear: 2.3,
        span: '2019 年至 2025 年初，NVIDIA 数据中心芯片累计算力',
        source: 'https://epoch.ai/data-insights/nvidia-chip-production',
        note: '约每 10 个月翻倍，90% 区间 2.2–2.5 倍/年。',
      },
    ],
  },

  hardwareEfficiency: {
    key: 'hardwareEfficiency',
    label: 'ML 硬件能效',
    unit: 'FLOP/s/W',
    definition: '代表性机器学习加速器的峰值能效（spec sheet 峰值，不是实测），FP16/FP32 口径随来源不同。',
    points: [
      {
        t: 2026.0,
        value: 1.4e12,
        asOf: '2026',
        source: 'https://epoch.ai/data-insights/fp16-performance-trend',
        label: 'NVIDIA H100（峰值 tensor FP16）',
        quality: 'primary',
      },
      {
        t: 2026.0,
        value: 2.1e12,
        asOf: '2026',
        source: 'https://epoch.ai/data-insights/fp16-performance-trend',
        label: 'Meta MTIA（峰值 tensor FP16）',
        quality: 'primary',
      },
    ],
    trend: [
      {
        doublingDays: 1095,
        span: 'ML GPU 整体（FP32），Epoch 硬件趋势分析',
        source: 'https://epoch.ai/trends-in-machine-learning-hardware',
        note: '3.0 年翻倍（95% CI 2.7–3.3 年）；通用 GPU 更快，2.7 年翻倍。',
      },
      {
        doublingDays: 730,
        span: '领先 GPU/TPU（峰值 FP16），另一 Epoch 分析',
        source: 'https://epoch.ai/data-insights/fp16-performance-trend',
        note: '约每 2 年翻倍（约每年提升 40%），与上一条口径不同（领先芯片 vs 全体 ML GPU）。',
      },
    ],
  },

  labRevenue: {
    key: 'labRevenue',
    label: '头部实验室年化收入',
    unit: 'USD/yr',
    definition: 'OpenAI、Anthropic 按月度流水年化（annualized run rate）估算的收入，媒体转述口径不完全统一。',
    points: [
      {
        t: 2025.0,
        value: 1e9,
        asOf: '2025-01',
        source: 'https://www.anthropic.com/news/anthropic-raises-series-f-at-usd183b-post-money-valuation',
        label: 'Anthropic',
        quality: 'primary',
        note: 'Series F 公告（2025-09-02）原话：2025 年初 run-rate 约 10 亿美元，所以记 2025-01、t = 2025.0。Reuters（2025-05-31）说 2024-12 “接近 10 亿”，两者吻合。此前引用的 MarketWatch 文章里找不到这个数。',
        opened: true,
      },
      {
        t: 2026.74,
        value: 70e9,
        asOf: '2026-09-29',
        source: 'https://axios.com/2026/09/29/scoop-openais-annual-recurring-revenue-nears-70b',
        label: 'OpenAI',
        quality: 'secondary',
        note: '与 START_2027.md 的锚点一致（OpenAI 年化接近 700 亿，2026-09）。',
      },
      {
        t: 2026.83,
        value: 81e9,
        asOf: '2026-10-31',
        source: 'https://247wallst.com/investing/2026/11/11/anthropic-says-its-revenue-run-rate-jumped-to-an-81-billion-run-rate/',
        label: 'Anthropic',
        quality: 'secondary',
        note: '与 START_2027.md 的锚点一致（Anthropic 年化约 810 亿，2026-10-31）。',
      },
    ],
  },

  humanoidShipments: {
    key: 'humanoidShipments',
    label: '人形机器人出货量',
    unit: 'count/yr',
    definition: '全球人形机器人年出货/安装量，不同机构定义（出货 vs 安装）和统计范围不一致。',
    points: [
      {
        t: 2026.0,
        value: 1.6e4,
        asOf: '2025',
        source: 'https://counterpointresearch.com/en/insights/Global-Humanoid-Robot-Installations-Reach-16,000-Units-in-2025-as-Mass-Production-Picks-Pace',
        label: '2025 年全球安装量（Counterpoint）',
        quality: 'primary',
        note: '与 START_2027.md 引用的「2026 年上半年超过 2.2 万台」不是同一年份/机构口径，差异很大，列出存查。',
      },
    ],
  },
} satisfies Record<string, HistorySeries>;
