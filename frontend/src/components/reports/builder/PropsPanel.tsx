import { useId } from 'react';
import { ArrowDown, ArrowUp, Copy, LayoutTemplate, Trash2 } from 'lucide-react';
import { Button } from '../../ui/Button';
import type { ReportBlock, ReportPayload } from '../report.types';
import { rotuloDoBloco, type ItemCatalogo } from './catalog';
import { LARGURAS, MAX_TEXTO, type ErroLayout } from './layoutOps';

const TIPO_ROTULO: Record<ReportBlock['tipo'], string> = {
  secao: 'Seção completa', metrica: 'Métrica', grafico: 'Gráfico', tabela: 'Tabela', funil: 'Funil', metas: 'Metas',
  destaques: 'Destaques', linha_do_tempo: 'Linha do tempo', entregas: 'Entregas', instagram: 'Instagram',
  nota: 'Comentário do analista', titulo: 'Título', texto: 'Texto livre',
};
const COM_REF: ReportBlock['tipo'][] = ['secao', 'metrica', 'grafico', 'tabela', 'nota', 'instagram'];

/** Painel do bloco selecionado: título, texto, fonte (ref), largura, posição, duplicar e remover. */
export function BlockProps(p: {
  bloco: ReportBlock;
  posicao: number; // 0-based
  total: number;
  payload: ReportPayload | null;
  opcoesRef: ItemCatalogo[]; // itens do catálogo com o mesmo tipo
  onChange: (patch: Partial<Pick<ReportBlock, 'titulo' | 'texto' | 'ref' | 'largura'>>, chave: string | null) => void;
  onMover: (delta: number) => void;
  onDuplicar: () => void;
  onRemover: () => void;
}): React.JSX.Element {
  const b = p.bloco;
  const ids = { titulo: useId(), texto: useId(), ref: useId(), larg: useId() };
  const temTexto = b.tipo === 'texto' || b.tipo === 'titulo';
  const opcoes = p.opcoesRef.some((o) => (o.bloco.ref ?? '') === (b.ref ?? ''))
    ? p.opcoesRef
    : [{ chave: 'atual', rotulo: `${rotuloDoBloco({ ...b, titulo: undefined }, p.payload)} (atual)`, bloco: { tipo: b.tipo, ref: b.ref, largura: b.largura } } as ItemCatalogo, ...p.opcoesRef];

  return (
    <div className="rb-props">
      <div>
        <div className="rb-props__type">{TIPO_ROTULO[b.tipo]}</div>
        <h2 style={{ marginTop: 2 }}>{rotuloDoBloco(b, p.payload)}</h2>
        <p className="rb-hint">Posição {p.posicao + 1} de {p.total}</p>
      </div>

      {temTexto && (
        <div className="gfb-field">
          <label htmlFor={ids.texto} className="gfb-field__label">{b.tipo === 'titulo' ? 'Texto do título' : 'Texto'}</label>
          {b.tipo === 'titulo' ? (
            <input id={ids.texto} className="gfb-input" maxLength={MAX_TEXTO} value={b.texto ?? ''} onChange={(e) => p.onChange({ texto: e.target.value }, `texto:${b.id}`)} />
          ) : (
            <textarea id={ids.texto} className="gfb-input" rows={6} maxLength={MAX_TEXTO} value={b.texto ?? ''} onChange={(e) => p.onChange({ texto: e.target.value }, `texto:${b.id}`)} style={{ resize: 'vertical' }} />
          )}
          <span className="rb-count" aria-live="off">{(b.texto ?? '').length}/{MAX_TEXTO}</span>
        </div>
      )}

      {b.tipo !== 'titulo' && (
        <div className="gfb-field">
          <label htmlFor={ids.titulo} className="gfb-field__label">Título acima do bloco (opcional)</label>
          <input id={ids.titulo} className="gfb-input" maxLength={MAX_TEXTO} value={b.titulo ?? ''} placeholder="Sem título" onChange={(e) => p.onChange({ titulo: e.target.value }, `titulo:${b.id}`)} />
        </div>
      )}

      {COM_REF.includes(b.tipo) && opcoes.length > 1 && (
        <div className="gfb-field">
          <label htmlFor={ids.ref} className="gfb-field__label">Conteúdo</label>
          <select id={ids.ref} className="gfb-input" value={b.ref ?? ''} onChange={(e) => p.onChange({ ref: e.target.value }, null)}>
            {opcoes.map((o) => (
              <option key={o.chave} value={o.bloco.ref ?? ''}>{o.rotulo}{o.semDados ? ' (sem dados no mês)' : ''}</option>
            ))}
          </select>
        </div>
      )}

      <div className="gfb-field" role="group" aria-labelledby={ids.larg}>
        <span id={ids.larg} className="gfb-field__label">Largura (colunas de 4)</span>
        <div className="rb-seg">
          {LARGURAS.map((l) => (
            <button key={l} type="button" aria-pressed={b.largura === l} aria-label={`${l} de 4 colunas`} onClick={() => p.onChange({ largura: l }, null)}>{l}</button>
          ))}
        </div>
        <span className="gfb-field__hint">No celular todos os blocos ocupam a largura inteira.</span>
      </div>

      <div className="rb-row">
        <Button type="button" size="sm" onClick={() => p.onMover(-1)} disabled={p.posicao === 0}><ArrowUp size={14} aria-hidden="true" /> Mover para antes</Button>
        <Button type="button" size="sm" onClick={() => p.onMover(1)} disabled={p.posicao >= p.total - 1}><ArrowDown size={14} aria-hidden="true" /> Mover para depois</Button>
      </div>
      <div className="rb-row">
        <Button type="button" size="sm" onClick={p.onDuplicar}><Copy size={14} aria-hidden="true" /> Duplicar</Button>
        <Button type="button" size="sm" variant="danger" onClick={p.onRemover}><Trash2 size={14} aria-hidden="true" /> Remover</Button>
      </div>
    </div>
  );
}

