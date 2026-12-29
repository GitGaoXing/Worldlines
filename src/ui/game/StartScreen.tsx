// StartScreen.tsx — 没有进行中的局时显示：这局是什么、新开一局（种子可选）、有存档时「继续」、导入存档字符串。
// （M5 H5b）开局前选预案与仪器（经 sim/meta.validateLoadout 校验；没解锁的标价、可用洞见买），局 id 与第几局由 session.startNewRun 生成；
// 跨局存档（历次世界线、导出导入）在页尾。

import { useMemo, useState } from 'preact/hooks';
import { Disclosure } from '../components/Basics';
import { formatPower } from '../format';
import { OFFLINE_MAX_DAYS, OFFLINE_MIN_MS, PHASE1_ORBITAL_COMPUTE_W, PHASE1_ORBITAL_REFUELS, PHASE1_SHIP_REFLIGHTS, SPEED_MULTIPLIER_META } from '../../data/balance';
import { isoGameDate } from '../../sim/calendar';
import type { CatalogId } from '../../sim/meta';
import { adoptLoad, randomSeed, resumeWithOffline, saves, startNewRun } from './session';
import { metaSession, useMeta } from '../meta/metaSession';
import { assembleLoadout, EMPTY_CHOICE, insightBalance, nextRunIndex, toggleChoice, type LoadoutChoice } from '../meta/runMeta';
import { catalogName } from '../meta/catalog';
import { LoadoutPicker, MetaTransfer, RunHistory } from '../meta/MetaPanel';
import { t as tr } from '../i18n/lang';
import { tx } from '../i18n/simText';

/** 种子输入的上限（2^31 − 1，与 randomSeed 的范围一致）。 */
const SEED_MAX = 2_147_483_647;

