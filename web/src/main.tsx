import { render } from 'preact';
import { App } from './app';
import './index.css';
import { registerSilentPwa, requestPersistentStorage } from './pwa';

const root = document.getElementById('app');
if (root) {
  render(<App />, root);
}

void requestPersistentStorage();
registerSilentPwa();
