import { render } from 'preact';
import { App } from './ui/App';
import { migrateStorageKeys } from './save/migrateStorageKeys';
import { initLang } from './ui/i18n/lang';
import './ui/styles/tokens.css';
import './ui/styles/base.css';
import './ui/styles/components.css';
import './ui/styles/charts.css';
import './ui/styles/pages.css';
import './ui/styles/game.css';
import './ui/styles/deepspace.css';
import './ui/styles/meta.css';

// 旧名 ems.* 的浏览器存储键迁到 wl.*：必须在任何代码读存储之前跑一次。
migrateStorageKeys();

// 界面语言：手工选过的优先，否则看浏览器语言。
initLang();

const root = document.getElementById('app');
if (root) {
  render(<App />, root);
}