export function StartScreen() {
  const [seedText, setSeedText] = useState('');
  const [seedErr, setSeedErr] = useState<string | null>(null);
  const [confirmNew, setConfirmNew] = useState(false);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [importText, setImportText] = useState('');
  const [importErr, setImportErr] = useState<string | null>(null);
  const meta = useMeta();
  const [choice, setChoice] = useState<LoadoutChoice>(EMPTY_CHOICE);
  const [loadoutErrs, setLoadoutErrs] = useState<string[]>([]);
  const [buyErr, setBuyErr] = useState<string | null>(null);
  const toggle = (id: Parameters<typeof toggleChoice>[1]) => { setChoice((c) => toggleChoice(c, id)); setLoadoutErrs([]); };
  const buy = (id: CatalogId) => {
    setBuyErr(metaSession().buy(id) ? metaSession().saveError() : tr('洞见不够，或者已经解锁过了。', 'Not enough insight, or already unlocked.'));
  };
  // 预案与仪器一节总是折起来（展开后 7 项、每项两三行，390×844 下会把「开局」按钮挤出首屏）；摘要写已选的几项，校验没过时自动展开
  const nothingYet = meta.runs.length === 0 && insightBalance(meta) === 0 && meta.unlocks.presets.length === 0 && meta.unlocks.instruments.length === 0;
  const picked = [...choice.presets, ...choice.instruments].map(catalogName);
  const loadoutSummary = nothingYet
    ? tr('预案与仪器（揭晓一局后用洞见解锁）', 'Playbooks and instruments (unlock with insight after revealing a run)')
    : tr(`第 ${nextRunIndex(meta)} 局的准备：${picked.length > 0 ? picked.join(tr('、', ', ')) : tr('不带预案与仪器', 'no playbooks or instruments')} · 洞见 ${insightBalance(meta)} 点`, `Preparing run ${nextRunIndex(meta)}: ${picked.length > 0 ? picked.join(tr('、', ', ')) : tr('不带预案与仪器', 'no playbooks or instruments')} · insight ${insightBalance(meta)}`);

  // 只看一眼有没有可继续的存档（真正读档在点「继续」时）
  const savedInfo = useMemo(() => {
    const r = saves.loadCurrent();
    if (r.ok) return { saved: { day: r.state.day, savedAt: saves.savedAt() }, unusable: null as string | null };
    // 有存档但读不了（比如开发版的旧存档）：说明原因，不给「继续」。没有存档时错误是“没有存档”，不提示
    return { saved: null, unusable: r.error === '没有存档' ? null : r.error };
  }, []);
  const saved = savedInfo.saved;

  const start = () => {
    const t = seedText.trim();
    let seed: number;
    if (t === '') seed = randomSeed();
    else {
      const n = Number(t);
      if (!Number.isInteger(n) || n < 0 || n > SEED_MAX) { setSeedErr(tr(`种子要是 0 到 ${SEED_MAX} 之间的整数，或者留空。`, `The seed must be a whole number from 0 to ${SEED_MAX}, or left empty.`)); return; }
      seed = n;
    }
    // 预案与仪器经 sim/meta.validateLoadout 对照跨局存档的解锁状态校验，不过就不开局
    const { loadout, errors } = assembleLoadout(meta, choice);
    if (loadout === null) { setLoadoutErrs(errors); return; }
    if (saved && !confirmNew) { setConfirmNew(true); return; }
    startNewRun(seed, loadout);   // 清旧局存档与检查点、生成局 id、第几局、开局后立刻存一次
  };

  const resume = () => {
    // 按存档时间到现在的时间差离线推进（不足阈值不推进），有推进时进游戏后弹离线报告
    const err = resumeWithOffline();
    setLoadErr(err ? tr(`读档失败：${tx(err)}`, `Could not load the save: ${tx(err)}`) : null);
  };

  const doImport = () => {
    const text = importText.trim();
    if (!text) { setImportErr(tr('先把存档字符串粘贴进来。', 'Paste a save string first.')); return; }
    const err = adoptLoad(saves.importString(text));
    if (err) { setImportErr(tr(`读取失败：${tx(err)}`, `Could not load: ${tx(err)}`)); return; }
    saves.saveNow();
  };

  return (
    <div class="start">
      <div class="start__inner">
        <p class="eyebrow">{tr('游戏 · 阶段一：地球', 'Game · Phase one: Earth')}</p>
        <h1 class="page-title">{tr('2027 年 1 月 1 日，你接手这几家公司', 'January 1, 2027: you take over these companies')}</h1>
        <p class="lead">{tr('SpaceX（含 Starlink 和 Grok）、Tesla、Neuralink、The Boring Company，家底取自公开数据，每个数都有日期和来源。日历一天天往前走，你决定钱花在哪、项目何时开工、对外承诺什么日期。', 'SpaceX (with Starlink and Grok), Tesla, Neuralink and The Boring Company. Their starting positions come from public data, and every number has a date and a source. The calendar moves day by day, and you decide where money goes, when projects start and which dates you promise in public.')}</p>
        <p class="body-text">{tr('AI 起飞有多快、对手进展如何，是开局时从先验里抽出的一条隐藏世界线，你只能从各种读数里判断。项目的公开工期是乐观估计，真实工期要乘一个看不见的拖期系数。', 'How fast AI takes off and how rivals do is one hidden world line drawn from the priors at the start; you can only judge it from the readings. Public project durations are optimistic estimates, and the true ones are multiplied by a delay factor you cannot see.')}</p>
        <div class="start__goal">
          <h2 class="start__goal-title">{tr('阶段一的门槛', 'Phase one thresholds')}</h2>
          <ul class="plain-list">
            <li>{tr(<>同一艘 Starship 复飞 {PHASE1_SHIP_REFLIGHTS} 次</>, <>Fly the same Starship again {PHASE1_SHIP_REFLIGHTS} times</>)}</li>
            <li>{tr(<>完成 {PHASE1_ORBITAL_REFUELS} 次在轨加注</>, <>Complete {PHASE1_ORBITAL_REFUELS} orbital refuelings</>)}</li>
            <li>{tr(<>在轨算力达到 {formatPower(PHASE1_ORBITAL_COMPUTE_W)}</>, <>Reach {formatPower(PHASE1_ORBITAL_COMPUTE_W)} of compute in orbit</>)}</li>
          </ul>
        </div>
        <p class="fineprint">{tr(<>基础流速是 1 分钟过 1 个月，可以暂停或切到 ×4、×16{meta.unlocks.speed64 ? tr(`，也可以切到 ×${SPEED_MULTIPLIER_META}（已解锁）`, `, and also ×${SPEED_MULTIPLIER_META} (unlocked)`) : ''}。遇到需要你拍板的事，时间自动停住。</>, <>At base speed one minute is one month. You can pause or switch to ×4 or ×16{meta.unlocks.speed64 ? tr(`，也可以切到 ×${SPEED_MULTIPLIER_META}（已解锁）`, `, and also ×${SPEED_MULTIPLIER_META} (unlocked)`) : ''}. When something needs your ruling, time stops by itself.</>)}</p>

        <Disclosure summary={loadoutSummary} defaultOpen={loadoutErrs.length > 0}>
          <LoadoutPicker meta={meta} choice={choice} onToggle={toggle} onBuy={buy} errors={loadoutErrs} />
          {buyErr && <p class="action-error" role="alert">{buyErr}</p>}
        </Disclosure>
        {loadoutErrs.length > 0 && <p class="action-error" role="alert">{tr('预案与仪器没通过校验，原因见上面展开的一节。', 'The playbooks and instruments did not pass the check; the reason is in the section expanded above.')}</p>}

        <div class="start__actions">
          {saved && (
            <div class="start__resume">
              <button type="button" class="btn btn--primary" onClick={resume}>{tr(<>继续（{isoGameDate(saved.day)}）</>, <>Continue ({isoGameDate(saved.day)})</>)}</button>
              {loadErr && <p class="action-error" role="alert">{loadErr}</p>}
              <p class="fineprint">{tr(<>离开超过 {Math.round(OFFLINE_MIN_MS / 60_000)} 分钟再回来，会按 ×1 流速补推进（最多 {OFFLINE_MAX_DAYS} 个游戏日），遇到要你拍板的事就停下，并给你一份离线报告。</>, <>If you come back after more than {Math.round(OFFLINE_MIN_MS / 60_000)} minutes, the game catches up at ×1 (at most {OFFLINE_MAX_DAYS} game days), stops at anything that needs your ruling, and gives you an offline report.</>)}</p>
            </div>
          )}
          {!saved && savedInfo.unusable && <p class="action-error" role="alert">{tr(<>现有存档读不了：{tx(savedInfo.unusable)}</>, <>The existing save cannot be read: {tx(savedInfo.unusable)}</>)}</p>}
          <label class="field">
            <span class="field__label">{tr('种子（可不填，留空就随机抽一条世界线）', 'Seed (optional; empty draws a random world line)')}</span>
            <input class="field__input num" inputMode="numeric" value={seedText} placeholder={tr('随机', 'Random')}
              onInput={(e) => { setSeedText((e.currentTarget as HTMLInputElement).value); setSeedErr(null); setConfirmNew(false); }} />
          </label>
          {seedErr && <p class="action-error" role="alert">{seedErr}</p>}
          <button type="button" class={`btn ${saved ? (confirmNew ? 'btn--danger' : 'btn--secondary') : 'btn--primary'}`} onClick={start}>
            {confirmNew ? tr('再点一次：覆盖现有存档，新开一局', 'Tap again: overwrite the existing save and start a new run') : tr('新开一局', 'New run')}
          </button>
          {confirmNew && <p class="fineprint">{tr('现有存档和它的年度检查点都会被删除。', 'The existing save and its yearly checkpoints will be deleted.')}</p>}
        </div>

        <Disclosure summary={tr('导入存档字符串', 'Import a save string')}>
          <textarea class="field__input save-text" rows={3} value={importText} placeholder={tr('在这里粘贴存档字符串', 'Paste the save string here')} aria-label={tr('要导入的存档字符串', 'Save string to import')}
            onInput={(e) => { setImportText((e.currentTarget as HTMLTextAreaElement).value); setImportErr(null); }} />
          <button type="button" class="btn btn--secondary btn--sm" onClick={doImport}>{tr('读取', 'Load')}</button>
          {importErr && <p class="action-error" role="alert">{importErr}</p>}
        </Disclosure>

        <Disclosure summary={tr(`跨局存档（${meta.runs.length} 局揭晓记录 · 洞见 ${insightBalance(meta)} 点）`, `Cross-run save (${meta.runs.length} revealed runs · insight ${insightBalance(meta)})`)}>
          <RunHistory runs={meta.runs} />
          <MetaTransfer />
        </Disclosure>
      </div>
    </div>
  );
}
