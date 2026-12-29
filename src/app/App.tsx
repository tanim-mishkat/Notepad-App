import { LucideProvider } from 'lucide-react';
import { lazy, Suspense, useEffect } from 'react';
import { Redirect, Route, Router, Switch, useLocation } from 'wouter';
import ItemSheet from '../files/ItemSheet';
import { closeSheet } from '../files/sheetStore';
import { useFileDropGuard } from '../files/useFileDrop';
import { COLUMN } from '../ui/column';
import ErrorBoundary from '../ui/ErrorBoundary';
import { aroundNav } from '../ui/navigation';
import Toaster from '../ui/Toaster';
import Home from './Home';
import { isWorkKind } from './kinds';
import Nav from './Nav';
import { useAndroidBack } from './useAndroidBack';

const KindScreen = lazy(() => import('./KindScreen'));
const FilesScreen = lazy(() => import('../files/FilesScreen'));
const TrashScreen = lazy(() => import('../files/TrashScreen'));
const Search = lazy(() => import('./Search'));
const Settings = lazy(() => import('./Settings'));
const ItemScreen = lazy(() => import('./ItemScreen'));

function Shell() {
  const [location] = useLocation();
  const onItem = location.startsWith('/open/');
  useAndroidBack();
  useFileDropGuard();

  // Back and forward must not leave a sheet over another screen.
  useEffect(() => closeSheet(), [location]);

  return (
    <div
      className={`flex min-h-dvh ${onItem ? '' : '[--tabbar:calc(3.5rem+env(safe-area-inset-bottom))] md:[--tabbar:0px]'}`}
    >
      <Nav hiddenOnPhone={onItem} />
      <main className="min-w-0 flex-1 pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]">
        {/* An open item lays itself out: a PDF's pages may use the whole width. */}
        <div className={onItem ? '' : `${COLUMN} pb-(--tabbar)`}>
          <ErrorBoundary resetKey={location}>
            <Suspense fallback={<div className="min-h-dvh bg-bg" />}>
              <Switch>
                <Route path="/" component={Home} />
                <Route path="/k/:kind">
                  {({ kind }) =>
                    isWorkKind(kind) ? (
                      <KindScreen key={kind} kind={kind} />
                    ) : (
                      <Redirect to="/" replace />
                    )
                  }
                </Route>
                <Route path="/files">
                  <FilesScreen key="root" />
                </Route>
                <Route path="/files/:folderId">
                  {({ folderId }) => <FilesScreen key={folderId} folderId={folderId} />}
                </Route>
                <Route path="/trash" component={TrashScreen} />
                <Route path="/search" component={Search} />
                <Route path="/settings" component={Settings} />
                <Route path="/open/:id">{({ id }) => <ItemScreen key={id} id={id} />}</Route>
                <Route>
                  <Redirect to="/" replace />
                </Route>
              </Switch>
            </Suspense>
          </ErrorBoundary>
        </div>
      </main>
      <ItemSheet />
      <ErrorBoundary resetKey={location} fallback={null}>
        <Toaster />
      </ErrorBoundary>
    </div>
  );
}

export default function App() {
  return (
    <LucideProvider strokeWidth={1.75}>
      <Router aroundNav={aroundNav}>
        <Shell />
      </Router>
    </LucideProvider>
  );
}
