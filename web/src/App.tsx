import { lazy, Suspense } from 'react';
import { pageOf } from '../../shared/routes.ts';
import { Home } from './pages/Home.tsx';
import { ToastProvider } from './ui/feedback.tsx';
import { Snow } from './ui/Snow.tsx';

// The big screen and the control room are only ever opened by the host.
const Preview = lazy(() => import('./admin/Preview.tsx'));
const Stage = lazy(() => import('./stage/Stage.tsx'));
const Admin = lazy(() => import('./admin/Admin.tsx'));

export function App() {
  const page = pageOf(location.pathname);
  return (
    <ToastProvider>
      <div className="backdrop" />
      <Snow density={page === 'stage' ? 1.25 : 1} />
      <Suspense fallback={null}>{page === 'stage' ? <Stage /> : page === 'preview' ? <Preview /> : page === 'admin' ? <Admin /> : <Home />}</Suspense>
    </ToastProvider>
  );
}
