import { META_SDK_URL, type ConfigMeta } from './conectar';

declare global {
  interface Window {
    FB?: {
      init(o: { appId: string; autoLogAppEvents?: boolean; xfbml?: boolean; version: string }): void;
      login(cb: (r: { authResponse?: unknown; status?: string }) => void, o: Record<string, unknown>): void;
    };
  }
}

let carga: Promise<NonNullable<Window['FB']>> | null = null;

/** Carrega o SDK da Meta uma vez, só nesta página (nunca no index.html nem no painel). */
export function carregarSdk(cfg: ConfigMeta): Promise<NonNullable<Window['FB']>> {
  if (carga) return carga;
  carga = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = META_SDK_URL;
    s.async = true;
    s.crossOrigin = 'anonymous';
    s.onload = () => {
      const FB = window.FB;
      if (!FB) return reject(new Error('SDK sem FB'));
      FB.init({ appId: cfg.appId, autoLogAppEvents: true, xfbml: false, version: cfg.graphVersion });
      resolve(FB);
    };
    s.onerror = () => {
      carga = null;
      reject(new Error('SDK não carregou'));
    };
    document.head.appendChild(s);
  });
  return carga;
}
