import { describe, expect, it, vi } from 'vitest';
import { createInitialState, SCHEMA_VERSION, type GameState } from '../src/sim/state';
import { advance } from '../src/sim/tick';
import { defaultPolicy } from '../src/sim/policy';
import { DEV_V5_ERROR, deserializeState, exportString, importString, migrate, serializeState, SAVE_FORMAT, type Migration } from '../src/save/codec';
import { createSaveManager, type KeyValueStorage } from '../src/save/storage';
import { DAYS_PER_YEAR } from '../src/data/balance';

function played(days: number): GameState {
  const s = createInitialState(42);
  advance(s, days, { policy: defaultPolicy });
  return s;
}

class MemoryStorage implements KeyValueStorage {
  private m = new Map<string, string>();
  getItem(k: string): string | null { return this.m.has(k) ? this.m.get(k)! : null; }
  setItem(k: string, v: string): void { this.m.set(k, v); }
  removeItem(k: string): void { this.m.delete(k); }
  key(i: number): string | null { return [...this.m.keys()][i] ?? null; }
  get length(): number { return this.m.size; }
}

describe('存档编解码', () => {
  it('序列化往返不变', () => {
    const s = played(200);
    const r = deserializeState(serializeState(s));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.state).toEqual(s);
      expect(JSON.stringify(r.state)).toBe(JSON.stringify(s));
      expect(r.migratedFrom).toBeNull();
    }
  });

  it('导出字符串往返不变（含中文日志）', () => {
    const s = played(10);
    expect(s.events.log.length).toBeGreaterThan(0);
    const r = importString(exportString(s));
    expect(r.ok && JSON.stringify(r.state)).toBe(JSON.stringify(s));
  });

  it('迁移：旧版本逐版升级（用一张假的迁移表）', () => {
    const s = played(5);
    // 假设第 0 版没有 stats 字段，0 → 1 的迁移补上。
    const old = JSON.parse(JSON.stringify(s)) as Record<string, unknown>;
    delete old.stats;
    old.schema = 0;
    const migrations: Record<number, Migration> = { 0: (o) => ({ ...o, stats: { daysStepped: 5, actionsApplied: 1, decisionsAnswered: 1 } }) };
    const text = JSON.stringify({ format: SAVE_FORMAT, schema: 0, state: old });
    const r = deserializeState(text, { target: 1, migrations });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.migratedFrom).toBe(0);
      expect(r.state.schema).toBe(1);
      expect(r.state.stats.daysStepped).toBe(5);
    }
    expect(() => migrate(old, 0, 2, migrations)).toThrow(/第 1 版到第 2 版/);
  });

  it('迁移 2 → 3：补 reliabilityFlights，清掉旧版“整改”留下的减半倍数，保留“加快复飞”的倍数', () => {
    const s = played(30);
    const mk = (riskMult: number, left: number): string => {
      const old = JSON.parse(JSON.stringify(s)) as { schema: number; launch: { starship: Record<string, unknown> } };
      old.schema = 2;
      delete old.launch.starship.reliabilityFlights;
      old.launch.starship.riskMult = riskMult;
      old.launch.starship.riskFlightsLeft = left;
      return JSON.stringify({ format: SAVE_FORMAT, schema: 2, state: old });
    };
    const halved = deserializeState(mk(0.5, 3));
    expect(halved.ok).toBe(true);
    if (halved.ok) {
      expect(halved.migratedFrom).toBe(2);
      expect(halved.state.schema).toBe(SCHEMA_VERSION);
      const st = halved.state.launch.starship;
      expect(st.reliabilityFlights).toBe(0);
      expect(st.riskMult).toBe(1);
      expect(st.riskFlightsLeft).toBe(0);
      advance(halved.state, 30, { policy: defaultPolicy }); // 迁移后的状态能继续跑
      expect(Number.isFinite(halved.state.launch.starship.flightsGame)).toBe(true);
    }
    const doubled = deserializeState(mk(2, 3));
    expect(doubled.ok && doubled.state.launch.starship.riskMult).toBe(2);
    expect(doubled.ok && doubled.state.launch.starship.riskFlightsLeft).toBe(3);
  });

  it('拒绝坏存档和更新版本的存档', () => {
    expect(deserializeState('not json').ok).toBe(false);
    expect(deserializeState(JSON.stringify({ format: 'other', schema: 1, state: {} })).ok).toBe(false);
    const r = deserializeState(JSON.stringify({ format: SAVE_FORMAT, schema: SCHEMA_VERSION + 1, state: {} }));
    expect(r.ok).toBe(false);
    expect(importString('%%%').ok).toBe(false);
  });

  it('开发版第 5 版存档（orbital 里没有 sps）：读档失败并给中文提示；正式第 5 版（有 sps）不受影响', () => {
    const dev = JSON.stringify({ format: SAVE_FORMAT, schema: 5, state: { orbital: {} } });
    const r = deserializeState(dev);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe(DEV_V5_ERROR);
    // 有 sps 的第 5 版不被这一条拦下（后面的迁移可能因为别的原因失败，但不是这条提示）
    const formal = deserializeState(JSON.stringify({ format: SAVE_FORMAT, schema: 5, state: { orbital: { sps: {} } } }));
    if (!formal.ok) expect(formal.error).not.toBe(DEV_V5_ERROR);
    // 当前版本的存档不被拦
    expect(deserializeState(serializeState(createInitialState(3))).ok).toBe(true);
  });

  it('开发版第 7 版存档（先验 v1.3 之前，世界线没有 sigR）：读档补 σ_R = 1，之后推进与带 sigR = 1 的同一局逐位相同', () => {
    const s = createInitialState(3);
    s.world.params.sigR = 1;
    const env = JSON.parse(serializeState(s)) as { schema: number; state: { world: { params: Record<string, unknown> } } };
    expect(env.schema).toBe(7);
    delete env.state.world.params.sigR;
    const r = deserializeState(JSON.stringify(env));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.state.world.params.sigR).toBe(1);
    advance(r.state, 30, { policy: defaultPolicy });
    advance(s, 30, { policy: defaultPolicy });
    expect(JSON.parse(serializeState(r.state))).toEqual(JSON.parse(serializeState(s)));   // 补上的 sigR 在 params 末尾，键的顺序不同
  });
});

