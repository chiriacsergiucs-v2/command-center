import { Route, Routes } from 'react-router-dom';
import type { Page } from '../../pages';
import { CollectionPage } from './CollectionPage';
import { ListPage } from './ListPage';
import { SettingsPage } from './SettingsPage';
import './collections.css';

function Collections() {
  return (
    <Routes>
      <Route index element={<ListPage />} />
      <Route path=":slug" element={<CollectionPage />} />
      <Route path=":slug/settings" element={<SettingsPage />} />
      <Route path="*" element={<p>Page not found.</p>} />
    </Routes>
  );
}

export const collectionPages: Page[] = [{ path: '/collections', route: '/collections/*', label: 'Collections', component: Collections }];
