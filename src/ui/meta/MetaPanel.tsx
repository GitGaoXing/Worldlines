// MetaPanel.tsx — 局外的跨局存档界面：开局页的预案与仪器选择（含解锁购买）、历次世界线、跨局存档的导出与导入（二次确认后整份替换，第一次作答取并集）。
// LoadoutPicker、RunHistory、MetaImportPreview 是无钩子的展示组件（测试里直接展开）；MetaTransfer 是容器。

import { useState } from 'preact/hooks';
import {
  INSTRUMENT_IDS, PRESET_IDS, unlockPrice, type CatalogId, type InstrumentId, type MetaSave, type PresetId, type RunSummary,
} from '../../sim/meta';
import { PRESETS_PER_RUN_MAX } from '../../data/balance';
import { formatGameDate } from '../../sim/calendar';
import { phaseName } from '../../sim/phases';
import { formatKardashev, formatSigned } from '../format';
import { CATALOG_GROUP_ORDER, ENDING_NAMES, INSTRUMENT_INFO, PRESET_INFO, localizeLoadoutError } from './catalog';
import { applyImport, insightBalance, nextRunIndex, type LoadoutChoice } from './runMeta';
import { metaSession } from './metaSession';

// ---------------------------------------------------------------------------
// 预案与仪器（开局页）
// ---------------------------------------------------------------------------

export interface LoadoutPickerProps {
  meta: MetaSave;
  choice: LoadoutChoice;
  onToggle: (id: PresetId | InstrumentId) => void;
  onBuy: (id: CatalogId) => void;
  /** assembleLoadout 的错误（validateLoadout 的原文）。 */
  errors: string[];
}

interface ItemRow { id: PresetId | InstrumentId; name: string; desc: string; group: string; unlocked: boolean; selected: boolean; price: number }

function itemRows(meta: MetaSave, choice: LoadoutChoice): { presets: ItemRow[]; instruments: ItemRow[] } {
  const presets = PRESET_IDS.map((id): ItemRow => ({
    id, ...PRESET_INFO[id], unlocked: meta.unlocks.presets.includes(id), selected: choice.presets.includes(id), price: unlockPrice(id),
  }));
  const instruments = INSTRUMENT_IDS.map((id): ItemRow => ({
    id, ...INSTRUMENT_INFO[id], unlocked: meta.unlocks.instruments.includes(id), selected: choice.instruments.includes(id), price: unlockPrice(id),
  }));
  presets.sort((a, b) => CATALOG_GROUP_ORDER.indexOf(a.group) - CATALOG_GROUP_ORDER.indexOf(b.group));
  return { presets, instruments };
}

function ItemLine({ row, balance, onToggle, onBuy, full }: {
  row: ItemRow; balance: number; onToggle: (id: PresetId | InstrumentId) => void; onBuy: (id: CatalogId) => void; full: boolean;
}) {
  if (row.unlocked) {
    const disabled = !row.selected && full;
    return (
      <li class="meta-item">
        <button type="button" class={`toggle${row.selected ? ' is-on' : ''}`} aria-pressed={row.selected} disabled={disabled} onClick={() => onToggle(row.id)}>
          <span class="toggle__box" aria-hidden="true">{row.selected ? '✓' : ''}</span>
          <span class="toggle__text">
            <span class="meta-item__head"><strong>{row.name}</strong><span class="chip">{row.group}</span></span>
            <span class="fineprint">{disabled ? `${row.desc}（已选满 ${PRESETS_PER_RUN_MAX} 张）` : row.desc}</span>
          </span>
        </button>
      </li>
    );
  }
  const can = balance >= row.price;
  return (
    <li class="meta-item is-locked">
      <div class="meta-item__head">
        <strong>{row.name}</strong><span class="chip">{row.group}</span>
        <span class="meta-item__price num">{row.price} 洞见</span>
      </div>
      <p class="fineprint">{row.desc}</p>
      <button type="button" class="btn btn--secondary btn--sm" disabled={!can} onClick={() => onBuy(row.id)}>
        {can ? `用 ${row.price} 点洞见解锁` : `还差 ${row.price - balance} 点洞见`}
      </button>
    </li>
  );
}

