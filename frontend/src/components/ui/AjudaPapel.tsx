import { useContext, useEffect, useId, useRef, useState } from 'react';
import { CircleHelp, X } from 'lucide-react';
import { AuthUserContext } from '../../auth';
import { ajudaLigada, montarAjuda, type TelaAjuda } from '../../ajuda/ajudaPapel';
import './ajuda.css';

/**
 * 3.8/1: botão "?" que abre a ajuda da tela, no texto do papel do usuário.
 * Teclado: Enter ou Espaço abre, Esc fecha e o foco volta ao botão. Alvo de 44 px. O painel fica no fluxo da página
 * (sem posição flutuante), então cabe em 360 px e em 1280 px. Sem VITE_HELP_BY_ROLE_ENABLED=1 não renderiza nada.
 */
export function AjudaPapel({ tela, papel }: { tela: TelaAjuda; papel?: string | null }) {
  const user = useContext(AuthUserContext);
  const ajuda = ajudaLigada() ? montarAjuda(tela, papel ?? user?.role) : null;
  const [aberta, setAberta] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const raizRef = useRef<HTMLDivElement>(null);
  const painelId = useId();

  useEffect(() => {
    if (!aberta) return;
    // Na janela, em captura: roda antes do Esc da gaveta de lead (DialogBehavior) e o consome.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setAberta(false);
      btnRef.current?.focus();
    };
    const onDown = (e: PointerEvent) => {
      if (raizRef.current && !raizRef.current.contains(e.target as Node)) setAberta(false);
    };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onDown);
    };
  }, [aberta]);

  if (!ajuda) return null;

  return (
    <div className="gfb-ajuda" ref={raizRef} data-aberta={aberta ? '1' : undefined}>
      <button
        ref={btnRef}
        type="button"
        className="gfb-ajuda__btn"
        aria-label={`Ajuda: ${ajuda.titulo.replace(/^Ajuda: /, '')}`}
        aria-expanded={aberta}
        aria-controls={painelId}
        onClick={() => setAberta((v) => !v)}
      >
        <CircleHelp size={16} aria-hidden="true" />
      </button>
      {aberta && (
        <section id={painelId} className="gfb-ajuda__painel" aria-label={ajuda.titulo}>
          <div className="gfb-ajuda__topo">
            <h4 className="gfb-ajuda__titulo">{ajuda.titulo}</h4>
            <button
              type="button"
              className="gfb-ajuda__fechar"
              aria-label="Fechar ajuda"
              onClick={() => {
                setAberta(false);
                btnRef.current?.focus();
              }}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
          {ajuda.blocos.map((b) => (
            <div key={b.chave} className="gfb-ajuda__bloco">
              <div className="gfb-ajuda__rotulo">{b.rotulo}</div>
              <p className="gfb-ajuda__texto">{b.texto}</p>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
