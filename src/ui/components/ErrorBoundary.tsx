// ErrorBoundary.tsx — 页面级的错误边界：某个组件渲染或副作用出错时，把这一页换成一张说明卡，而不是留下半截界面。
// 没有边界时，Preact 会把出错那次更新丢在半路，下一次渲染可能叠出第二份页面。
// 游戏的状态在 store 里、存档在 localStorage 里，都不受界面出错影响：刷新后在开局页点“继续”。

import { Component, type ComponentChildren } from 'preact';
import { Card } from './Basics';
import { t } from '../i18n/lang';

/** 说明卡本身（样例页也用它）。 */
export function ErrorNotice({ message, onReload }: { message: string; onReload: () => void }) {
  return (
    <div class="error-notice" role="alert">
      <Card title={t('这一页显示时出错了', 'Something went wrong while showing this page')} level={2} tone="warn">
        <p class="body-text">{t('游戏进度每 10 秒自动保存一次，不受影响。刷新页面，然后在游戏的开局页点“继续”。', 'Reload the page to run the forecast again. Your settings are saved in this browser and are not affected.')}</p>
        <p class="fineprint error-notice__detail">{t('错误信息：', 'Error message: ')}{message}</p>
        <button type="button" class="btn btn--primary" onClick={onReload}>{t('刷新页面', 'Reload')}</button>
      </Card>
    </div>
  );
}

interface Props { children: ComponentChildren; }
interface State { message: string | null; }

export class ErrorBoundary extends Component<Props, State> {
  state: State = { message: null };

  static getDerivedStateFromError(e: unknown): State {
    return { message: e instanceof Error ? e.message : String(e) };
  }

  componentDidCatch(e: unknown): void {
    console.error(e);
  }

  render() {
    if (this.state.message !== null) {
      return <div class="page"><ErrorNotice message={this.state.message} onReload={() => window.location.reload()} /></div>;
    }
    return this.props.children;
  }
}
