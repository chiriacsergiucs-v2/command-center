import type { ComponentType } from 'react';
import { collectionPages } from './pages/collections';
import { dashboardPages } from './pages/dashboard';
import { executionPages } from './pages/execution';
import { insightPages } from './pages/insights';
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
  ...dashboardPages,
  ...sessionPages,
  ...collectionPages,
  ...rulePages,
  ...insightPages,
  ...executionPages,
  ...promptPages,
  ...settingsPages,
];
