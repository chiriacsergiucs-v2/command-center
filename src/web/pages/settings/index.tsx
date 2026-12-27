import type { Page } from '../../pages';
import '../sessions/sessions.css';
import { Account } from './Account';
import { Anthropic } from './Anthropic';
import { AuditLog } from './AuditLog';
import { Data } from './Data';
import { Failures, RefusedPushes } from './Failures';
import { Tokens } from './Tokens';

function Settings() {
  return (
    <div className="stack">
      <h1>Settings</h1>
      <Anthropic />
      <Tokens />
      <Failures />
      <RefusedPushes />
      <Data />
      <AuditLog />
      <Account />
    </div>
  );
}

export const settingsPages: Page[] = [{ path: '/settings', label: 'Settings', component: Settings }];
