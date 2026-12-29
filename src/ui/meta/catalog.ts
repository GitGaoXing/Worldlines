// catalog.ts — 解锁目录在界面上的名字与一句话说明（设计 13.2 的表；价格读 sim/meta.unlockPrice，数量上限读 balance）。

import type { InstrumentId, PresetId } from '../../sim/meta';
import { INSTRUMENT_NOISE_FACTOR } from '../../data/balance';
import { t as tr, tList as trList } from '../i18n/lang';

export interface CatalogEntry { name: string; desc: string; group: string }

export const PRESET_INFO: Readonly<Record<PresetId, CatalogEntry>> = {
  earlyPower: { get name() { return tr('提前锁电', 'Power early'); }, get desc() { return tr('开局第 0 天立项自建电站（与手动同价）。', 'Starts a self-built power plant on day 0 (same price as by hand).'); }, get group() { return tr('开局宏', 'Opening macro'); } },
  earlyTerafab: { get name() { return tr('Terafab 早开工', 'Early Terafab'); }, get desc() { return tr('Terafab 能立项的第一天就立项（与手动同价）。', 'Starts Terafab on the first day it is allowed (same price as by hand).'); }, get group() { return tr('开局宏', 'Opening macro'); } },
  boardMandate: { get name() { return tr('董事会授权', 'Board authorization'); }, get desc() { return tr('董事会决策按默认资本计划自动通过，不挡时间。', 'Board decisions pass automatically with the default capital plan and do not stop time.'); }, get group() { return tr('常设授权', 'Standing authorization'); } },
  releaseCadence: { get name() { return tr('例行发布', 'Routine releases'); }, get desc() { return tr('模型发布决策按默认选项自动处理，不挡时间。', 'Model release decisions take the default option automatically and do not stop time.'); }, get group() { return tr('常设授权', 'Standing authorization'); } },
  delegationTemplate: { get name() { return tr('委托模板', 'Delegation template'); }, get desc() { return tr('进入阶段二那天，把发射运营与生产委托到 1 档（弱自主）。', 'On the day phase two begins, delegates launch operations and production at level 1 (weak autonomy).'); }, get group() { return tr('开局宏', 'Opening macro'); } },
};

export const INSTRUMENT_INFO: Readonly<Record<InstrumentId, CatalogEntry>> = {
  internalEvals: { get name() { return tr('内部评测', 'In-house evals'); }, get desc() { return tr(`任务时长与翻倍天数两种读数的噪声 × ${INSTRUMENT_NOISE_FACTOR}。`, `Noise in the time-horizon and doubling-time readings × ${INSTRUMENT_NOISE_FACTOR}.`); }, get group() { return tr('仪器', 'Instrument'); } },
  marketIntel: { get name() { return tr('市场情报', 'Market intelligence'); }, get desc() { return tr(`季度市场快照各项冲击的噪声 × ${INSTRUMENT_NOISE_FACTOR}。`, `Noise in the shocks of the quarterly market snapshot × ${INSTRUMENT_NOISE_FACTOR}.`); }, get group() { return tr('仪器', 'Instrument'); } },
};

/** 开局页里预案的排列：开局宏在前，常设授权在后。 */
export const CATALOG_GROUP_ORDER: readonly string[] = trList(['开局宏', '常设授权', '仪器'], ['Opening macro', 'Standing authorization', 'Instrument']);

/** 预案、仪器、开局 id → 中文名（不认得的原样返回）。 */
export function catalogName(id: string): string {
  if (id in PRESET_INFO) return PRESET_INFO[id as PresetId].name;
  if (id in INSTRUMENT_INFO) return INSTRUMENT_INFO[id as InstrumentId].name;
  if (id === 'std2027') return tr('2027 标准开局', 'Standard 2027 start');
  if (id === 'speed64') return tr('×64 流速', '×64 speed');
  return id;
}

/** sim/meta.validateLoadout 的错误里写的是 id（「earlyPower」）：换成中文名。 */
export function localizeLoadoutError(msg: string): string {
  return msg.replace(/「([A-Za-z0-9]+)」/g, (_, id: string) => tr(`「${catalogName(id)}」`, `“${catalogName(id)}”`));
}

export const ENDING_NAMES: Readonly<Record<string, string>> = {
  get dyson() { return tr('戴森文明', 'Dyson civilization'); }, get symbiosis() { return tr('人机共生', 'Human–machine symbiosis'); }, get runaway() { return tr('失控', 'Loss of control'); }, get sidekick() { return tr('配角', 'Supporting role'); },
};
