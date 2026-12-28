import { create } from 'zustand';
import { flushOpenEditor } from './autosave';

/** A new version that is downloaded and waiting. It takes over on the next cold launch. */
export const useUpdate = create<{ waiting: ServiceWorker | null }>(() => ({ waiting: null }));

/** Tells the other tabs that the user asked for the update. */
let tabs: BroadcastChannel | undefined;
let requested = false;
let takenOver = false;

async function reload() {
  const id = /^\/open\/([^/]+)/.exec(location.pathname)?.[1];
  // Unsaved text is also kept as a draft, so a failed save does not block the reload.
  if (id) await flushOpenEditor(id).catch(() => {});
  window.location.reload();
}

/** Every tab reloads once the new version takes over, but only if the user asked for it. */
function update(change: { requested?: true; takenOver?: true }) {
  requested ||= !!change.requested;
  takenOver ||= !!change.takenOver;
  if (requested && takenOver) void reload();
}

export function registerServiceWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  tabs = new BroadcastChannel('app-update');
  tabs.onmessage = () => update({ requested: true });
  // The request and the takeover can arrive in either order.
  navigator.serviceWorker.addEventListener('controllerchange', () => update({ takenOver: true }), {
    once: true,
  });
  // Offline caching is an extra; the app still works if this fails.
  navigator.serviceWorker.register('/sw.js').then(watch, () => {});
}

function watch(registration: ServiceWorkerRegistration) {
  const check = () => {
    // With no controller this is a first install, not an update.
    const waiting = navigator.serviceWorker.controller ? registration.waiting : null;
    useUpdate.setState({ waiting });
  };
  const follow = (worker: ServiceWorker | null) => worker?.addEventListener('statechange', check);

  check();
  follow(registration.waiting);
  follow(registration.installing);
  registration.addEventListener('updatefound', () => follow(registration.installing));
  document.addEventListener('visibilitychange', () => {
    // Fails when offline, which is fine.
    if (document.visibilityState === 'visible') registration.update().catch(() => {});
  });
}

/** Only on request: switches to the waiting version and reloads. */
export function applyUpdate() {
  const { waiting } = useUpdate.getState();
  if (!waiting) return;
  tabs?.postMessage('apply');
  update({ requested: true });
  waiting.postMessage({ type: 'SKIP_WAITING' });
}
