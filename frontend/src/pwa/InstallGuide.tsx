import { BellRing, EllipsisVertical, Share, SquarePlus } from 'lucide-react';
import './pwa.css';

/** Passo a passo com ícones para instalar o app (iPhone/iPad ou Android sem o botão automático). */
export function InstallGuide({ platform, compact = false }: { platform: 'ios' | 'android'; compact?: boolean }) {
  const otherIOSBrowser = platform === 'ios' && /CriOS|FxiOS|EdgiOS/.test(navigator.userAgent || '');
  const steps =
    platform === 'ios'
      ? [
          {
            icon: <Share size={20} aria-hidden="true" />,
            title: 'Toque em Compartilhar',
            text: otherIOSBrowser
              ? 'É o quadrado com a seta para cima, ao lado do endereço do site.'
              : 'É o quadrado com a seta para cima, na barra do Safari (embaixo no iPhone, em cima no iPad).',
          },
          {
            icon: <SquarePlus size={20} aria-hidden="true" />,
            title: 'Escolha “Adicionar à Tela de Início”',
            text: 'Se não aparecer, role a lista para baixo. Se aparecer a opção “Abrir como App Web”, deixe ligada. Depois toque em “Adicionar”.',
          },
          {
            icon: <img src="/icons/icon-192.png" alt="" width={22} height={22} style={{ borderRadius: 6 }} />,
            title: 'Abra pelo ícone Growth OS',
            text: 'Ele fica na tela de início, como qualquer outro app. Entre com o mesmo e-mail e senha.',
          },
          {
            icon: <BellRing size={20} aria-hidden="true" />,
            title: 'Volte aqui e ative',
            text: 'No app, toque no sino do topo › “Ativar notificações neste aparelho” › “Permitir”.',
          },
        ]
      : [
          {
            icon: <EllipsisVertical size={20} aria-hidden="true" />,
            title: 'Abra o menu do navegador',
            text: 'Os três pontinhos no canto de cima, ao lado do endereço.',
          },
          {
            icon: <SquarePlus size={20} aria-hidden="true" />,
            title: 'Toque em “Instalar app”',
            text: 'Em alguns celulares aparece como “Adicionar à tela inicial”.',
          },
          {
            icon: <img src="/icons/icon-192.png" alt="" width={22} height={22} style={{ borderRadius: 6 }} />,
            title: 'Abra pelo ícone Growth OS',
            text: 'Ele fica na tela inicial, junto com os outros apps.',
          },
        ];
  return (
    <>
    <ol className={`pwa-steps${compact ? ' pwa-steps--compact' : ''}`}>
      {steps.map((s, i) => (
        <li key={s.title} className="pwa-step">
          <span className="pwa-step__icon">{s.icon}</span>
          <span className="pwa-step__body">
            <span className="pwa-step__title">
              <span className="pwa-step__num">{i + 1}.</span> {s.title}
            </span>
            <span className="pwa-step__text">{s.text}</span>
          </span>
        </li>
      ))}
    </ol>
    {platform === 'ios' && !compact && (
      <p className="pwa-step__text" style={{ marginTop: 12 }}>
        <strong>Já abriu pelo ícone e ainda aparece esta tela?</strong> O ícone foi salvo como atalho do Safari (dá para
        ver a barra de endereço em cima). Apague o ícone da tela de início, abra o site no Safari e adicione de novo
        seguindo os passos acima.
      </p>
    )}
    </>
  );
}
