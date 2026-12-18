import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiFetch } from '../../api';
import { Button } from '../ui/Button';
import { toast } from '../ui/Toast';
import {
  avisoDoCsv, chaveDesligadaNoServidor, criarSequencia, proximaParte, contadoresDaSemana, dataCurta, detalheWhatsApp, faixaDaPagina, mensagemDoErroContatos, nomeDoArquivoCsv, nomeDoContato, porQueRecebeu,
  resumoVazio, rotuloEstadoDisparo, rotuloEstadoPasso, rotuloModo, temAnterior, temProxima, textoCampos, textoDisparos, textoOrigem,
  textoPeriodo, textoUltimoContato, TEXTO_RESUMO_VAZIO, type ContatoLista, type ExecucaoHistorico, type ExportacaoCsv, type PaginaInfo, type ResumoSemana,
} from './contatos';

const cartao = { padding: 'var(--space-4)', border: '1px solid var(--border-default)', borderRadius: 'var(--radius-md)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', background: 'var(--bg-card)' } as const;
const mudo = { margin: 0, color: 'var(--text-muted)', fontSize: 'var(--fs-sm)', lineHeight: 1.5 } as const;
const alvo44 = { minHeight: 44, minWidth: 44 } as const;
const erroDe = (e: unknown): string => (e instanceof ApiError ? mensagemDoErroContatos(e.status, e.code) : mensagemDoErroContatos(0));
/** Só o 404 com o código da chave desligada esconde a seção; outro 404 (contato ou cliente) vira erro comum. */
const indisponivel = (e: unknown): boolean => e instanceof ApiError && chaveDesligadaNoServidor(e.status, e.code);

function Paginacao({ info, onIr }: { info: PaginaInfo; onIr: (pagina: number) => void }) {
  return (
    <nav aria-label="Páginas" style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', alignItems: 'center' }}>
      <Button type="button" style={alvo44} disabled={!temAnterior(info)} onClick={() => onIr(info.pagina - 1)}>Anterior</Button>
      <Button type="button" style={alvo44} disabled={!temProxima(info)} onClick={() => onIr(info.pagina + 1)}>Próxima</Button>
      <span style={mudo} aria-live="polite">{faixaDaPagina(info)}</span>
    </nav>
  );
}

