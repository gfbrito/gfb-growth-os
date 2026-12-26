import { useCallback, useEffect, useState } from 'react';
import { ApiError, apiFetch } from '../../api';
import { Button } from '../ui/Button';
import { mensagemDoErro } from './automacoes';
import { AVISO_QUALQUER_POST, DIAS_LIDOS, POSTS_MAX, alternarPost, mudarModo, postAntigo, type EscolhaPosts } from './posts';

export interface MidiaInstagram {
  id: string;
  miniatura: string | null;
  legenda: string;
  data: string;
  permalink: string | null;
}

const mudo = { margin: 0, color: 'var(--text-muted)', fontSize: 'var(--fs-sm)', lineHeight: 1.5 } as const;
const opcao = { display: 'flex', gap: 'var(--space-2)', alignItems: 'center', minHeight: 44 } as const;
const grade = { listStyle: 'none', padding: 0, margin: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: 'var(--space-2)' } as const;
const quadro = { display: 'flex', flexDirection: 'column', gap: 4, padding: 'var(--space-2)', borderRadius: 'var(--radius-md, 8px)', cursor: 'pointer', height: '100%', boxSizing: 'border-box' } as const;

const data = (iso: string) => new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });

/** Onde o gatilho de comentário vale: só nos posts marcados na grade, ou em qualquer post. */
export function PostsSelector({ clientId, valor, onChange, erro }: {
  clientId: string;
  valor: EscolhaPosts;
  onChange: (v: EscolhaPosts) => void;
  erro?: string;
}) {
  const [midias, setMidias] = useState<MidiaInstagram[] | null>(null);
  const [semConta, setSemConta] = useState(false);
  const [falha, setFalha] = useState<string | null>(null);
  const soPosts = valor.modo === 'posts';

  const carregar = useCallback(async () => {
    setFalha(null);
    setMidias(null);
    try {
      const r = await apiFetch<{ midias: MidiaInstagram[]; semConta?: boolean }>(`/api/automations/instagram/midias?clientId=${encodeURIComponent(clientId)}`);
      setSemConta(r.semConta === true);
      setMidias(r.midias);
    } catch (e) {
      setFalha(e instanceof ApiError ? mensagemDoErro(e.status, e.code, 'Não foi possível carregar os posts.') : mensagemDoErro(0));
    }
  }, [clientId]);

  useEffect(() => { if (soPosts) void carregar(); }, [soPosts, carregar]);

  const cheio = valor.ids.length >= POSTS_MAX;
  // Post marcado que saiu da lista de recentes continua contando e pode ser desmarcado.
  const foraDaLista = midias ? valor.ids.filter((id) => !midias.some((m) => m.id === id)) : [];

  return (
    <fieldset style={{ border: 0, margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', minWidth: 0 }}>
      <legend className="gfb-field__label">Em quais posts</legend>
      <label style={opcao}>
        <input type="radio" name="posts-modo" checked={soPosts} onChange={() => onChange(mudarModo(valor, 'posts'))} />
        Só nestes posts
      </label>
      <label style={opcao}>
        <input type="radio" name="posts-modo" checked={!soPosts} onChange={() => onChange(mudarModo(valor, 'qualquer'))} />
        Em qualquer post
      </label>
      {!soPosts && <p role="note" style={{ ...mudo, color: 'var(--warning, #d97706)' }}>{AVISO_QUALQUER_POST}</p>}

      {soPosts && (
        <>
          <p style={mudo} aria-live="polite">{valor.ids.length} de {POSTS_MAX} posts marcados. Posts com mais de {DIAS_LIDOS} dias podem não ter os comentários lidos.</p>
          {falha && (
            <div role="alert">
              <p style={mudo}>{falha}</p>
              <Button type="button" size="sm" onClick={() => void carregar()}>Tentar de novo</Button>
            </div>
          )}
          {!falha && midias === null && <p role="status" style={mudo}>Carregando os posts do Instagram.</p>}
          {midias !== null && midias.length === 0 && <p style={mudo}>{semConta ? 'Este cliente não tem Instagram conectado para as automações.' : 'Nenhum post encontrado nesta conta.'}</p>}
          {midias !== null && midias.length > 0 && (
            <ul style={grade}>
              {midias.map((m) => {
                const marcado = valor.ids.includes(m.id);
                return (
                  <li key={m.id}>
                    <label style={{ ...quadro, border: `2px solid ${marcado ? 'var(--accent-green)' : 'var(--border-default, #334155)'}`, opacity: !marcado && cheio ? 0.5 : 1 }}>
                      {m.miniatura
                        ? <img src={m.miniatura} alt="" loading="lazy" referrerPolicy="no-referrer" style={{ width: '100%', aspectRatio: '1 / 1', objectFit: 'cover', borderRadius: 4 }} />
                        : <span style={{ ...mudo, aspectRatio: '1 / 1', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>Sem imagem</span>}
                      <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <input type="checkbox" checked={marcado} disabled={!marcado && cheio} onChange={() => onChange(alternarPost(valor, m.id))} />
                        <span style={mudo}>{data(m.data)}{postAntigo(m.data) ? `, mais de ${DIAS_LIDOS} dias` : ''}</span>
                      </span>
                      <span style={{ fontSize: 'var(--fs-sm)', overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflowWrap: 'anywhere' }}>{m.legenda || 'Sem legenda'}</span>
                    </label>
                    {m.permalink && <a href={m.permalink} target="_blank" rel="noopener noreferrer" style={{ fontSize: 'var(--fs-sm)' }}>Ver no Instagram</a>}
                  </li>
                );
              })}
            </ul>
          )}
          {foraDaLista.length > 0 && (
            <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }}>
              <p style={mudo}>Posts marcados que não estão entre os recentes: {foraDaLista.length}.</p>
              <Button type="button" size="sm" onClick={() => onChange(foraDaLista.reduce(alternarPost, valor))}>Desmarcar esses</Button>
            </div>
          )}
        </>
      )}
      {erro && <p className="gfb-field__error" role="alert">{erro}</p>}
    </fieldset>
  );
}
