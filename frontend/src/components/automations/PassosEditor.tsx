import { useEffect, useMemo, useState } from 'react';
import { ApiError, apiFetch } from '../../api';
import { Button } from '../ui/Button';
import { confirmDialog } from '../ui/ConfirmDialog';
import { Field } from '../ui/Field';
import { toast } from '../ui/Toast';
import { lerPalavras, mensagemDoErro } from './automacoes';
import { PostsSelector } from './PostsSelector';
import { erroDosPosts, escolhaDoFluxo, midiasParaEnviar } from './posts';
import {
  BOTAO_MAX, BOTOES_QTD_MAX, CONDICOES_WA, CONTEXTO_IG, DIAS_SEMANA, ESPERA_HORAS_MAX, ESPERA_HORAS_MAX_WA, ETAPAS, ETAPAS_CONDICAO, NOME_ORIGEM, ORIGENS,
  TEXTO_MARGEM_JANELA, TEXTO_PASSO_MAX, TITULO_TAREFA_MAX, VALOR_MODELO_MAX, avisosDoPasso, catalogoDoCanal,
  type Canal, type ContextoEditor, type ModeloAprovado,
  NOME_ETAPA, acrescentar, acrescentarBotao, apontamParaPasso, atualizar, distribuirErrosDoServidor, editorValido, ehTerminal, errosDoCorpo,
  lerGrafo, montarGrafo, mover, nomeDoTipo, palavrasParaSalvar, rotuloModeloForaDaLista, passosSemCaminho, remover, removerBotao, rotulosDoPasso, textoApontam,
  textoDoRotulo, validarEditor, type CondTipo, type Destino, type Passo, type TipoPasso,
} from './passos';