/** Contadores dos últimos 7 dias, em texto e números: carregando, erro, vazio e com dados. */
export function ResumoSemanaFaixa({ clientId, onIndisponivel }: { clientId: string; onIndisponivel: () => void }) {
  const [resumo, setResumo] = useState<ResumoSemana | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const seq = useRef(criarSequencia());

  const carregar = useCallback(async () => {
    const n = seq.current.nova();
    setErro(null);
    setResumo(null);
    try {
      const r = await apiFetch<ResumoSemana>(`/api/automations/summary?clientId=${encodeURIComponent(clientId)}`);
      if (seq.current.atual(n)) setResumo(r);
    } catch (e) {
      if (!seq.current.atual(n)) return;
      if (indisponivel(e)) onIndisponivel();
      else setErro(erroDe(e));
    }
  }, [clientId, onIndisponivel]);
  useEffect(() => { void carregar(); }, [carregar]);

  return (
    <section aria-labelledby="ig-res-titulo" style={cartao}>
      <h3 id="ig-res-titulo" style={{ margin: 0, fontSize: 'var(--fs-base)' }}>Últimos 7 dias</h3>
      {erro && (
        <div role="alert" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <p style={{ margin: 0, color: 'var(--accent-rose)' }}>{erro}</p>
          <div><Button type="button" style={alvo44} onClick={() => void carregar()}>Tentar de novo</Button></div>
        </div>
      )}
      {!erro && !resumo && <p role="status" aria-live="polite" style={mudo}>Carregando os números.</p>}
      {resumo && <p style={mudo}>{textoPeriodo(resumo)}</p>}
      {resumo && resumoVazio(resumo) && <p style={mudo}>{TEXTO_RESUMO_VAZIO}</p>}
      {resumo && !resumoVazio(resumo) && (
        <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 'var(--space-3)' }}>
          {contadoresDaSemana(resumo).map((c) => (
            <div key={c.chave} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <dt style={mudo}>{c.rotulo}</dt>
              <dd style={{ margin: 0, fontSize: 'var(--fs-2xl)', fontFamily: 'var(--font-mono)' }}>{c.valor}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

function baixarCsv(nome: string, texto: string): void {
  const url = URL.createObjectURL(new Blob([texto], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = nome;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function HistoricoDoContato({ clientId, contato, onVoltar, onIndisponivel }: { clientId: string; contato: ContatoLista; onVoltar: () => void; onIndisponivel: () => void }) {
  const [pag, setPag] = useState<(PaginaInfo & { execucoes: ExecucaoHistorico[] }) | null>(null);
  const [pagina, setPagina] = useState(1);
  const [erro, setErro] = useState<string | null>(null);
  const seq = useRef(criarSequencia());

  const carregar = useCallback(async () => {
    const n = seq.current.nova();
    setErro(null);
    setPag(null);
    try {
      const r = await apiFetch<PaginaInfo & { execucoes: ExecucaoHistorico[] }>(`/api/automations/contact-runs?clientId=${encodeURIComponent(clientId)}&contactId=${encodeURIComponent(contato.id)}&pagina=${pagina}`);
      if (seq.current.atual(n)) setPag(r);
    } catch (e) {
      if (!seq.current.atual(n)) return;
      if (indisponivel(e)) onIndisponivel();
      else setErro(erroDe(e));
    }
  }, [clientId, contato.id, pagina, onIndisponivel]);
  useEffect(() => { void carregar(); }, [carregar]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      <div><Button type="button" style={alvo44} onClick={onVoltar}>Voltar para os contatos</Button></div>
      <section style={cartao} aria-labelledby="ig-ct-titulo">
        <h3 id="ig-ct-titulo" style={{ margin: 0, fontSize: 'var(--fs-lg)' }}>{nomeDoContato(contato)}</h3>
        <p style={mudo}>{textoOrigem(contato.origem)}</p>
        <p style={mudo}>{textoUltimoContato(contato.ultimoContatoEm)}</p>
        <p style={mudo}>Etiquetas: {contato.etiquetas.length > 0 ? contato.etiquetas.join(', ') : 'nenhuma'}</p>
        <p style={mudo}>Campos: {Object.keys(contato.campos).length > 0 ? textoCampos(contato.campos).join(', ') : 'nenhum'}</p>
      </section>
      <h3 style={{ margin: 0, fontSize: 'var(--fs-base)' }}>Disparos desta pessoa</h3>
      {erro && (
        <div role="alert" style={{ ...cartao, borderColor: 'var(--accent-rose-border)' }}>
          <p style={{ margin: 0 }}>{erro}</p>
          <div><Button type="button" style={alvo44} onClick={() => void carregar()}>Tentar de novo</Button></div>
        </div>
      )}
      {!erro && pag === null && <p role="status" aria-live="polite" style={mudo}>Carregando o histórico.</p>}
      {pag !== null && pag.total === 0 && <p style={mudo}>Esta pessoa ainda não entrou em nenhuma automação.</p>}
      {pag !== null && pag.total > 0 && <Paginacao info={pag} onIr={setPagina} />}
      <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
        {(pag?.execucoes ?? []).map((e) => (
          <li key={e.id} style={cartao}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
              <strong>Disparo de "{e.automacao}"</strong>
              <span style={mudo}>{dataCurta(e.criadaEm)}</span>
            </div>
            <p style={{ margin: 0 }}>{porQueRecebeu(e)}</p>
            <p style={mudo}>{rotuloModo(e.modo)}. {rotuloEstadoDisparo(e.estado)}.</p>
            {e.passos.length > 0 && (
              <ol style={{ ...mudo, paddingLeft: 'var(--space-5)' }}>
                {e.passos.map((p, i) => (
                  <li key={`${p.passo}-${p.passagem}-${i}`}>Passo {i + 1}: {rotuloEstadoPasso(p)}{p.feitoEm ? `, ${dataCurta(p.feitoEm)}` : ''}{detalheWhatsApp(p) ? ` — ${detalheWhatsApp(p)}` : ''}</li>
                ))}
              </ol>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Contatos do Instagram do cliente: busca e páginas no servidor, etiquetas, campos, origem, histórico e CSV (IG.9c). */
export function ContatosPanel({ clientId, clientName, onIndisponivel }: { clientId: string; clientName: string; onIndisponivel: () => void }) {
  const [pag, setPag] = useState<(PaginaInfo & { contatos: ContatoLista[]; buscaDaLista: string }) | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [digitado, setDigitado] = useState('');
  // Uma só consulta (busca e página juntas): mudar a busca volta para a página 1 num único pedido.
  const [consulta, setConsulta] = useState({ busca: '', pagina: 1 });
  const [aberto, setAberto] = useState<ContatoLista | null>(null);
  const [exportando, setExportando] = useState(false);
  const [aviso, setAviso] = useState<{ texto: string; parcial: boolean } | null>(null);
  const [proxima, setProxima] = useState<{ parte: number; partes: number; busca: string } | null>(null);
  const seq = useRef(criarSequencia());

  useEffect(() => {
    const t = setTimeout(() => {
      const nova = digitado.trim();
      setConsulta((c) => (c.busca === nova ? c : { busca: nova, pagina: 1 }));
    }, 300);
    return () => clearTimeout(t);
  }, [digitado]);

  const carregar = useCallback(async () => {
    const n = seq.current.nova();
    setErro(null);
    setPag(null);
    try {
      const r = await apiFetch<PaginaInfo & { contatos: ContatoLista[] }>(`/api/automations/contacts?clientId=${encodeURIComponent(clientId)}&pagina=${consulta.pagina}&busca=${encodeURIComponent(consulta.busca)}`);
      if (seq.current.atual(n)) setPag({ ...r, buscaDaLista: consulta.busca });
    } catch (e) {
      if (!seq.current.atual(n)) return;
      if (indisponivel(e)) onIndisponivel();
      else setErro(erroDe(e));
    }
  }, [clientId, consulta, onIndisponivel]);
  useEffect(() => { void carregar(); }, [carregar]);
  useEffect(() => { setProxima(null); setAviso(null); }, [consulta.busca, clientId]);

  if (aberto) return <HistoricoDoContato clientId={clientId} contato={aberto} onVoltar={() => setAberto(null)} onIndisponivel={onIndisponivel} />;

  // O arquivo usa a busca dos cartões que estão na tela (não a que está sendo digitada).
  const exportar = async (parte: number, buscaDoArquivo: string) => {
    setExportando(true);
    setAviso(null);
    try {
      const r = await apiFetch<ExportacaoCsv>(`/api/automations/contacts/export?clientId=${encodeURIComponent(clientId)}&busca=${encodeURIComponent(buscaDoArquivo)}&parte=${parte}`);
      baixarCsv(nomeDoArquivoCsv(clientName, new Date(), r.partes > 1 ? r.parte : 0), r.csv);
      const prox = proximaParte(r);
      setAviso({ texto: avisoDoCsv(r), parcial: prox !== null });
      setProxima(prox !== null ? { parte: prox, partes: r.partes, busca: buscaDoArquivo } : null);
      if (prox === null) toast.success(avisoDoCsv(r));
    } catch (e) {
      if (indisponivel(e)) onIndisponivel();
      else toast.error(erroDe(e));
    } finally {
      setExportando(false);
    }
  };
  const buscaNaTela = pag?.buscaDaLista ?? '';
  const buscaAtualizando = digitado.trim() !== buscaNaTela || pag === null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)', alignItems: 'flex-end' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: '1 1 220px', fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>
          Buscar contato
          <input className="gfb-input" style={{ minHeight: 44 }} type="search" value={digitado} onChange={(e) => setDigitado(e.target.value)} placeholder="Nome, usuário, etiqueta ou campo" />
        </label>
        <Button type="button" variant="primary" style={alvo44} loading={exportando} disabled={buscaAtualizando || pag === null || pag.total === 0} onClick={() => void exportar(1, buscaNaTela)}>Baixar CSV</Button>
        {proxima && <Button type="button" style={alvo44} loading={exportando} onClick={() => void exportar(proxima.parte, proxima.busca)}>{`Baixar parte ${proxima.parte} de ${proxima.partes}`}</Button>}
      </div>
      <p style={mudo}>O arquivo leva os contatos da busca que está na tela, não só esta página. Cada arquivo tem até 5000 contatos; se a busca tiver mais, o aviso mostra o botão da próxima parte.</p>
      {aviso && <p role="status" aria-live="polite" style={{ margin: 0, color: aviso.parcial ? 'var(--accent-amber)' : 'var(--text-muted)', fontSize: 'var(--fs-sm)' }}>{aviso.texto}</p>}

      {erro && (
        <div role="alert" style={{ ...cartao, borderColor: 'var(--accent-rose-border)' }}>
          <p style={{ margin: 0 }}>{erro}</p>
          <div><Button type="button" style={alvo44} onClick={() => void carregar()}>Tentar de novo</Button></div>
        </div>
      )}
      {!erro && pag === null && <p role="status" aria-live="polite" style={mudo}>Carregando contatos.</p>}
      {pag !== null && pag.total === 0 && !consulta.busca && <p style={mudo}>Nenhum contato ainda. Eles aparecem quando alguém comenta ou manda mensagem no Instagram.</p>}
      {pag !== null && pag.total === 0 && consulta.busca && <p style={mudo}>Nenhum contato com essa busca.</p>}
      {pag !== null && pag.total > 0 && <Paginacao info={pag} onIr={(p) => setConsulta((c) => ({ ...c, pagina: p }))} />}

      <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 300px), 1fr))', gap: 'var(--space-3)' }}>
        {(pag?.contatos ?? []).map((c) => (
          <li key={c.id} style={{ ...cartao, padding: 0 }}>
            <button
              type="button"
              onClick={() => setAberto(c)}
              aria-label={`Abrir histórico de ${nomeDoContato(c)}`}
              style={{ background: 'none', border: 0, color: 'inherit', font: 'inherit', textAlign: 'left', boxSizing: 'border-box', cursor: 'pointer', padding: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', width: '100%', minHeight: 44 }}
            >
              <strong>{nomeDoContato(c)}</strong>
              <span style={mudo}>{textoOrigem(c.origem)}</span>
              <span style={mudo}>{textoUltimoContato(c.ultimoContatoEm)}. {textoDisparos(c.disparos)}.</span>
              {c.etiquetas.length > 0 && (
                <span style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-1)' }}>
                  {c.etiquetas.map((t) => (
                    <span key={t} style={{ fontSize: 'var(--fs-xs)', padding: '2px 8px', borderRadius: 'var(--radius-sm)', background: 'var(--bg-subtle)', border: '1px solid var(--border-subtle)' }}>{t}</span>
                  ))}
                </span>
              )}
              {Object.keys(c.campos).length > 0 && <span style={mudo}>{textoCampos(c.campos).join(', ')}</span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
