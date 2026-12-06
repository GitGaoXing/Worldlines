import { describe, expect, it } from 'vitest';
import { createInitialState, type GameState } from '../src/sim/state';
import { advance } from '../src/sim/tick';
import { applyAction } from '../src/sim/actions';
import type { Policy } from '../src/sim/policy';
import {
  previewDelegation, previewOversightBudget, selectAllViews, selectDataTab, selectForecastRecords, selectOversight, selectOversightBadge,
  selectPendingForecast,
} from '../src/sim/selectors';
import { advanceOffline } from '../src/save/offline';

const SEED = 20270101;
const HIDDEN_KEYS = ['slip', 'trueDays', 'etaSeed', 'gridReadyDay', 'reviewEndDay', 'releaseBonusOOM', 'prevTrue', 'incidentArmed', 'logSd'];

const answerDefaults: Policy = (s) => (s.events.pending ? [{ type: 'answerDecision', decisionId: s.events.pending.id, optionId: s.events.pending.defaultOptionId }] : []);

function run(days: number): GameState {
  const s = createInitialState(SEED, { worldLine: 'reference' });
  advance(s, days, { policy: answerDefaults });
  return s;
}

function keysOf(x: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(x)) for (const v of x) keysOf(v, out);
  else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) { out.add(k); keysOf(v, out); }
  return out;
}

describe('数据页签与监督选择器：隐藏量不外泄', () => {
  it('视图里没有隐藏键，也没有世界线参数名', () => {
    const s = run(800);
    expect(s.signals.questions.length).toBeGreaterThan(0);
    const views = [selectDataTab(s), selectOversight(s), selectOversightBadge(s), selectPendingForecast(s), selectForecastRecords(s),
      previewDelegation(s, 'launchOps', 2), previewOversightBudget(s, 1e9, 1e9), ...selectAllViews(s)];
    const keys = keysOf(JSON.parse(JSON.stringify(views)));
    for (const k of HIDDEN_KEYS) expect(keys.has(k), `视图里出现了隐藏键 ${k}`).toBe(false);
    const leaked = Object.keys(s.world.params).filter((k) => keys.has(k));
    expect(leaked).toEqual([]);
  });

  it('未揭晓的预测题不带结果与 Brier', () => {
    const s = run(800);
    const q = s.signals.questions[0];
    q.resolved = false; q.outcome = true; q.brier = 0.5; q.p = 0.3;
    const row = selectForecastRecords(s).rows.find((r) => r.id === q.id)!;
    expect(row.outcome).toBeNull();
    expect(row.brier).toBeNull();
    expect(row.status).toBe('open');
  });

  it('已揭晓的题给出 Brier，平均值按已作答并揭晓的题算', () => {
    const s = run(800);
    const q = s.signals.questions[0];
    q.resolved = true; q.outcome = false; q.p = 0.4; q.brier = 0.16; q.resolvedDay = s.day;
    const v = selectForecastRecords(s);
    expect(v.rows.find((r) => r.id === q.id)!.brier).toBeCloseTo(0.16, 12);
    expect(v.resolvedAnswered).toBeGreaterThanOrEqual(1);
    expect(v.meanBrier).not.toBeNull();
  });

  it('待决的预测题：弹层视图只在待决决策是预测题时出现', () => {
    const s = createInitialState(SEED, { worldLine: 'reference' });
    expect(selectPendingForecast(s)).toBeNull();
    // 推到出现预测题为止（不回答）
    for (let i = 0; i < 800 && !(s.events.pending?.kind === 'forecastQuestion'); i++) {
      advance(s, 1, { policy: (st) => (st.events.pending && st.events.pending.kind !== 'forecastQuestion' ? answerDefaults(st) : []) });
    }
    const pf = selectPendingForecast(s);
    expect(pf).not.toBeNull();
    const r = applyAction(s, { type: 'answerForecast', decisionId: pf!.decisionId, probability: 0.3 });
    expect(r.ok).toBe(true);
    expect(selectForecastRecords(s).rows[0].p).toBeCloseTo(0.3, 12);
  });
});

describe('监督视图', () => {
  it('开局：容量是创始人的格数，占用 0，没有状态栏徽标；委托要先解锁调度员', () => {
    const s = createInitialState(SEED, { worldLine: 'reference' });
    const v = selectOversight(s);
    expect(v.dispatcherUnlocked).toBe(false);
    expect(v.used).toBe(0);
    expect(v.capacity).toBeCloseTo(v.founderSlots + v.governanceSlots + v.otherSlots, 12);
    expect(v.domains.every((d) => d.lockedReason !== null)).toBe(true);
    expect(selectOversightBadge(s)).toBeNull();
    expect(applyAction(s, { type: 'setDelegation', domain: 'launchOps', autonomy: 2 }).ok).toBe(false);
  });

  it('解锁调度员后委托：占用按档位折算，预览与实际一致', () => {
    const s = createInitialState(SEED, { worldLine: 'reference' });
    s.tech.flags.dispatcher = true;
    const pv = previewDelegation(s, 'launchOps', 3);
    expect(applyAction(s, { type: 'setDelegation', domain: 'launchOps', autonomy: 3 })).toEqual({ ok: true });
    expect(selectOversight(s).used).toBeCloseTo(pv.usedAfter, 12);
    expect(selectOversightBadge(s)).not.toBeNull();
  });
});

describe('离线报告：不含隐藏量', () => {
  it('报告序列化后没有隐藏键', () => {
    const s = run(100);
    const r = advanceOffline(s, 3 * 60_000, {});
    expect(r.stoppedBy).not.toBe('none');
    const keys = keysOf(JSON.parse(JSON.stringify(r)));
    for (const k of HIDDEN_KEYS) expect(keys.has(k)).toBe(false);
    for (const k of Object.keys(s.world.params)) expect(keys.has(k)).toBe(false);
  });
});