const cartao = { padding: 'var(--space-4)', border: '1px solid var(--border-default, #334155)', borderRadius: 'var(--radius-md, 8px)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' } as const;
const mudo = { margin: 0, color: 'var(--text-muted)', fontSize: 'var(--fs-sm)', lineHeight: 1.5 } as const;
const erroEstilo = { margin: 0, color: 'var(--accent-rose, #dc2626)', fontSize: 'var(--fs-sm)', lineHeight: 1.5 } as const;
const alvo44 = { minHeight: 44, minWidth: 44 } as const;
const linha = { display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' } as const;

export interface PassosEditorProps {
  flowId: string;
  clientId: string;
  nome: string;
  /** IG.poll-ui: posts marcados que a lista devolve (usados quando o grafo não traz o campo). */
  midias?: string[];
  /** Grafo da versão alvo, como a lista devolve. */
  grafo: unknown;
  /** 4.12: canal da conta do fluxo e se o número é oficial. Sem isto, é um fluxo do Instagram. */
  canal?: Canal;
  oficial?: boolean;
  onSaved: () => void;
  onCancel: () => void;
}

/**
 * Editor em lista (IG.9b): cada passo é um cartão numerado; o desvio de botão e de condição é um seletor
 * ("Se clicar em X, ir para: Passo 3"), sem arrastar. Salvar publica uma versão nova (a mesma validação da publicação);
 * ligar continua só depois de simular, na lista.
 */
export function PassosEditor({ flowId, clientId, nome, midias, grafo, canal = 'instagram', oficial = false, onSaved, onCancel }: PassosEditorProps) {
  const lido = useMemo(() => lerGrafo(grafo, canal), [grafo, canal]);
  const whatsapp = canal === 'whatsapp';
  // Modelos aprovados do número oficial. null = ainda não lidos ou indisponíveis (a chave do backend está desligada).
  const [modelos, setModelos] = useState<ModeloAprovado[] | null>(null);
  const [truncado, setTruncado] = useState(false);
  // Só troca as palavras do gatilho se a pessoa mexer no campo; senão voltam exatamente como estavam (vírgula, espaço, repetição).
  const [palavrasEditadas, setPalavrasEditadas] = useState(false);
  const [modelosEstado, setModelosEstado] = useState<'carregando' | 'ok' | 'indisponivel'>(whatsapp && oficial ? 'carregando' : 'indisponivel');
  useEffect(() => {
    if (!whatsapp || !oficial) return;
    let vivo = true;
    apiFetch<{ oficial: boolean; modelos: ModeloAprovado[]; truncado?: boolean }>(`/api/automations/flows/${encodeURIComponent(flowId)}/whatsapp-templates`)
      .then((r) => { if (vivo) { setModelos(r.oficial ? r.modelos : null); setTruncado(r.truncado === true); setModelosEstado(r.oficial ? 'ok' : 'indisponivel'); } })
      .catch(() => { if (vivo) { setModelos(null); setModelosEstado('indisponivel'); } });
    return () => { vivo = false; };
  }, [flowId, whatsapp, oficial]);
  const ctx: ContextoEditor = useMemo(() => (whatsapp ? { canal, oficial, modelos, truncado } : CONTEXTO_IG), [whatsapp, canal, oficial, modelos, truncado]);
  const [palavras, setPalavras] = useState(lido.ok ? lido.palavras.join(', ') : '');
  const [passos, setPassos] = useState<Passo[]>(lido.ok ? lido.passos : []);
  const [posts, setPosts] = useState(() => (whatsapp ? undefined : escolhaDoFluxo({ grafo, gatilho: { midias } })));
  const [novoTipo, setNovoTipo] = useState<TipoPasso>('mensagem');
  const [tentou, setTentou] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [servidor, setServidor] = useState<{ geral: string[]; porPasso: Record<string, string[]> }>({ geral: [], porPasso: {} });
  const [aviso, setAviso] = useState('');

  if (!lido.ok) {
    return (
      <div style={cartao} role="alert">
        <p style={{ margin: 0 }}>{lido.motivo}</p>
        <div><Button type="button" onClick={onCancel}>Voltar</Button></div>
      </div>
    );
  }

  const erros = validarEditor(palavras, passos, ctx);
  if (!palavrasEditadas && lido.palavras.length > 0) delete erros.palavras;
  const semCaminho = passosSemCaminho(passos);
  const catalogo = catalogoDoCanal(ctx);
  const tipoNovo = catalogo.some((c) => c.tipo === novoTipo) ? novoTipo : catalogo[0]!.tipo;
  const muda = (f: (p: Passo[]) => Passo[]) => { setPassos(f); setServidor({ geral: [], porPasso: {} }); };

  const excluir = async (p: Passo, n: number) => {
    const qtd = apontamParaPasso(passos, p.id);
    if (qtd > 0) {
      const ok = await confirmDialog({
        title: `Excluir o passo ${n}?`,
        message: `${textoApontam(passos, p.id)} Esses caminhos passam a terminar. Excluir mesmo?`,
        confirmLabel: 'Excluir',
        tone: 'danger',
      });
      if (!ok) return;
    }
    muda((x) => remover(x, p.id));
    setAviso(`Passo ${n} excluído.`);
  };

  const trocar = (de: number, para: number) => {
    muda((x) => mover(x, de, para));
    setAviso(`Passo movido para a posição ${para + 1}.`);
  };

  const salvar = async () => {
    setTentou(true);
    if (!editorValido(erros) || erroDosPosts(posts)) { setAviso('Há campos com erro. Veja as mensagens em vermelho.'); return; }
    setSalvando(true);
    try {
      await apiFetch(`/api/automations/flows/${encodeURIComponent(flowId)}/publish`, {
        method: 'POST',
        body: { grafo: montarGrafo(flowId, palavrasParaSalvar(lido.palavras, palavras, palavrasEditadas), passos, ctx, midiasParaEnviar(posts)) },
      });
      toast('Versão nova salva. Simule antes de ligar.', 'success');
      onSaved();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'INVALID_GRAPH') {
        const lista = errosDoCorpo(e.data, e.message);
        const d = distribuirErrosDoServidor(lista, passos);
        if (d.geral.length === 0 && Object.keys(d.porPasso).length === 0) d.geral.push('O servidor recusou esta versão. Confira os passos.');
        setServidor(d);
        setAviso('O servidor recusou a versão. Veja as mensagens junto aos passos.');
      } else {
        toast(e instanceof ApiError ? mensagemDoErro(e.status, e.code) : mensagemDoErro(0), 'error');
      }
    } finally {
      setSalvando(false);
    }
  };

  const errosVisiveis = (p: Passo): string[] => [...(tentou ? erros.porPasso[p.id] ?? [] : []), ...(servidor.porPasso[p.id] ?? [])];
  const geral = [...(tentou ? erros.geral : []), ...servidor.geral];

  return (
    <form style={cartao} onSubmit={(e) => { e.preventDefault(); void salvar(); }} aria-label={`Passos de ${nome}`} noValidate>
      <div>
        <h3 style={{ margin: 0, fontSize: 'var(--fs-lg)' }}>Passos de "{nome}"</h3>
        <p style={mudo}>{whatsapp ? 'Os passos rodam de cima para baixo. Onde há condição, você escolhe para onde cada caminho vai.' : 'Os passos rodam de cima para baixo. Onde há botão ou condição, você escolhe para onde cada caminho vai.'}</p>
      </div>

      {!whatsapp && (
        <Field label="Palavras que a pessoa comenta" hint="Separe por vírgula. Maiúscula e acento não importam." error={tentou ? erros.palavras : undefined}>
          <input className="gfb-input" value={palavras} onChange={(e) => { setPalavras(e.target.value); setPalavrasEditadas(true); }} style={{ minHeight: 44 }} />
        </Field>
      )}
      {posts && <PostsSelector clientId={clientId} valor={posts} onChange={(v) => { setPosts(v); setServidor({ geral: [], porPasso: {} }); }} erro={tentou ? erroDosPosts(posts) : undefined} />}
      {whatsapp && lerPalavras(palavras).length === 0 && (
        <Field label="Palavra de ativação" hint="O motor exige ao menos uma palavra. Este fluxo é aberto pelo CRM, não por comentário." error={tentou ? erros.palavras : undefined}>
          <input className="gfb-input" value={palavras} onChange={(e) => { setPalavras(e.target.value); setPalavrasEditadas(true); }} style={{ minHeight: 44 }} />
        </Field>
      )}
      {whatsapp && (
        <p style={mudo}>
          {oficial
            ? `Número oficial do WhatsApp. ${TEXTO_MARGEM_JANELA}`
            : 'Chip do WhatsApp. Sem modelo da Meta: só recebe mensagem quem escreveu para o número nas últimas 24 h.'}
          {oficial && modelosEstado === 'carregando' && ' Carregando os modelos aprovados.'}
          {oficial && truncado && ' A lista de modelos veio incompleta: o modelo que você procura pode não aparecer.'}
          {oficial && modelosEstado === 'indisponivel' && ' A lista de modelos não está liberada para esta conta, então o passo de modelo não aparece.'}
        </p>
      )}

      <p role="status" aria-live="polite" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>{aviso}</p>

      {passos.length === 0 && <p style={mudo}>Nenhum passo ainda. Escolha um tipo abaixo e toque em Adicionar passo.</p>}

      <ol style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
        {passos.map((p, i) => (
          <li key={p.id} style={{ ...cartao, background: 'var(--bg-surface)' }} aria-label={`Passo ${i + 1}: ${nomeDoTipo(p.tipo, canal)}`}>
            <div style={{ ...linha, justifyContent: 'space-between' }}>
              <strong style={{ fontSize: 'var(--fs-base)' }}>Passo {i + 1}: {nomeDoTipo(p.tipo, canal)}</strong>
              <div style={linha}>
                <Button type="button" size="sm" style={alvo44} disabled={i === 0} aria-label={`Subir o passo ${i + 1}`} onClick={() => trocar(i, i - 1)}>Subir</Button>
                <Button type="button" size="sm" style={alvo44} disabled={i === passos.length - 1} aria-label={`Descer o passo ${i + 1}`} onClick={() => trocar(i, i + 1)}>Descer</Button>
                <Button type="button" size="sm" variant="danger" style={alvo44} aria-label={`Excluir o passo ${i + 1}`} onClick={() => void excluir(p, i + 1)}>Excluir</Button>
              </div>
            </div>

            <CamposDoPasso p={p} ctx={ctx} onChange={(m) => muda((x) => atualizar(x, p.id, m))}
              onAddBotao={() => muda((x) => acrescentarBotao(x, p.id))} onDelBotao={(k) => muda((x) => removerBotao(x, p.id, k))} />

            <Saidas passos={passos} indice={i} canal={canal} onChange={(chave, d) => muda((x) => atualizar(x, p.id, { saidas: { ...p.saidas, [chave]: d } }))} />

            {avisosDoPasso(p, ctx).map((m) => <p key={m} role="note" style={mudo}>{m}</p>)}
            {semCaminho.has(p.id) && <p style={mudo}>Nenhum caminho chega a este passo. Ele não vai rodar.</p>}
            {errosVisiveis(p).length > 0 && (
              <ul role="alert" style={{ margin: 0, paddingLeft: 'var(--space-4)' }}>
                {errosVisiveis(p).map((m) => <li key={m} style={erroEstilo}>{m}</li>)}
              </ul>
            )}
          </li>
        ))}
      </ol>

      <div style={{ ...linha, alignItems: 'flex-end' }}>
        <Field label="Tipo do novo passo" style={{ flex: '1 1 220px' }}>
          <select className="gfb-input" value={tipoNovo} onChange={(e) => setNovoTipo(e.target.value as TipoPasso)} style={{ minHeight: 44 }}>
            {catalogo.map((c) => <option key={c.tipo} value={c.tipo}>{c.nome}</option>)}
          </select>
        </Field>
        <Button type="button" style={alvo44} onClick={() => { muda((x) => acrescentar(x, tipoNovo)); setAviso(`Passo ${passos.length + 1} adicionado.`); }}>Adicionar passo</Button>
      </div>
      <p style={mudo}>{catalogo.find((c) => c.tipo === tipoNovo)?.ajuda}</p>

      {geral.length > 0 && (
        <ul role="alert" style={{ margin: 0, paddingLeft: 'var(--space-4)' }}>
          {geral.map((m) => <li key={m} style={erroEstilo}>{m}</li>)}
        </ul>
      )}

      <div style={linha}>
        <Button type="submit" variant="primary" style={alvo44} loading={salvando}>Salvar versão nova</Button>
        <Button type="button" style={alvo44} onClick={onCancel}>Cancelar</Button>
      </div>
      <p style={mudo}>Salvar cria uma versão nova. Para ligar, simule a versão na lista.</p>
    </form>
  );
}

