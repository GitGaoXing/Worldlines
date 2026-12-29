// SaveMenu.tsx — 菜单（状态栏右上角打开）：立即保存、导出、导入、年度检查点、放弃这一局。
// 所有会换掉当前局的操作都先校验存档（session.adoptLoad），失败时现有的局不动；覆盖进度的操作要二次确认。

import { useEffect, useState } from 'preact/hooks';
import { Sheet } from '../components/Sheet';
import { formatCount } from '../format';
import { adoptLoad, gameStore, saves, useGame, useGameMeta } from './session';
import { selectMeta } from '../../sim/selectors';
import { MetaTransfer, RunHistory } from '../meta/MetaPanel';
import { useMeta } from '../meta/metaSession';
import { insightBalance } from '../meta/runMeta';
import { t as tr } from '../i18n/lang';
import { tx } from '../i18n/simText';

/** 二次确认按钮保持「再点一次确认」状态的毫秒数。 */
const CONFIRM_MS = 4000;

type Msg = { tone: 'ok' | 'bad'; text: string } | null;

function useConfirm(): [string | null, (key: string, run: () => void) => void] {
  const [armed, setArmed] = useState<string | null>(null);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(null), CONFIRM_MS);
    return () => clearTimeout(t);
  }, [armed]);
  const ask = (key: string, run: () => void) => {
    if (armed === key) { setArmed(null); run(); } else setArmed(key);
  };
  return [armed, ask];
}

function savedAgo(ms: number | null): string {
  if (ms === null) return tr('还没有保存过', 'Not saved yet');
  const sec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (sec < 5) return tr('刚刚保存', 'Just saved');
  if (sec < 120) return tr(`${sec} 秒前保存`, `Saved ${sec} seconds ago`);
  return tr(`${Math.round(sec / 60)} 分钟前保存`, `Saved ${Math.round(sec / 60)} minutes ago`);
}

