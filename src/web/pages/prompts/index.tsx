import { Route, Routes } from 'react-router-dom';
import type { Page } from '../../pages';
import { NotFound } from '../../ui';
import { Editor } from './editor';
import { Library } from './library';
import { PreprocessingPage } from './preprocessing';
import { SnippetsPage } from './snippets';

function Prompts() {
  return (
    <Routes>
      <Route index element={<Library />} />
      <Route path=":id" element={<Editor />} />
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}

export const promptPages: Page[] = [
  { path: '/prompts', route: '/prompts/*', label: 'Prompts', component: Prompts },
  { path: '/snippets', label: 'Snippets', component: SnippetsPage },
  { path: '/preprocessing', label: 'Preprocessing', component: PreprocessingPage },
];
