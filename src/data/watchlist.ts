// watchlist.ts — 每日现实同步的“哪里更新了”清单（给 src/forecast/watch.ts 和 tools/sync-watch.ts 用）。
// 数据来自 Singularity Index（https://singularity-index.org/）免密钥的开放接口。它是汇总站，只当线索：
// 读数要去 primary 指的原始来源核实，之后才能按 SYNC.md 录入；工具绝不写 READINGS。

import type { ObservationQuantity } from '../forecast/calibrate';

/** 批量取序列的接口：?id=a,b,c。任何一个 id 不认识时，整个请求返回 404。 */
export const SINGULARITY_INDEX_API = 'https://singularity-index.org/api/v1/series';

export interface WatchItem {
  /** Singularity Index 的序列 id。 */
  id: string;
  label: string;
  /** 对应的可观测量；null 表示不进似然，只当旁证或线索。 */
  quantity: ObservationQuantity | null;
  /** 看到更新该做什么。 */
  use: string;
  /** 原始来源。 */
  primary: string;
}

export const WATCHLIST: readonly WatchItem[] = [
  {
    id: 'master_128', label: 'Epoch 能力指数最高分', quantity: 'eciFrontier',
    use: '到 Epoch 的分数表核实是哪款模型、发布日期和区间，再决定录不录 ECI。',
    primary: 'https://epoch.ai/data/eci_scores.csv',
  },
  {
    id: 'master_125', label: 'METR 50% 时间跨度（TH1.1）', quantity: 'horizonHours',
    use: 'METR 页面已停更，出现新点才是新闻：到原页面核实任务集版本和区间。',
    primary: 'https://metr.org/time-horizons/',
  },
  {
    id: 'review_70', label: 'AI 数据中心 IT 功率（Epoch 跟踪的站点合计）', quantity: 'aiPowerGW',
    use: '到 Epoch 数据中心页核实跟踪站点的合计，除以覆盖率之后再考虑录入。',
    primary: 'https://epoch.ai/data/data-centers',
  },
  {
    id: 'review_3', label: 'OpenAI + Anthropic 年化收入', quantity: 'labRevenueUSDPerYear',
    use: '到收入报道表核实两家各自的数和日期，口径与锚点相同才录。',
    primary: 'https://epoch.ai/data/ai_companies_revenue_reports.csv',
  },
  {
    id: 'master_51', label: '四大云厂商季度资本开支', quantity: null,
    use: '按 SYNC.md 第 4 节寒冬判定查各家财报里 AI 相关的资本开支；日期是季度的第一个月。',
    primary: 'https://www.sec.gov/search-filings/edgar-application-programming-interfaces',
  },
  {
    id: 'pdf74', label: '美国数据中心建设支出（年化）', quantity: null,
    use: '算力建设的旁证，到 Census 建设支出表核实，不录读数。',
    primary: 'https://www.census.gov/construction/c30/xlsx/privsatime.xlsx',
  },
  {
    id: 'master_64', label: 'Nvidia 数据中心季度收入', quantity: null,
    use: '算力需求的旁证，到 Nvidia 财报新闻稿核实，不录读数。',
    primary: 'https://nvidianews.nvidia.com/',
  },
  {
    id: 'master_66', label: 'AI 芯片季度销量（H100 当量）', quantity: null,
    use: '算力供给的旁证，到 Epoch 芯片销量页核实，不录读数。',
    primary: 'https://epoch.ai/data/ai-chip-sales',
  },
  {
    id: 'master_134', label: 'Remote Labor Index 最高自动化率', quantity: null,
    use: '远程认知工作“能做份额”的旁证；已在 Epoch 能力指数的成分里，不另录。',
    primary: 'https://dashboard.safe.ai/api/rli',
  },
  {
    id: 'review_273', label: '生成式 AI 协助的工时占比', quantity: null,
    use: '部署侧旁证；同时看 FRED 的 RPSGENAITSALL（省时份额）。',
    primary: 'https://fred.stlouisfed.org/series/RPSGENAIASSISTWRKHRSALL',
  },
  {
    id: 'review_265', label: '上周工作中用过生成式 AI 的劳动者占比', quantity: null,
    use: '部署侧旁证，到 FRED 核实，不录读数。',
    primary: 'https://fred.stlouisfed.org/series/RPSGENAIUSAGESHARELWWORK',
  },
  {
    id: 'master_269', label: 'Ramp 付费用 AI 的企业占比', quantity: null,
    use: '部署侧旁证，到 Ramp AI Index 核实，不录读数。',
    primary: 'https://ramp.com/data/ai-index',
  },
  {
    id: 'ophnfb', label: '美国劳动生产率', quantity: null,
    use: '经济侧旁证，到 FRED 核实（会修订），不录读数。',
    primary: 'https://fred.stlouisfed.org/series/OPHNFB',
  },
  {
    id: 'master_232', label: '美国劳动收入份额', quantity: null,
    use: '经济侧旁证，到 FRED 核实（指数 2017 = 100，会修订），不录读数。',
    primary: 'https://fred.stlouisfed.org/series/PRS85006173',
  },
];
