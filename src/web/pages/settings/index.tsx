import type { Page } from '../../pages';
import '../sessions/sessions.css';
import { Account } from './Account';
import { Anthropic } from './Anthropic';
import { AuditLog } from './AuditLog';
import { Data } from './Data';
import { Failures, RefusedPushes } from './Failures';
import { PublishFields } from './PublishFields';
import { Tokens } from './Tokens';

const SECTIONS = [
  ['anthropic', 'Anthropic'],
  ['tokens', 'Ingestion tokens'],
  ['publish-fields', 'Publish fields'],
  ['failures', 'Processing failures'],
  ['refused', 'Refused pushes'],
  ['data', 'Data'],
  ['audit', 'Audit log'],
  ['account', 'Account'],
] as const;

function Settings() {
  return (
    <div className="stack">
      <h1>Settings</h1>
      {/* biome-ignore lint/a11y/useSemanticElements: the global nav element styles (sidebar, fixed bottom bar) would break this list */}
      <div className="toolbar" role="navigation" aria-label="Settings sections">
        {SECTIONS.map(([id, title]) => (
          <a key={id} className="button" href={`#${id}-heading`}>
            {title}
          </a>
        ))}
      </div>
      <Anthropic />
      <Tokens />
      <PublishFields />
      <Failures />
      <RefusedPushes />
      <Data />
      <AuditLog />
      <Account />
    </div>
  );
}

export const settingsPages: Page[] = [{ path: '/settings', label: 'Settings', component: Settings }];
