import { Route, Routes } from 'react-router-dom';
import type { Page } from '../../pages';
import { EditorPage } from './EditorPage';
import { ListPage } from './ListPage';
import '../collections/collections.css';
import { NotFound } from '../../ui';
import './rules.css';

function Rules() {
  return (
    <Routes>
      <Route index element={<ListPage />} />
      <Route path="new" element={<EditorPage />} />
      <Route path=":id" element={<EditorPage />} />
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}

export const rulePages: Page[] = [{ path: '/rules', route: '/rules/*', label: 'Rules', component: Rules }];
