import type { ComponentType } from 'react';

export interface Page {
  path: string;
  route?: string;
  label: string;
  component: ComponentType;
}

export const pages: Page[] = [{ path: '/', label: 'Dashboard', component: () => <h1>Dashboard</h1> }];