function CamposDoPasso({ p, ctx, onChange, onAddBotao, onDelBotao }: {
  p: Passo;
  ctx: ContextoEditor;
  onChange: (m: Partial<Passo>) => void;
  onAddBotao: () => void;
  onDelBotao: (i: number) => void;
}) {
  const campo = { className: 'gfb-input', style: { minHeight: 44 } } as const;
  const texto = (rotulo: string, valor: string, set: (v: string) => void, dica?: string) => (
    <Field label={rotulo} hint={dica ?? `Até ${TEXTO_PASSO_MAX} caracteres. {{first_name}} vira o primeiro nome. Agora: ${Array.from(valor).length}/${TEXTO_PASSO_MAX}.`}>
      <textarea className="gfb-input" rows={3} value={valor} onChange={(e) => set(e.target.value)} />
    </Field>
  );
  switch (p.tipo) {
    case 'mensagem':
      if (ctx.canal === 'whatsapp') {
        return (
          <>
            {texto('Texto da mensagem', p.texto, (v) => onChange({ texto: v }))}
            {ctx.oficial && <ModeloCampos p={p} ctx={ctx} opcional onChange={onChange} />}
          </>
        );
      }
      return texto('Texto do Direct', p.texto, (v) => onChange({ texto: v }));
    case 'modelo':
      return <ModeloCampos p={p} ctx={ctx} onChange={onChange} />;
    case 'resposta_publica':
      return texto('Texto da resposta no comentário', p.texto, (v) => onChange({ texto: v }));
    case 'botoes':
      return (
        <>
          {texto('Texto acima dos botões', p.texto, (v) => onChange({ texto: v }))}
          {p.opcoes.map((o, k) => (
            <div key={k} style={{ ...linha, alignItems: 'flex-end' }}>
              <Field label={`Botão ${k + 1}`} hint={`${Array.from(o).length}/${BOTAO_MAX}`} style={{ flex: '1 1 180px' }}>
                <input {...campo} value={o} onChange={(e) => onChange({ opcoes: p.opcoes.map((x, j) => (j === k ? e.target.value : x)) })} />
              </Field>
              <Button type="button" size="sm" style={alvo44} disabled={p.opcoes.length <= 1} aria-label={`Remover o botão ${k + 1}`} onClick={() => onDelBotao(k)}>Remover</Button>
            </div>
          ))}
          {p.opcoes.length < BOTOES_QTD_MAX && <div><Button type="button" size="sm" style={alvo44} onClick={onAddBotao}>Adicionar botão</Button></div>}
        </>
      );
    case 'pedir_dado':
      return (
        <>
          {texto('Pergunta', p.texto, (v) => onChange({ texto: v }))}
          {texto('Texto ao repetir a pergunta (opcional)', p.textoInvalido, (v) => onChange({ textoInvalido: v }), 'Só é usado se o caminho "Se a resposta não servir" voltar para este passo.')}
          <Field label="O que pedir">
            <select {...campo} value={p.dado} onChange={(e) => onChange({ dado: e.target.value as Passo['dado'] })}>
              <option value="email">E-mail</option>
              <option value="telefone">Telefone</option>
              <option value="texto">Texto livre</option>
            </select>
          </Field>
          <Field label="Guardar a resposta no campo" hint="Nome do campo do contato, por exemplo email.">
            <input {...campo} value={p.campo} onChange={(e) => onChange({ campo: e.target.value })} />
          </Field>
        </>
      );
    case 'espera':
      return (
        <Field label="Esperar quantas horas" hint={`Número inteiro, de 1 a ${ctx.canal === 'whatsapp' ? ESPERA_HORAS_MAX_WA : ESPERA_HORAS_MAX}.${ctx.canal === 'whatsapp' && ctx.oficial ? ' Depois de 24 h sem resposta da pessoa, a janela fecha e só sai modelo.' : ''}`}>
          <input {...campo} inputMode="numeric" value={p.horas} onChange={(e) => onChange({ horas: e.target.value })} />
        </Field>
      );
    case 'condicao':
      return (
        <>
          <Field label="Verificar">
            <select {...campo} value={p.condTipo} onChange={(e) => onChange({ condTipo: e.target.value as CondTipo, condValor: valorInicialCondicao(e.target.value as CondTipo) })}>
              {(ctx.canal === 'whatsapp' ? CONDICOES_WA : CONDICOES_WA.slice(0, 2)).map((c) => <option key={c.tipo} value={c.tipo}>{c.nome}</option>)}
            </select>
          </Field>
          {(p.condTipo === 'etiqueta' || p.condTipo === 'campo') && (
            <Field label={p.condTipo === 'etiqueta' ? 'Nome da etiqueta' : 'Nome do campo'}>
              <input {...campo} value={p.condValor} onChange={(e) => onChange({ condValor: e.target.value })} />
            </Field>
          )}
          {p.condTipo === 'etapa' && (
            <Field label="Etapa do funil">
              <select {...campo} value={p.condValor} onChange={(e) => onChange({ condValor: e.target.value })}>
                {ETAPAS_CONDICAO.map((x) => <option key={x} value={x}>{NOME_ETAPA[x] ?? x}</option>)}
              </select>
            </Field>
          )}
          {p.condTipo === 'origem' && (
            <Field label="Origem do lead">
              <select {...campo} value={p.condValor} onChange={(e) => onChange({ condValor: e.target.value })}>
                {ORIGENS.map((x) => <option key={x} value={x}>{NOME_ORIGEM[x] ?? x}</option>)}
              </select>
            </Field>
          )}
          {p.condTipo === 'horario' && (
            <>
              <div style={{ ...linha, alignItems: 'flex-end' }}>
                <Field label="Das (hora)" hint="0 a 23" style={{ flex: '1 1 120px' }}><input {...campo} inputMode="numeric" value={p.horaDe} onChange={(e) => onChange({ horaDe: e.target.value })} /></Field>
                <Field label="Até (hora)" hint="1 a 24" style={{ flex: '1 1 120px' }}><input {...campo} inputMode="numeric" value={p.horaAte} onChange={(e) => onChange({ horaAte: e.target.value })} /></Field>
              </div>
              <fieldset style={{ border: 0, margin: 0, padding: 0 }}>
                <legend style={mudo}>Dias da semana (sem marcar, vale todos os dias). Horário de Brasília.</legend>
                <div style={linha}>
                  {DIAS_SEMANA.map((nomeDia, d) => (
                    <label key={d} style={{ ...linha, minHeight: 44 }}>
                      <input type="checkbox" checked={p.dias.includes(d)} onChange={(e) => onChange({ dias: e.target.checked ? [...p.dias, d] : p.dias.filter((x) => x !== d) })} />
                      {nomeDia}
                    </label>
                  ))}
                </div>
              </fieldset>
            </>
          )}
          {p.condTipo === 'janela' && <p style={mudo}>Sim quando a pessoa escreveu para o número nas últimas 24 h. Atenção: o texto livre fecha 10 minutos antes, então nos últimos 10 minutos o ramo "sim" ainda pode não mandar texto. Use texto no ramo aberto e modelo no fechado.</p>}
          {p.condTipo === 'descadastrado' && <p style={mudo}>Sim quando a pessoa pediu para sair das mensagens.</p>}
        </>
      );
    case 'etiqueta':
      return (
        <>
          <Field label="Ação">
            <select {...campo} value={p.acao} onChange={(e) => onChange({ acao: e.target.value as Passo['acao'] })}>
              <option value="adicionar">Colocar a etiqueta</option>
              <option value="remover">Tirar a etiqueta</option>
            </select>
          </Field>
          <Field label="Nome da etiqueta"><input {...campo} value={p.etiqueta} onChange={(e) => onChange({ etiqueta: e.target.value })} /></Field>
        </>
      );
    case 'campo':
      return (
        <>
          <Field label="Nome do campo"><input {...campo} value={p.campo} onChange={(e) => onChange({ campo: e.target.value })} /></Field>
          <Field label="Valor a gravar"><input {...campo} value={p.valor} onChange={(e) => onChange({ valor: e.target.value })} /></Field>
        </>
      );
    case 'humano':
      return (
        <Field label="Nota para a equipe (opcional)" hint="A equipe vê esta nota quando assume a conversa.">
          <textarea className="gfb-input" rows={2} value={p.nota} onChange={(e) => onChange({ nota: e.target.value })} />
        </Field>
      );
    case 'mover_etapa':
      return (
        <Field label="Mover o lead para a etapa">
          <select {...campo} value={p.etapa} onChange={(e) => onChange({ etapa: e.target.value })}>
            {ETAPAS.map((e) => <option key={e} value={e}>{NOME_ETAPA[e] ?? e}</option>)}
          </select>
        </Field>
      );
    case 'criar_tarefa':
      return (
        <Field label="Título da tarefa" hint={`Até ${TITULO_TAREFA_MAX} caracteres.`}>
          <input {...campo} value={p.titulo} onChange={(e) => onChange({ titulo: e.target.value })} />
        </Field>
      );
    default:
      return <p style={mudo}>Este passo não tem campos para preencher.</p>;
  }
}