/** 开局页的预案与仪器：已解锁的可勾选（预案最多 PRESETS_PER_RUN_MAX 张），没解锁的标价、可用洞见买。 */
export function LoadoutPicker({ meta, choice, onToggle, onBuy, errors }: LoadoutPickerProps) {
  const balance = insightBalance(meta);
  const { presets, instruments } = itemRows(meta, choice);
  const full = choice.presets.length >= PRESETS_PER_RUN_MAX;
  return (
    <section class="meta-loadout" aria-labelledby="meta-loadout-title">
      <div class="meta-loadout__head">
        <h2 class="start__goal-title" id="meta-loadout-title">第 {nextRunIndex(meta)} 局的准备</h2>
        <span class="chip chip--accent num">洞见 {balance} 点</span>
      </div>
      <p class="fineprint">开局：2027 标准开局（目前只有这一个）。预案只是省注意力的宏，不给钱、不给产能，手动也能做到；仪器让某些读数更准。</p>
      <h3 class="meta-loadout__sub">预案（最多带 {PRESETS_PER_RUN_MAX} 张，已选 {choice.presets.length} 张）</h3>
      <ul class="meta-list">
        {presets.map((r) => <ItemLine row={r} balance={balance} onToggle={onToggle} onBuy={onBuy} full={full} />)}
      </ul>
      <h3 class="meta-loadout__sub">仪器（不限数量）</h3>
      <ul class="meta-list">
        {instruments.map((r) => <ItemLine row={r} balance={balance} onToggle={onToggle} onBuy={onBuy} full={false} />)}
      </ul>
      {errors.length > 0 && (
        <ul class="plain-list" role="alert">{errors.map((e) => <li class="action-error">{localizeLoadoutError(e)}</li>)}</ul>
      )}
      <p class="fineprint">洞见在每局揭晓时按到达的阶段、结局与校准技巧分发放，只用来解锁，不换任何数值加成。</p>
    </section>
  );
}

// ---------------------------------------------------------------------------
// 历次世界线
// ---------------------------------------------------------------------------

/** 一局的一行摘要。 */
export function runSummaryLine(r: RunSummary): string {
  const skill = r.calibration.skill === null ? '校准不评' : `技巧分 ${formatSigned(r.calibration.skill, 2)}`;
  return `第 ${r.index} 局 · ${ENDING_NAMES[r.ending] ?? r.ending} · ${phaseName(r.phaseReached)} · K ${formatKardashev(r.kCompute)} · ${skill} · 洞见 +${r.insight.total}`;
}