export function SaveMenu({ open, onClose }: { open: boolean; onClose: () => void }) {
  useGameMeta();
  const [msg, setMsg] = useState<Msg>(null);
  const [exported, setExported] = useState<string | null>(null);
  const [importText, setImportText] = useState('');
  const [importErr, setImportErr] = useState<string | null>(null);
  const [armed, ask] = useConfirm();
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!open) { setMsg(null); setExported(null); setImportErr(null); return; }
    setTick((x) => x + 1); // 打开时刷新「几秒前保存」和检查点列表
  }, [open]);

  const state = gameStore.state;
  const meta = useGame(selectMeta);
  const metaSave = useMeta();
  const checkpoints = open ? saves.listCheckpoints() : [];

  const saveNow = () => {
    const r = saves.saveNow();
    setMsg(r.ok ? { tone: 'ok', text: tr('已保存到本机浏览器。', 'Saved in this browser.') } : { tone: 'bad', text: tx(r.error) });
  };

  const doExport = async () => {
    const s = saves.exportCurrent();
    if (!s) { setMsg({ tone: 'bad', text: tr('没有进行中的游戏。', 'No game in progress.') }); return; }
    try {
      await navigator.clipboard.writeText(s);
      setExported(null);
      setMsg({ tone: 'ok', text: tr(`存档字符串已复制（${formatCount(s.length)} 个字符）。粘贴到别处保管，需要时在“导入”里读回。`, `Save string copied (${formatCount(s.length)} characters). Keep it somewhere safe and load it under “Import” when you need it.`) });
    } catch {
      setExported(s);
      setMsg({ tone: 'bad', text: tr('浏览器不让直接复制。下面的框里是存档字符串，请全选后手动复制。', 'The browser does not allow copying directly. The save string is in the box below; select all and copy it by hand.') });
    }
  };

  const doImport = () => {
    const text = importText.trim();
    if (!text) { setImportErr(tr('先把存档字符串粘贴进来。', 'Paste a save string first.')); return; }
    const err = adoptLoad(saves.importString(text));
    if (err) { setImportErr(tr(`读取失败：${tx(err)}。当前的局没有变。`, `Could not load: ${tx(err)}. The current run is unchanged.`)); return; }
    saves.saveNow();
    setImportText('');
    setImportErr(null);
    onClose();
  };

  const loadCheckpoint = (year: number) => {
    const err = adoptLoad(saves.loadCheckpoint(year));
    if (err) { setMsg({ tone: 'bad', text: tr(`读回 ${year} 年失败：${tx(err)}。当前的局没有变。`, `Could not go back to ${year}: ${tx(err)}. The current run is unchanged.`) }); return; }
    saves.saveNow();
    onClose();
  };

  const abandon = () => {
    saves.stopAutosave();
    saves.clear();
    gameStore.clear();
    onClose();
  };

  return (
    <Sheet open={open} title={tr('菜单', 'Menu')} onClose={onClose}>
      <section class="menu-sec" aria-labelledby="menu-save">
        <h3 class="menu-sec__title" id="menu-save">{tr('存档', 'Saves')}</h3>
        <p class="fineprint">{tr(<>每 10 秒自动保存到这台设备的浏览器里，切到后台时也会存一次。{savedAgo(saves.savedAt())}。{meta ? tr(`本局种子 ${meta.seed}。`, `Seed of this run: ${meta.seed}.`) : ''}</>, <>Saved every 10 seconds in this device’s browser, and again when you switch away. {savedAgo(saves.savedAt())}. {meta ? tr(`本局种子 ${meta.seed}。`, `Seed of this run: ${meta.seed}.`) : ''}</>)}</p>
        <div class="row-wrap">
          <button type="button" class="btn btn--primary btn--sm" onClick={saveNow} disabled={!state}>{tr('立即保存', 'Save now')}</button>
          <button type="button" class="btn btn--secondary btn--sm" onClick={doExport} disabled={!state}>{tr('导出存档字符串', 'Export save string')}</button>
        </div>
        {msg && <p class={msg.tone === 'ok' ? 'menu-msg' : 'action-error'} role={msg.tone === 'bad' ? 'alert' : 'status'}>{msg.text}</p>}
        {exported && (
          <textarea class="field__input save-text" readOnly rows={4} value={exported} aria-label={tr('存档字符串', 'Save string')}
            onFocus={(e) => (e.currentTarget as HTMLTextAreaElement).select()} />
        )}
      </section>

      <section class="menu-sec" aria-labelledby="menu-import">
        <h3 class="menu-sec__title" id="menu-import">{tr('导入存档', 'Import a save')}</h3>
        <p class="fineprint">{tr('粘贴之前导出的字符串。读取成功后替换当前的局；读取失败时当前的局不变。', 'Paste a string you exported earlier. If it loads, it replaces the current run; if not, the current run stays as it is.')}</p>
        <textarea class="field__input save-text" rows={3} value={importText} placeholder={tr('在这里粘贴存档字符串', 'Paste the save string here')} aria-label={tr('要导入的存档字符串', 'Save string to import')}
          onInput={(e) => { setImportText((e.currentTarget as HTMLTextAreaElement).value); setImportErr(null); }} />
        <button type="button" class="btn btn--secondary btn--sm" onClick={doImport}>{tr('读取并替换当前局', 'Load and replace the current run')}</button>
        {importErr && <p class="action-error" role="alert">{importErr}</p>}
      </section>

      <section class="menu-sec" aria-labelledby="menu-cp">
        <h3 class="menu-sec__title" id="menu-cp">{tr('年度检查点', 'Yearly checkpoints')}</h3>
        <p class="fineprint">{tr('每个日历年第一次自动保存时留一份，最多留 12 年。读回会覆盖当前进度。', 'One is kept at the first autosave of each calendar year, for up to 12 years. Going back overwrites current progress.')}</p>
        {checkpoints.length === 0 ? <p class="fineprint">{tr('还没有检查点。', 'No checkpoints yet.')}</p> : (
          <ul class="checkpoints">
            {checkpoints.map((c) => (
              <li class="checkpoint">
                <span class="num">{tr(<>{c.year} 年</>, <>{c.year}</>)}</span>
                <button type="button" class={`btn btn--sm ${armed === `cp${c.year}` ? 'btn--danger' : 'btn--secondary'}`}
                  onClick={() => ask(`cp${c.year}`, () => loadCheckpoint(c.year))}>
                  {armed === `cp${c.year}` ? tr('再点一次，读回', 'Tap again to go back') : tr('读回这一年', 'Go back to this year')}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section class="menu-sec" aria-labelledby="menu-meta">
        <h3 class="menu-sec__title" id="menu-meta">{tr('跨局存档', 'Cross-run save')}</h3>
        <p class="fineprint">{tr(<>{metaSave.runs.length} 局揭晓记录 · 洞见余额 {insightBalance(metaSave)} 点{metaSave.unlocks.speed64 ? tr(' · ×64 已解锁', ' · ×64 unlocked') : ''}。</>, <>{metaSave.runs.length} revealed runs · insight balance {insightBalance(metaSave)}{metaSave.unlocks.speed64 ? tr(' · ×64 已解锁', ' · ×64 unlocked') : ''}.</>)}</p>
        {open && <RunHistory runs={metaSave.runs} max={3} />}
        {open && <MetaTransfer />}
      </section>

      <section class="menu-sec" aria-labelledby="menu-end">
        <h3 class="menu-sec__title" id="menu-end">{tr('放弃这一局', 'Abandon this run')}</h3>
        <p class="fineprint">{tr('删除当前存档和所有检查点，回到开局页。不能撤销。', 'Deletes the current save and all checkpoints and returns to the start page. This cannot be undone.')}</p>
        <button type="button" class={`btn btn--sm ${armed === 'abandon' ? 'btn--danger' : 'btn--secondary'}`} disabled={!state}
          onClick={() => ask('abandon', abandon)}>
          {armed === 'abandon' ? tr('再点一次，删除存档', 'Tap again to delete the save') : tr('放弃这一局', 'Abandon this run')}
        </button>
      </section>
    </Sheet>
  );
}
