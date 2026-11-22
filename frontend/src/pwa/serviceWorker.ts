import { useSyncExternalStore } from 'react';

/**
 * Registro do service worker (public/sw.js) e aviso de versão nova.
 * Só registra no build de produção, ou em localhost para testar (`vite preview`).
 */

let waiting: ServiceWorker | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

/** true quando há uma versão nova instalada esperando o "Atualizar". */
export function useUpdateAvailable(): boolean {
  return useSyncExternalStore(subscribe, () => waiting !== null, () => false);
}

let reloading = false;

/** Ativa a versão nova e recarrega a página quando ela assumir. */
export function applyUpdate(): void {
  if (!waiting) {
    window.location.reload();
    return;
  }
  waiting.postMessage({ type: 'SKIP_WAITING' });
  // Se o controllerchange não vier (navegador antigo), recarrega mesmo assim
  window.setTimeout(() => {
    if (!reloading) window.location.reload();
  }, 3000);
}

function setWaiting(sw: ServiceWorker | null) {
  waiting = sw;
  emit();
}

function isLocalhost(): boolean {
  const h = window.location.hostname;
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
}

export function canUseServiceWorker(): boolean {
  return typeof navigator !== 'undefined' && 'serviceWorker' in navigator && window.isSecureContext;
}

/** O app registra o SW neste ambiente? (produção ou localhost) */
export function serviceWorkerEnabled(): boolean {
  return canUseServiceWorker() && (import.meta.env.PROD || isLocalhost());
}

/** Registro do SW (espera até `timeoutMs`; null se não houver). */
export async function getRegistration(timeoutMs = 8000): Promise<ServiceWorkerRegistration | null> {
  if (!canUseServiceWorker()) return null;
  const existing = await navigator.serviceWorker.getRegistration('/').catch(() => undefined);
  if (existing?.active) return existing;
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise<ServiceWorkerRegistration | null>((resolve) => window.setTimeout(() => resolve(existing ?? null), timeoutMs)),
  ]);
}

function trackInstalling(reg: ServiceWorkerRegistration, sw: ServiceWorker | null) {
  if (!sw) return;
  sw.addEventListener('statechange', () => {
    // "installed" com um controlador atual = versão nova esperando (na 1ª instalação não há aviso)
    if (sw.state === 'installed' && navigator.serviceWorker.controller) setWaiting(reg.waiting ?? sw);
  });
}

export function registerServiceWorker(): void {
  if (!serviceWorkerEnabled()) return;

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading || !waiting) return; // 1ª instalação (clients.claim) não recarrega
    reloading = true;
    window.location.reload();
  });

  // Toque numa notificação com o app aberto numa janela que o SW não controla
  navigator.serviceWorker.addEventListener('message', (e: MessageEvent) => {
    const data = e.data as { type?: string; url?: string } | null;
    if (data?.type === 'NOTIFICATION_CLICK' && typeof data.url === 'string' && data.url.startsWith('/')) {
      window.location.assign(data.url);
    }
  });

  const start = () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .then((reg) => {
        if (reg.waiting && navigator.serviceWorker.controller) setWaiting(reg.waiting);
        trackInstalling(reg, reg.installing);
        reg.addEventListener('updatefound', () => trackInstalling(reg, reg.installing));
        // App aberto por muito tempo (PWA no celular): confere versão nova ao voltar para ele
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') reg.update().catch(() => {});
        });
      })
      .catch(() => {
        /* sem SW: o app funciona normalmente, só sem offline e sem push */
      });
  };
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start, { once: true });

  // Abrir o app zera o número no ícone (badge)
  const clearBadge = () => {
    if (document.visibilityState !== 'visible') return;
    const nav = navigator as Navigator & { clearAppBadge?: () => Promise<void> };
    nav.clearAppBadge?.().catch(() => {});
  };
  clearBadge();
  document.addEventListener('visibilitychange', clearBadge);
}
