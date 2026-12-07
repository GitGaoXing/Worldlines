// M5 H5a：局内界面的数据与文案。Vitest 跑在 node 环境（没有 DOM），所以这里测界面读的选择器和纯文字函数——
// 深空页签三个区块有内容、前沿预警的拆分数与选择器一致、每瓦算力进信号列表、快选档位、公开视图不泄露隐藏量。
// 阶段四/五/六的状态：createInitialState 后手拨 phase.current（与 m5-swarm / m5-brain 一样）。

import { describe, expect, it } from 'vitest';
import { EXTRA_SIGNAL_KINDS, EXTRA_SIGNAL_LABELS } from '../src/sim/signals';
import {
  previewExposureIf, selectDeepSpace, selectDeepSpaceBadge, selectFpwSignal, selectFrontierWarning, selectOversightDeep, selectPendingQuestion,
} from '../src/sim/selectors';
import { createInitialState, type GameState } from '../src/sim/state';
import { DEEP_SPACE_CONSTRAINT_LABELS } from '../src/sim/bottleneck';
import {
  BOTTLENECK_HELP, cycleSentence, formatDaySpan, formatMass, frontierWarningText, VERIFY_NAMES,
} from '../src/ui/game/deepspace/text';
import { KIND_LABELS } from '../src/ui/game/DecisionSheet';

function atPhase(p: number): GameState {
  const s = createInitialState(1);
  s.phase.current = p;
  return s;
}

describe('H5a 深空页签：三个区块都有可读内容', () => {
  for (const p of [4, 5, 6]) {
    it(`阶段 ${p}：选择器给出舰队、后验、瓶颈、委托`, () => {
      const v = selectDeepSpace(atPhase(p));
      expect(v.phase).toBe(p);
      expect(v.belt).toBeDefined();
      expect(v.mercury).toBeDefined();
      expect(v.brain).toBeDefined();
      expect(v.delegation.slotsByAutonomy).toHaveLength(4);
      expect(typeof v.phaseText).toBe('string');
      expect(v.phaseText.length).toBeGreaterThan(0);
    });
    it(`阶段 ${p}：页签栏徽标有阶段名；阶段 < 4 没有`, () => {
      const b = selectDeepSpaceBadge(atPhase(p));
      expect(b).not.toBeNull();
      expect(b!.phaseName.length).toBeGreaterThan(0);
    });
  }
  it('阶段三没有深空徽标', () => {
    expect(selectDeepSpaceBadge(atPhase(3))).toBeNull();
  });
  it('深空瓶颈八种都有中文名和说明', () => {
    const keys = Object.keys(DEEP_SPACE_CONSTRAINT_LABELS);
    expect(keys).toHaveLength(8);
    for (const k of keys) {
      expect(DEEP_SPACE_CONSTRAINT_LABELS[k as keyof typeof DEEP_SPACE_CONSTRAINT_LABELS]).toMatch(/[一-龥]/);
      expect(BOTTLENECK_HELP[k as keyof typeof BOTTLENECK_HELP]).toMatch(/[一-龥]/);
    }
  });
  it('后验预测一句话：不含任何“结束日”字样，只有已用天数与 80% 区间', () => {
    const t = cycleSentence(3, 140, 120, 260);
    expect(t).toContain('140');
    expect(t).toContain('120');
    expect(t).toContain('260');
    expect(t).not.toMatch(/endDay|结束日/);
    expect(formatDaySpan(120, 260)).toContain('120');
    expect(formatMass(1e12)).toMatch(/kg|吨|t/);
    expect(VERIFY_NAMES).toHaveLength(3);
  });
});

describe('H5a 公开视图不泄露隐藏量', () => {
  it('深空视图序列化后不含 endDay / Tsp / Tfloor / trueDays / params', () => {
    for (const p of [4, 5, 6]) {
      const j = JSON.stringify(selectDeepSpace(atPhase(p)));
      for (const bad of ['endDay', 'Tsp', 'Tfloor', 'trueDays', 'params']) expect(j).not.toContain(bad);
    }
  });
});

describe('H5a 前沿预警：差距拆成算力与软件', () => {
  it('拆分数与选择器一致；总差距 = 算力 + 软件', () => {
    const s = atPhase(2);
    const v = selectFrontierWarning(s);
    expect(v.gapOOM).toBeCloseTo(v.computeGapOOM + v.softwareGapOOM, 6);
    const t = frontierWarningText(v);
    expect(t.computeText.length).toBeGreaterThan(0);
    expect(t.softwareText.length).toBeGreaterThan(0);
  });
  it('软件差距 ≥ 0 时建议不是“加研究预算”而是补算力', () => {
    const s = atPhase(2);
    const v = { ...selectFrontierWarning(s), softwareGapOOM: 0.3, computeGapOOM: -1, softwareOk: true };
    const t = frontierWarningText(v);
    expect(t.advice).toMatch(/算力/);
  });
});

describe('H5a 每瓦算力：进信号列表', () => {
  it('EXTRA_SIGNAL_KINDS 含前沿芯片每瓦算力，且有中文标签', () => {
    expect(EXTRA_SIGNAL_KINDS).toContain('frontierFlopsPerWatt');
    expect(JSON.stringify(EXTRA_SIGNAL_LABELS.frontierFlopsPerWatt)).toMatch(/每瓦/);
  });
  it('每瓦算力选择器给出标签与读数列表', () => {
    const v = selectFpwSignal(atPhase(2));
    expect(v.label).toMatch(/每瓦/);
    expect(Array.isArray(v.readings)).toBe(true);
  });
});

describe('H5a 监督卡', () => {
  it('风险区间随风险变化；各行贡献之和 ≈ 看不住占比', () => {
    const s = atPhase(4);
    const o = selectOversightDeep(s);
    expect(['green', 'yellow', 'orange', 'red']).toContain(o.band);
    const sum = o.rows.reduce((a, r) => a + r.shareOfExposure, 0);
    expect(sum).toBeCloseTo(o.exposure, 6);
    s.oversight.risk = 0.95;
    expect(selectOversightDeep(s).band).toBe('red');
  });
  it('previewExposureIf 在不改状态的前提下给出 [0,1] 的值', () => {
    const s = atPhase(4);
    const before = JSON.stringify(s.oversight);
    const x = previewExposureIf(s, 'deepSpace', 3);
    expect(x).toBeGreaterThanOrEqual(0);
    expect(x).toBeLessThanOrEqual(1);
    expect(JSON.stringify(s.oversight)).toBe(before);
  });
});

describe('H5a 决策与预测题', () => {
  it('没有待决预测题时选择器为 null', () => {
    expect(selectPendingQuestion(atPhase(4))).toBeNull();
  });
  it('M5 新增决策种类都有中文标签', () => {
    for (const k of Object.keys(KIND_LABELS) as (keyof typeof KIND_LABELS)[]) expect(KIND_LABELS[k]).toMatch(/[一-龥]/);
  });
});
