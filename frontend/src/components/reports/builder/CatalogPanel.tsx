import { useId, useMemo, useState } from 'react';
import { GripVertical, Plus, Search } from 'lucide-react';
import { Button } from '../../ui/Button';
import { agruparCatalogo, filtrarCatalogo, type ItemCatalogo } from './catalog';

/**
 * Lista de blocos disponíveis, agrupada. Arrastar: mouse em qualquer ponto do item; toque só pela alça
 * (para a lista continuar rolando). Teclado/toque: botão "+" insere depois do bloco selecionado (ou no fim).
 */
export function CatalogPanel(p: {
  itens: ItemCatalogo[];
  temPayload: boolean;
  incluirSemDados: boolean;
  onIncluirSemDados: (v: boolean) => void;
  estado: string | null; // "Carregando…" / erro da prévia
  onArrastar: (e: React.PointerEvent, item: ItemCatalogo) => void;
  onAdicionar: (item: ItemCatalogo) => void;
  destinoAdicionar: string; // "no fim" | "depois do bloco selecionado"
}): React.JSX.Element {
  const [busca, setBusca] = useState('');
  const buscaId = useId();
  const grupos = useMemo(() => agruparCatalogo(filtrarCatalogo(p.itens, busca)), [p.itens, busca]);

  return (
    <>
      <div>
        <h2>Blocos</h2>
        <p className="rb-hint">Arraste para o relatório ou use <strong>+</strong> para inserir {p.destinoAdicionar}.</p>
      </div>
      <div style={{ position: 'relative' }}>
        <label htmlFor={buscaId} className="sr-only">Buscar bloco</label>
        <Search size={14} aria-hidden="true" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-dim)' }} />
        <input id={buscaId} type="search" className="gfb-input" placeholder="Buscar bloco" value={busca} onChange={(e) => setBusca(e.target.value)} style={{ paddingLeft: 30 }} />
      </div>
      {p.temPayload && (
        <label className="rb-check">
          <input type="checkbox" checked={p.incluirSemDados} onChange={(e) => p.onIncluirSemDados(e.target.checked)} />
          <span>Mostrar também blocos sem dados no mês da prévia</span>
        </label>
      )}
      {p.estado && <p className="rb-hint" role="status">{p.estado}</p>}
      {grupos.length === 0 && <p className="rb-hint">Nenhum bloco encontrado para “{busca}”.</p>}
      {grupos.map((g) => (
        <section key={g.grupo} className="rb-cat-group" aria-label={g.grupo}>
          <h3>{g.grupo}</h3>
          <ul className="rb-cat-list">
            {g.itens.map((it) => (
              <li
                key={it.chave}
                className="rb-cat-item"
                onPointerDown={(e) => {
                  if (e.pointerType !== 'mouse') return;
                  if ((e.target as HTMLElement).closest('button')) return;
                  p.onArrastar(e, it);
                }}
              >
                <span
                  className="rb-grip"
                  aria-hidden="true"
                  onPointerDown={(e) => {
                    if (e.pointerType === 'mouse') return; // o item inteiro já trata o mouse
                    p.onArrastar(e, it);
                  }}
                >
                  <GripVertical size={16} />
                </span>
                <span className="rb-cat-item__text">
                  <span className="rb-cat-item__name">{it.rotulo}</span>
                  <span className="rb-cat-item__desc">{it.descricao}</span>
                  {it.semDados && <span className="rb-badge">sem dados no mês</span>}
                </span>
                <Button type="button" variant="ghost" size="sm" iconOnly aria-label={`Adicionar “${it.rotulo}” ${p.destinoAdicionar}`} title="Adicionar" onClick={() => p.onAdicionar(it)}>
                  <Plus size={16} aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