/** 最近几局（新的在前）。 */
export function RunHistory({ runs, max = 5 }: { runs: readonly RunSummary[]; max?: number }) {
  if (runs.length === 0) return <p class="fineprint">还没有揭晓过的局。</p>;
  const shown = runs.slice(-max).reverse();
  return (
    <ul class="meta-runs">
      {shown.map((r) => (
        <li class="meta-runs__item">
          <span>{runSummaryLine(r)}</span>
          <span class="fineprint">结束于 {formatGameDate(r.endedDay)} · 种子 {r.seed}</span>
        </li>
      ))}
      {runs.length > max && <li class="fineprint">另有 {runs.length - max} 局更早的记录。</li>}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// 跨局存档的导出与导入
// ---------------------------------------------------------------------------

/** 导入前给玩家看的摘要：要换成什么。 */
export function MetaImportPreview({ next, cur }: { next: MetaSave; cur: MetaSave }) {
  return (
    <div class="confirm" role="alertdialog" aria-label="确认替换跨局存档">
      <p class="confirm__q">
        读到的跨局存档：{next.runs.length} 局揭晓记录，洞见余额 {insightBalance(next)} 点，
        已解锁 {next.unlocks.presets.length} 张预案、{next.unlocks.instruments.length} 个仪器{next.unlocks.speed64 ? '、×64' : ''}。
        现在的跨局存档（{cur.runs.length} 局、洞见 {insightBalance(cur)} 点）会被整份替换，不能撤销；只有每道题第一次的作答与本机已有的合并，本机已有的不被覆盖。
      </p>
    </div>
  );
}

/** 跨局存档的导出（复制到剪贴板，复制不了就给文本框）与导入（先校验、显示摘要，再点一次才整份替换）。 */
export function MetaTransfer() {
  const ms = metaSession();
  const [msg, setMsg] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  const [exported, setExported] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [parsed, setParsed] = useState<MetaSave | null>(null);

  const doExport = async () => {
    const s = ms.exportString();
    try {
      await navigator.clipboard.writeText(s);
      setExported(null);
      setMsg({ tone: 'ok', text: `跨局存档字符串已复制（${s.length} 个字符）。` });
    } catch {
      setExported(s);
      setMsg({ tone: 'bad', text: '浏览器不让直接复制。下面的框里是跨局存档字符串，请全选后手动复制。' });
    }
  };

  const check = () => {
    const t = text.trim();
    if (!t) { setMsg({ tone: 'bad', text: '先把跨局存档字符串粘贴进来。' }); return; }
    const r = ms.parseImport(t);
    if (!r.ok) { setParsed(null); setMsg({ tone: 'bad', text: `读取失败：${r.error}。现在的跨局存档没有变。` }); return; }
    setParsed(r.meta);
    setMsg(null);
  };

  const confirm = () => {
    if (!parsed) return;
    ms.replace(applyImport(ms.get(), parsed));
    setParsed(null);
    setText('');
    setMsg({ tone: ms.saveError() ? 'bad' : 'ok', text: ms.saveError() ?? '跨局存档已替换（每道题第一次的作答与本机已有的合并，本机已有的不被覆盖）。' });
  };

  return (
    <div class="meta-transfer">
      <p class="fineprint">跨局存档（洞见、解锁、历次世界线、每道题第一次的作答）和局内存档分开放，清局内存档不会清它。换设备时导出、再导入。</p>
      {ms.loadError() && <p class="action-error" role="alert">跨局存档读不了（{ms.loadError()}），现在从空白开始；下一次写入会覆盖它。</p>}
      <button type="button" class="btn btn--secondary btn--sm" onClick={doExport}>导出跨局存档字符串</button>
      {exported && (
        <textarea class="field__input save-text" readOnly rows={3} value={exported} aria-label="跨局存档字符串"
          onFocus={(e) => (e.currentTarget as HTMLTextAreaElement).select()} />
      )}
      <textarea class="field__input save-text" rows={3} value={text} placeholder="在这里粘贴跨局存档字符串（EMSMETA1. 开头）" aria-label="要导入的跨局存档字符串"
        onInput={(e) => { setText((e.currentTarget as HTMLTextAreaElement).value); setParsed(null); setMsg(null); }} />
      {!parsed ? (
        <button type="button" class="btn btn--secondary btn--sm" onClick={check}>读取并校验</button>
      ) : (
        <>
          <MetaImportPreview next={parsed} cur={ms.get()} />
          <div class="confirm__btns">
            <button type="button" class="btn btn--danger btn--sm" onClick={confirm}>确认替换跨局存档</button>
            <button type="button" class="btn btn--secondary btn--sm" onClick={() => setParsed(null)}>取消</button>
          </div>
        </>
      )}
      {msg && <p class={msg.tone === 'ok' ? 'menu-msg' : 'action-error'} role={msg.tone === 'bad' ? 'alert' : 'status'}>{msg.text}</p>}
    </div>
  );
}