const valorInicialCondicao = (t: CondTipo): string => (t === 'etapa' ? 'NOVO' : t === 'origem' ? 'ORGANIC' : '');

/** Escolha do modelo aprovado, valores das variáveis e o que fazer quando o passo não pode sair. */
function ModeloCampos({ p, ctx, opcional = false, onChange }: { p: Passo; ctx: ContextoEditor; opcional?: boolean; onChange: (m: Partial<Passo>) => void }) {
  const campo = { className: 'gfb-input', style: { minHeight: 44 } } as const;
  const lista = ctx.modelos ?? [];
  const chave = p.modeloNome ? `${p.modeloNome}|${p.modeloIdioma}` : '';
  const atual = lista.find((m) => m.nome === p.modeloNome && m.idioma === p.modeloIdioma);
  const escolher = (v: string) => {
    if (!v) { onChange({ modeloNome: '', modeloIdioma: '', modeloValores: [] }); return; }
    const [nome, idioma] = [v.slice(0, v.lastIndexOf('|')), v.slice(v.lastIndexOf('|') + 1)];
    const m = lista.find((x) => x.nome === nome && x.idioma === idioma);
    onChange({ modeloNome: nome, modeloIdioma: idioma, modeloValores: (m?.variaveis ?? []).map((_, i) => p.modeloValores[i] ?? '') });
  };
  const qtd = atual ? atual.variaveis.length : p.modeloValores.length;
  return (
    <>
      <Field label={opcional ? 'Modelo de reserva (sai se a janela de 24 h estiver fechada)' : 'Modelo aprovado'} hint={opcional ? 'Opcional. Sem modelo, fora da janela este texto não sai.' : 'Só aparecem modelos aprovados pela Meta para este número.'}>
        <select {...campo} value={chave} onChange={(e) => escolher(e.target.value)}>
          <option value="">{opcional ? 'Nenhum' : 'Escolha um modelo'}</option>
          {chave && !atual && ctx.modelos && <option value={chave}>{rotuloModeloForaDaLista(p.modeloNome, p.modeloIdioma, ctx.truncado === true)}</option>}
          {chave && !ctx.modelos && <option value={chave}>{`${p.modeloNome} (${p.modeloIdioma})`}</option>}
          {lista.map((m) => <option key={`${m.nome}|${m.idioma}`} value={`${m.nome}|${m.idioma}`}>{`${m.nome} (${m.idioma}), ${m.categoria === 'MARKETING' ? 'marketing' : 'utilidade'}`}</option>)}
        </select>
      </Field>
      {atual && atual.corpo && <p style={{ ...mudo, whiteSpace: 'pre-wrap' }}>Texto do modelo: {atual.corpo}</p>}
      {chave && Array.from({ length: qtd }, (_, i) => (
        <Field key={i} label={`Valor de ${atual?.variaveis[i] ?? `variável ${i + 1}`}`} hint={`Escreva o texto ou use {{first_name}} ou {{username}}. Até ${VALOR_MODELO_MAX} caracteres.`}>
          <input {...campo} value={p.modeloValores[i] ?? ''} onChange={(e) => onChange({ modeloValores: Array.from({ length: qtd }, (_, k) => (k === i ? e.target.value : p.modeloValores[k] ?? '')) })} />
        </Field>
      ))}
      {ctx.oficial && (
        <Field label={p.tipo === 'mensagem' ? 'Se o texto não puder sair (janela fechada e sem modelo)' : 'Se o modelo não puder sair'}>
          <select {...campo} value={p.semModelo} onChange={(e) => onChange({ semModelo: e.target.value as Passo['semModelo'] })}>
            <option value="parar">Parar a automação</option>
            <option value="seguir">Pular este passo e seguir</option>
          </select>
        </Field>
      )}
    </>
  );
}

