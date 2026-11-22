import { useSyncExternalStore } from 'react';

/**
 * Botão "Instalar app" do Android/Chrome/Edge: o navegador dispara `beforeinstallprompt`
 * uma vez; guardamos o evento para chamar prompt() quando a pessoa tocar no botão.
 * O iPhone não tem esse evento (lá a instalação é pelo menu Compartilhar).
 */
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: BeforeInstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

/** Chamar o quanto antes (main.tsx): o evento pode vir antes de o React montar. */
export function listenForInstallPrompt(): void {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // nós mostramos o nosso botão
    deferred = e as BeforeInstallPromptEvent;
    emit();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    installed = true;
    emit();
  });
}

/** true quando o navegador permite instalar com um toque. */
export function useCanPromptInstall(): boolean {
  return useSyncExternalStore(subscribe, () => deferred !== null, () => false);
}

export function useJustInstalled(): boolean {
  return useSyncExternalStore(subscribe, () => installed, () => false);
}

/** Abre a janela de instalação do navegador. */
export async function promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const ev = deferred;
  if (!ev) return 'unavailable';
  deferred = null;
  emit();
  try {
    await ev.prompt();
    const choice = await ev.userChoice;
    return choice.outcome;
  } catch {
    return 'unavailable';
  }
}
