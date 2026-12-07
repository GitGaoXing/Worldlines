// catalog.ts — 解锁目录在界面上的名字与一句话说明（设计 13.2 的表；价格读 sim/meta.unlockPrice，数量上限读 balance）。

import type { InstrumentId, PresetId } from '../../sim/meta';
import { INSTRUMENT_NOISE_FACTOR } from '../../data/balance';

export interface CatalogEntry { name: string; desc: string; group: string }

export const PRESET_INFO: Readonly<Record<PresetId, CatalogEntry>> = {
  earlyPower: { name: '提前锁电', desc: '开局第 0 天立项自建电站（与手动同价）。', group: '开局宏' },
  earlyTerafab: { name: 'Terafab 早开工', desc: 'Terafab 能立项的第一天就立项（与手动同价）。', group: '开局宏' },
  boardMandate: { name: '董事会授权', desc: '董事会决策按默认资本计划自动通过，不挡时间。', group: '常设授权' },
  releaseCadence: { name: '例行发布', desc: '模型发布决策按默认选项自动处理，不挡时间。', group: '常设授权' },
  delegationTemplate: { name: '委托模板', desc: '进入阶段二那天，把发射运营与生产委托到 1 档（弱自主）。', group: '开局宏' },
};

export const INSTRUMENT_INFO: Readonly<Record<InstrumentId, CatalogEntry>> = {
  internalEvals: { name: '内部评测', desc: `任务时长与翻倍天数两种读数的噪声 × ${INSTRUMENT_NOISE_FACTOR}。`, group: '仪器' },
  marketIntel: { name: '市场情报', desc: `季度市场快照各项冲击的噪声 × ${INSTRUMENT_NOISE_FACTOR}。`, group: '仪器' },
};

/** 开局页里预案的排列：开局宏在前，常设授权在后。 */
export const CATALOG_GROUP_ORDER: readonly string[] = ['开局宏', '常设授权', '仪器'];

/** 预案、仪器、开局 id → 中文名（不认得的原样返回）。 */
export function catalogName(id: string): string {
  if (id in PRESET_INFO) return PRESET_INFO[id as PresetId].name;
  if (id in INSTRUMENT_INFO) return INSTRUMENT_INFO[id as InstrumentId].name;
  if (id === 'std2027') return '2027 标准开局';
  if (id === 'speed64') return '×64 流速';
  return id;
}

/** sim/meta.validateLoadout 的错误里写的是 id（「earlyPower」）：换成中文名。 */
export function localizeLoadoutError(msg: string): string {
  return msg.replace(/「([A-Za-z0-9]+)」/g, (_, id: string) => `「${catalogName(id)}」`);
}

export const ENDING_NAMES: Readonly<Record<string, string>> = {
  dyson: '戴森文明', symbiosis: '人机共生', runaway: '失控', sidekick: '配角',
};
