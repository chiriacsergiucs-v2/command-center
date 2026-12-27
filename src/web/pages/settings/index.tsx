import type { Page } from '../../pages';
import '../sessions/sessions.css';
import { Failures } from './Failures';
import { Tokens } from './Tokens';

function Settings() {
  return (
    <div className="stack">
      <h1>Settings</h1>
      <Tokens />
      <Failures />
    </div>
  );
}

export const settingsPages: Page[] = [{ path: '/settings', label: 'Settings', component: Settings }];