/** Painel sem seleção: dados do modelo, erros de validação, atalhos e ações do layout inteiro. */
export function LayoutProps(p: {
  modo: 'cliente' | 'modelo';
  nome: string;
  descricao: string;
  onNome: (v: string) => void;
  onDescricao: (v: string) => void;
  nomeRef: React.RefObject<HTMLInputElement | null>;
  total: number;
  erros: ErroLayout[];
  onSelecionar: (id: string) => void;
  onRestaurarPadrao: () => void;
  extra?: React.ReactNode;
}): React.JSX.Element {
  const ids = { nome: useId(), desc: useId() };
  return (
    <div className="rb-props">
      {p.modo === 'modelo' && (
        <>
          <h2>Modelo</h2>
          <div className="gfb-field">
            <label htmlFor={ids.nome} className="gfb-field__label">Nome do modelo (obrigatório)</label>
            <input id={ids.nome} ref={p.nomeRef} className="gfb-input" maxLength={120} value={p.nome} onChange={(e) => p.onNome(e.target.value)} placeholder="Ex.: E-commerce mensal" required />
          </div>
          <div className="gfb-field">
            <label htmlFor={ids.desc} className="gfb-field__label">Descrição (opcional)</label>
            <textarea id={ids.desc} className="gfb-input" rows={3} maxLength={500} value={p.descricao} onChange={(e) => p.onDescricao(e.target.value)} style={{ resize: 'vertical' }} />
          </div>
        </>
      )}
      <div>
        <h2>Layout</h2>
        <p className="rb-hint">{p.total} {p.total === 1 ? 'bloco' : 'blocos'}. Selecione um bloco para editar título, texto e largura.</p>
      </div>
      {p.erros.length > 0 && (
        <div role="group" aria-label="Problemas que impedem salvar">
          <p className="rb-hint" style={{ color: '#FDA4AF', marginBottom: 6 }}>Corrija antes de salvar:</p>
          <ul className="rb-errors">
            {p.erros.slice(0, 8).map((e, i) => (
              <li key={i}>
                <button type="button" onClick={() => e.id && p.onSelecionar(e.id)} disabled={!e.id}>{e.mensagem}</button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="rb-row">
        <Button type="button" size="sm" onClick={p.onRestaurarPadrao}><LayoutTemplate size={14} aria-hidden="true" /> Recomeçar do relatório padrão</Button>
      </div>
      {p.extra}
      <div>
        <h2 style={{ fontSize: 'var(--fs-md)' }}>Atalhos (com um bloco em foco)</h2>
        <ul className="rb-keys">
          <li style={{ display: 'contents' }}><span><kbd>↑</kbd> <kbd>↓</kbd></span><span>ir para o bloco anterior/seguinte</span></li>
          <li style={{ display: 'contents' }}><span><kbd>Alt</kbd>+<kbd>setas</kbd></span><span>mover o bloco</span></li>
          <li style={{ display: 'contents' }}><span><kbd>+</kbd> <kbd>−</kbd></span><span>aumentar/diminuir a largura</span></li>
          <li style={{ display: 'contents' }}><span><kbd>Ctrl</kbd>+<kbd>D</kbd></span><span>duplicar</span></li>
          <li style={{ display: 'contents' }}><span><kbd>Delete</kbd></span><span>remover</span></li>
          <li style={{ display: 'contents' }}><span><kbd>Enter</kbd></span><span>editar no painel</span></li>
          <li style={{ display: 'contents' }}><span><kbd>Ctrl</kbd>+<kbd>Z</kbd></span><span>desfazer (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd> refaz)</span></li>
        </ul>
      </div>
    </div>
  );
}
