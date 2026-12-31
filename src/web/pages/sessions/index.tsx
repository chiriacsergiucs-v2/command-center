import { Route, Routes } from 'react-router-dom';
import type { Page } from '../../pages';
import { SessionDetail } from './SessionDetail';
import { SessionImport } from './SessionImport';
import { SessionList } from './SessionList';
import './sessions.css';

function Sessions() {
  return (
    <Routes>
      <Route index element={<SessionList />} />
      <Route path="import" element={<SessionImport />} />
      <Route path=":id" element={<SessionDetail />} />
      <Route path="*" element={<p>Page not found.</p>} />
    </Routes>
  );
}

export const sessionPages: Page[] = [{ path: '/sessions', route: '/sessions/*', label: 'Sessions', component: Sessions }];