function Saidas({ passos, indice, canal, onChange }: { passos: Passo[]; indice: number; canal: Canal; onChange: (chave: string, d: Destino) => void }) {
  const p = passos[indice]!;
  const chaves = rotulosDoPasso(p);
  if (chaves.length === 0) {
    return <p style={mudo}>{ehTerminal(p.tipo) ? 'Termina aqui. A equipe atende a partir daqui.' : 'Termina aqui.'}</p>;
  }
  return (
    <>
      {chaves.map((r) => {
        const proximo = passos[indice + 1];
        return (
          <Field key={r} label={`${textoDoRotulo(p, r)}, ir para:`}>
            <select className="gfb-input" style={{ minHeight: 44 }} value={r === 'proximo' && !proximo && p.saidas[r] === '@fim' ? '@proximo' : p.saidas[r] ?? '@fim'} onChange={(e) => onChange(r, e.target.value)}>
              {r === 'proximo' && <option value="@proximo">{proximo ? `Passo ${indice + 2} (o próximo)` : 'Termina aqui'}</option>}
              {r === 'outro' && <option value="@espera">Continua esperando a resposta</option>}
              {passos.map((o, k) => (o.id === p.id && p.tipo !== 'pedir_dado'
                ? null
                : <option key={o.id} value={o.id}>{`Passo ${k + 1}: ${nomeDoTipo(o.tipo, canal)}`}</option>))}
              {!(r === 'proximo' && !proximo) && <option value="@fim">Termina aqui</option>}
            </select>
          </Field>
        );
      })}
    </>
  );
}
