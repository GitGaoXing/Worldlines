// storage.ts — 推演报告页的本地设置（localStorage）：终点、我的信念、观测开关、自己输入的读数、任务构成。
// 读入时逐项校验，认不出的键丢掉；坏数据不让页面崩。

import { CATS } from '../../data/priors';
import type { ReadingInput } from '../../data/observations';
import type { Beliefs } from './beliefs';
import { DEFAULT_HORIZON, HORIZONS, MIX_PRESETS } from './config';

export const STORAGE_KEY = 'ems.report.v1';
const SCHEMA = 1;

/** 用户自己输入的一条读数：校验用的输入加上界面要的说明。 */
export interface StoredReading {
  /** 本地编号（删除用）。 */
  uid: string;
  input: ReadingInput;
  /** 输入时写的日期 'YYYY-MM-DD'。 */
  date: string;
  /** 窗口起点日期（翻倍时间要）。 */
  startDate?: string;
}

export interface ReportSettings {
  horizon: number;
  beliefs: Beliefs;
  /** 打开的假设读数 id。 */
  hypotheticals: string[];
  readings: StoredReading[];
  /** CATS 键 → 相对权重。 */
  mix: Record<string, number>;
}

export function defaultSettings(): ReportSettings {
  return { horizon: DEFAULT_HORIZON, beliefs: {}, hypotheticals: [], readings: [], mix: { ...MIX_PRESETS[0].weights } };
}

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** 校验并补全（缺的项用默认）。 */
export function sanitizeSettings(raw: unknown): ReportSettings {
  const d = defaultSettings();
  if (!isObj(raw) || raw.schema !== SCHEMA) return d;
  const horizon = isNum(raw.horizon) && HORIZONS.includes(raw.horizon) ? raw.horizon : d.horizon;
  const beliefs: Beliefs = {};
  if (isObj(raw.beliefs)) for (const [k, v] of Object.entries(raw.beliefs)) if (isNum(v)) beliefs[k] = v;
  const hypotheticals = Array.isArray(raw.hypotheticals) ? raw.hypotheticals.filter((x): x is string => typeof x === 'string') : [];
  const readings: StoredReading[] = [];
  if (Array.isArray(raw.readings)) {
    for (const r of raw.readings) {
      if (!isObj(r) || typeof r.uid !== 'string' || typeof r.date !== 'string' || !isObj(r.input)) continue;
      const inp = r.input;
      if (typeof inp.quantity !== 'string' || !isNum(inp.value) || !isNum(inp.t)) continue;
      const input: ReadingInput = { quantity: inp.quantity, value: inp.value, t: inp.t };
      if (isNum(inp.tStart)) input.tStart = inp.tStart;
      if (Array.isArray(inp.ci95) && inp.ci95.length === 2 && isNum(inp.ci95[0]) && isNum(inp.ci95[1])) input.ci95 = [inp.ci95[0], inp.ci95[1]];
      if (typeof inp.label === 'string') input.label = inp.label;
      if (typeof inp.asOf === 'string') input.asOf = inp.asOf;
      readings.push({ uid: r.uid, input, date: r.date, startDate: typeof r.startDate === 'string' ? r.startDate : undefined });
    }
  }
  let mix = d.mix;
  if (isObj(raw.mix)) {
    const m: Record<string, number> = {};
    for (const c of CATS) { const v = raw.mix[c.key]; m[c.key] = isNum(v) && v >= 0 ? v : 0; }
    if (Object.values(m).some((v) => v > 0)) mix = m;
  }
  return { horizon, beliefs, hypotheticals, readings, mix };
}

export function loadSettings(): ReportSettings {
  try {
    const s = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
    return s ? sanitizeSettings(JSON.parse(s)) : defaultSettings();
  } catch {
    return defaultSettings();
  }
}

export function saveSettings(s: ReportSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ schema: SCHEMA, ...s }));
  } catch {
    // 隐私模式或配额满：不存，页面照常用
  }
}

/** 默认先验的头条里程碑缓存（“我的信念”前后对比用），键含条数、种子、终点和模型指纹。 */
const BASELINE_KEY = 'ems.report.baseline.v1';

export function loadBaseline(key: string): Record<string, number[]> | null {
  try {
    const s = localStorage.getItem(BASELINE_KEY);
    if (!s) return null;
    const o = JSON.parse(s) as { key?: string; data?: Record<string, number[]> };
    // JSON 把 NaN 存成 null，读回来换成 NaN（“之后”）
    if (o.key !== key || !isObj(o.data)) return null;
    const out: Record<string, number[]> = {};
    for (const [k, v] of Object.entries(o.data)) if (Array.isArray(v)) out[k] = v.map((x) => (isNum(x) ? x : NaN));
    return out;
  } catch {
    return null;
  }
}

export function saveBaseline(key: string, data: Record<string, number[]>): void {
  try { localStorage.setItem(BASELINE_KEY, JSON.stringify({ key, data })); } catch { /* 不存 */ }
}
