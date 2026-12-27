import type { ComponentType } from 'react';
import { collectionPages } from './pages/collections';
import { promptPages } from './pages/prompts';
import { rulePages } from './pages/rules';
import { sessionPages } from './pages/sessions';
import { settingsPages } from './pages/settings';

export interface Page {
  path: string;
  route?: string;
  label: string;
  component: ComponentType;
}

export const pages: Page[] = [
  { path: '/', label: 'Dashboard', component: () => <h1>Dashboard</h1> },
  ...sessionPages,
  ...collectionPages,
  ...rulePages,
  ...promptPages,
  ...settingsPages,
];
