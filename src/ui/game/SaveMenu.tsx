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
  if (ms === null) return '还没有保存过';
  const sec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (sec < 5) return '刚刚保存';
  if (sec < 120) return `${sec} 秒前保存`;
  return `${Math.round(sec / 60)} 分钟前保存`;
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
    setMsg(r.ok ? { tone: 'ok', text: '已保存到本机浏览器。' } : { tone: 'bad', text: r.error });
  };

  const doExport = async () => {
    const s = saves.exportCurrent();
    if (!s) { setMsg({ tone: 'bad', text: '没有进行中的游戏。' }); return; }
    try {
      await navigator.clipboard.writeText(s);
      setExported(null);
      setMsg({ tone: 'ok', text: `存档字符串已复制（${formatCount(s.length)} 个字符）。粘贴到别处保管，需要时在“导入”里读回。` });
    } catch {
      setExported(s);
      setMsg({ tone: 'bad', text: '浏览器不让直接复制。下面的框里是存档字符串，请全选后手动复制。' });
    }
  };

  const doImport = () => {
    const text = importText.trim();
    if (!text) { setImportErr('先把存档字符串粘贴进来。'); return; }
    const err = adoptLoad(saves.importString(text));
    if (err) { setImportErr(`读取失败：${err}。当前的局没有变。`); return; }
    saves.saveNow();
    setImportText('');
    setImportErr(null);
    onClose();
  };

  const loadCheckpoint = (year: number) => {
    const err = adoptLoad(saves.loadCheckpoint(year));
    if (err) { setMsg({ tone: 'bad', text: `读回 ${year} 年失败：${err}。当前的局没有变。` }); return; }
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
    <Sheet open={open} title="菜单" onClose={onClose}>
      <section class="menu-sec" aria-labelledby="menu-save">
        <h3 class="menu-sec__title" id="menu-save">存档</h3>
        <p class="fineprint">每 10 秒自动保存到这台设备的浏览器里，切到后台时也会存一次。{savedAgo(saves.savedAt())}。{meta ? `本局种子 ${meta.seed}。` : ''}</p>
        <div class="row-wrap">
          <button type="button" class="btn btn--primary btn--sm" onClick={saveNow} disabled={!state}>立即保存</button>
          <button type="button" class="btn btn--secondary btn--sm" onClick={doExport} disabled={!state}>导出存档字符串</button>
        </div>
        {msg && <p class={msg.tone === 'ok' ? 'menu-msg' : 'action-error'} role={msg.tone === 'bad' ? 'alert' : 'status'}>{msg.text}</p>}
        {exported && (
          <textarea class="field__input save-text" readOnly rows={4} value={exported} aria-label="存档字符串"
            onFocus={(e) => (e.currentTarget as HTMLTextAreaElement).select()} />
        )}
      </section>

      <section class="menu-sec" aria-labelledby="menu-import">
        <h3 class="menu-sec__title" id="menu-import">导入存档</h3>
        <p class="fineprint">粘贴之前导出的字符串。读取成功后替换当前的局；读取失败时当前的局不变。</p>
        <textarea class="field__input save-text" rows={3} value={importText} placeholder="在这里粘贴存档字符串" aria-label="要导入的存档字符串"
          onInput={(e) => { setImportText((e.currentTarget as HTMLTextAreaElement).value); setImportErr(null); }} />
        <button type="button" class="btn btn--secondary btn--sm" onClick={doImport}>读取并替换当前局</button>
        {importErr && <p class="action-error" role="alert">{importErr}</p>}
      </section>

      <section class="menu-sec" aria-labelledby="menu-cp">
        <h3 class="menu-sec__title" id="menu-cp">年度检查点</h3>
        <p class="fineprint">每个日历年第一次自动保存时留一份，最多留 12 年。读回会覆盖当前进度。</p>
        {checkpoints.length === 0 ? <p class="fineprint">还没有检查点。</p> : (
          <ul class="checkpoints">
            {checkpoints.map((c) => (
              <li class="checkpoint">
                <span class="num">{c.year} 年</span>
                <button type="button" class={`btn btn--sm ${armed === `cp${c.year}` ? 'btn--danger' : 'btn--secondary'}`}
                  onClick={() => ask(`cp${c.year}`, () => loadCheckpoint(c.year))}>
                  {armed === `cp${c.year}` ? '再点一次，读回' : '读回这一年'}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section class="menu-sec" aria-labelledby="menu-meta">
        <h3 class="menu-sec__title" id="menu-meta">跨局存档</h3>
        <p class="fineprint">{metaSave.runs.length} 局揭晓记录 · 洞见余额 {insightBalance(metaSave)} 点{metaSave.unlocks.speed64 ? ' · ×64 已解锁' : ''}。</p>
        {open && <RunHistory runs={metaSave.runs} max={3} />}
        {open && <MetaTransfer />}
      </section>

      <section class="menu-sec" aria-labelledby="menu-end">
        <h3 class="menu-sec__title" id="menu-end">放弃这一局</h3>
        <p class="fineprint">删除当前存档和所有检查点，回到开局页。不能撤销。</p>
        <button type="button" class={`btn btn--sm ${armed === 'abandon' ? 'btn--danger' : 'btn--secondary'}`} disabled={!state}
          onClick={() => ask('abandon', abandon)}>
          {armed === 'abandon' ? '再点一次，删除存档' : '放弃这一局'}
        </button>
      </section>
    </Sheet>
  );
}
