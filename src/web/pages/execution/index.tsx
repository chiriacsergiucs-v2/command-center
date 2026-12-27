import { Route, Routes } from 'react-router-dom';
import type { Page } from '../../pages';
import { ExecutionDetail } from './detail';
import { PostprocessingPage } from './postprocessing';
import { RunPage } from './run';

function Execution() {
  return (
    <Routes>
      <Route index element={<RunPage />} />
      <Route path=":id" element={<ExecutionDetail />} />
      <Route path="*" element={<p>Page not found.</p>} />
    </Routes>
  );
}

export const executionPages: Page[] = [
  { path: '/execution', route: '/execution/*', label: 'Execution', component: Execution },
  { path: '/postprocessing', label: 'Postprocessing', component: PostprocessingPage },
];
