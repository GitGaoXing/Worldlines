import { render } from 'preact';
import { App } from './ui/App';
import './ui/styles/tokens.css';
import './ui/styles/base.css';
import './ui/styles/components.css';
import './ui/styles/charts.css';
import './ui/styles/pages.css';
import './ui/styles/game.css';
import './ui/styles/deepspace.css';
import './ui/styles/meta.css';

const root = document.getElementById('app');
if (root) {
  render(<App />, root);
}
