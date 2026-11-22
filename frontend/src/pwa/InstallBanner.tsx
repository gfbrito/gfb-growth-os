import { useState } from 'react';
import { Download, X } from 'lucide-react';
import { Modal } from '../components/organic/ui/Modal';
import { readStored, writeStored } from '../storage';
import { promptInstall, useCanPromptInstall, useJustInstalled } from './install';
import { InstallGuide } from './InstallGuide';
import { isIOS, isMobileDevice, isStandalone } from './push';
import './pwa.css';

const DISMISS_KEY = 'gfb:pwa-install-banner';

/**
 * Faixa no celular sugerindo instalar o app (aparece uma vez por aparelho; fechar ou instalar some de vez).
 * Android/Chrome: botão "Instalar app" de verdade. iPhone: abre o passo a passo.
 */
export function InstallBanner() {
  const canPrompt = useCanPromptInstall();
  const justInstalled = useJustInstalled();
  const [dismissed, setDismissed] = useState(() => readStored(DISMISS_KEY) === '1');
  const [guideOpen, setGuideOpen] = useState(false);

  if (dismissed || justInstalled || isStandalone() || !isMobileDevice()) return null;
  const platform: 'ios' | 'android' = isIOS() ? 'ios' : 'android';

  const dismiss = () => {
    writeStored(DISMISS_KEY, '1');
    setDismissed(true);
  };

  const onInstall = async () => {
    if (canPrompt) {
      const r = await promptInstall();
      if (r === 'accepted') dismiss();
      else if (r === 'unavailable') setGuideOpen(true);
      return;
    }
    setGuideOpen(true);
  };

  return (
    <>
      {/* Espaço no fim da página para a faixa fixa não cobrir o último conteúdo */}
      <div className="pwa-banner-spacer" aria-hidden="true" />
      <div className="pwa-banner" role="region" aria-label="Instalar o app">
        <img src="/icons/icon-192.png" alt="" width={36} height={36} className="pwa-banner__logo" />
        <div className="pwa-banner__text">
          <strong>Instale o Growth OS</strong>
          <span>Abre mais rápido e avisa você de novos leads e tarefas.</span>
        </div>
        <button type="button" className="o-btn o-btn--primary o-btn--sm pwa-banner__cta" onClick={onInstall}>
          {canPrompt ? <Download size={14} aria-hidden="true" /> : null}
          {canPrompt ? 'Instalar app' : 'Ver como'}
        </button>
        <button type="button" className="gfb-toast__close pwa-banner__close" aria-label="Agora não" title="Agora não" onClick={dismiss}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <Modal
        open={guideOpen}
        onClose={() => setGuideOpen(false)}
        title="Instalar o Growth OS"
        description={platform === 'ios' ? 'No iPhone, a instalação é pelo Safari e leva 20 segundos.' : 'Leva poucos segundos.'}
        size="md"
        footer={
          <button
            type="button"
            className="o-btn o-btn--primary"
            onClick={() => {
              setGuideOpen(false);
              dismiss();
            }}
          >
            Entendi
          </button>
        }
      >
        <InstallGuide platform={platform} />
      </Modal>
    </>
  );
}