describe('浏览器存档适配层（内存 storage）', () => {
  it('保存、读取、按年留检查点、清除', () => {
    const storage = new MemoryStorage();
    let state: GameState | null = createInitialState(7);
    advance(state, 3, { policy: defaultPolicy });
    const saves = createSaveManager({ getState: () => state, storage, now: () => 1234 });
    expect(saves.saveNow()).toEqual({ ok: true });
    expect(saves.savedAt()).toBe(1234);
    advance(state, DAYS_PER_YEAR, { policy: defaultPolicy });
    saves.saveNow();
    expect(saves.listCheckpoints().map((c) => c.year)).toEqual([2027, 2028]);
    const cur = saves.loadCurrent();
    expect(cur.ok && cur.state.day).toBe(state.day);
    const cp = saves.loadCheckpoint(2027);
    expect(cp.ok && cp.state.day).toBe(3);
    expect(saves.importString(saves.exportCurrent()!).ok).toBe(true);
    saves.clear();
    expect(saves.loadCurrent().ok).toBe(false);
    state = null;
    expect(saves.saveNow().ok).toBe(false);
  });

  it('存档前发现非有限数：不写盘，保留上一次的存档，给中文提示', () => {
    const storage = new MemoryStorage();
    const state: GameState = createInitialState(7);
    const saves = createSaveManager({ getState: () => state, storage, now: () => 1 });
    expect(saves.saveNow()).toEqual({ ok: true });
    const before = storage.getItem('wl.save.current');
    state.markets.shock[3] = NaN;
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = saves.saveNow();
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.error).toContain('无效的数'); expect(r.error).toContain('markets.shock[3]'); }
    expect(err).toHaveBeenCalled();
    err.mockRestore();
    expect(storage.getItem('wl.save.current')).toBe(before);
  });

  it('新写出的存档用 worldlines-save 格式并可往返；旧 ems-save 格式仍可读', () => {
    const s = createInitialState(11);
    const text = serializeState(s);
    expect(JSON.parse(text).format).toBe('worldlines-save');
    expect(SAVE_FORMAT).toBe('worldlines-save');
    const r = deserializeState(text);
    expect(r.ok).toBe(true);
    const old = JSON.stringify({ ...JSON.parse(text), format: 'ems-save' });
    expect(deserializeState(old).ok).toBe(true);
    expect(importString(exportString(s)).ok).toBe(true);
  });
});
