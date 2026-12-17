import { useMemo, useState } from 'react';
import { ApiError, apiFetch } from '../../api';
import { Button } from '../ui/Button';
import { confirmDialog } from '../ui/ConfirmDialog';
import { Field } from '../ui/Field';
import { toast } from '../ui/Toast';
import { lerPalavras, mensagemDoErro } from './automacoes';
import {
  BOTAO_MAX, BOTOES_QTD_MAX, CATALOGO, ESPERA_HORAS_MAX, ETAPAS, TEXTO_PASSO_MAX, TITULO_TAREFA_MAX,
  NOME_ETAPA, acrescentar, acrescentarBotao, apontamParaPasso, atualizar, distribuirErrosDoServidor, editorValido, ehTerminal, errosDoCorpo,
  lerGrafo, montarGrafo, mover, nomeDoTipo, passosSemCaminho, remover, removerBotao, rotulosDoPasso, textoApontam,
  textoDoRotulo, validarEditor, type Destino, type Passo, type TipoPasso,
} from './passos';

const cartao = { padding: 'var(--space-4)', border: '1px solid var(--border-default, #334155)', borderRadius: 'var(--radius-md, 8px)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' } as const;
const mudo = { margin: 0, color: 'var(--text-muted)', fontSize: 'var(--fs-sm)', lineHeight: 1.5 } as const;
const erroEstilo = { margin: 0, color: 'var(--accent-rose, #dc2626)', fontSize: 'var(--fs-sm)', lineHeight: 1.5 } as const;
const alvo44 = { minHeight: 44, minWidth: 44 } as const;
const linha = { display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' } as const;

export interface PassosEditorProps {
  flowId: string;
  nome: string;
  /** Grafo da versão alvo, como a lista devolve. */
  grafo: unknown;
  onSaved: () => void;
  onCancel: () => void;
}

/**
 * Editor em lista (IG.9b): cada passo é um cartão numerado; o desvio de botão e de condição é um seletor
 * ("Se clicar em X, ir para: Passo 3"), sem arrastar. Salvar publica uma versão nova (a mesma validação da publicação);
 * ligar continua só depois de simular, na lista.
 */
export function PassosEditor({ flowId, nome, grafo, onSaved, onCancel }: PassosEditorProps) {
  const lido = useMemo(() => lerGrafo(grafo), [grafo]);
  const [palavras, setPalavras] = useState(lido.ok ? lido.palavras.join(', ') : '');
  const [passos, setPassos] = useState<Passo[]>(lido.ok ? lido.passos : []);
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

  const erros = validarEditor(palavras, passos);
  const semCaminho = passosSemCaminho(passos);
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
    if (!editorValido(erros)) { setAviso('Há campos com erro. Veja as mensagens em vermelho.'); return; }
    setSalvando(true);
    try {
      await apiFetch(`/api/automations/flows/${encodeURIComponent(flowId)}/publish`, {
        method: 'POST',
        body: { grafo: montarGrafo(flowId, lerPalavras(palavras), passos) },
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
        <p style={mudo}>Os passos rodam de cima para baixo. Onde há botão ou condição, você escolhe para onde cada caminho vai.</p>
      </div>

      <Field label="Palavras que a pessoa comenta" hint="Separe por vírgula. Maiúscula e acento não importam." error={tentou ? erros.palavras : undefined}>
        <input className="gfb-input" value={palavras} onChange={(e) => setPalavras(e.target.value)} style={{ minHeight: 44 }} />
      </Field>

      <p role="status" aria-live="polite" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>{aviso}</p>

      {passos.length === 0 && <p style={mudo}>Nenhum passo ainda. Escolha um tipo abaixo e toque em Adicionar passo.</p>}

      <ol style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
        {passos.map((p, i) => (
          <li key={p.id} style={{ ...cartao, background: 'var(--bg-surface)' }} aria-label={`Passo ${i + 1}: ${nomeDoTipo(p.tipo)}`}>
            <div style={{ ...linha, justifyContent: 'space-between' }}>
              <strong style={{ fontSize: 'var(--fs-base)' }}>Passo {i + 1}: {nomeDoTipo(p.tipo)}</strong>
              <div style={linha}>
                <Button type="button" size="sm" style={alvo44} disabled={i === 0} aria-label={`Subir o passo ${i + 1}`} onClick={() => trocar(i, i - 1)}>Subir</Button>
                <Button type="button" size="sm" style={alvo44} disabled={i === passos.length - 1} aria-label={`Descer o passo ${i + 1}`} onClick={() => trocar(i, i + 1)}>Descer</Button>
                <Button type="button" size="sm" variant="danger" style={alvo44} aria-label={`Excluir o passo ${i + 1}`} onClick={() => void excluir(p, i + 1)}>Excluir</Button>
              </div>
            </div>

            <CamposDoPasso p={p} onChange={(m) => muda((x) => atualizar(x, p.id, m))}
              onAddBotao={() => muda((x) => acrescentarBotao(x, p.id))} onDelBotao={(k) => muda((x) => removerBotao(x, p.id, k))} />

            <Saidas passos={passos} indice={i} onChange={(chave, d) => muda((x) => atualizar(x, p.id, { saidas: { ...p.saidas, [chave]: d } }))} />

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
          <select className="gfb-input" value={novoTipo} onChange={(e) => setNovoTipo(e.target.value as TipoPasso)} style={{ minHeight: 44 }}>
            {CATALOGO.map((c) => <option key={c.tipo} value={c.tipo}>{c.nome}</option>)}
          </select>
        </Field>
        <Button type="button" style={alvo44} onClick={() => { muda((x) => acrescentar(x, novoTipo)); setAviso(`Passo ${passos.length + 1} adicionado.`); }}>Adicionar passo</Button>
      </div>
      <p style={mudo}>{CATALOGO.find((c) => c.tipo === novoTipo)?.ajuda}</p>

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

function CamposDoPasso({ p, onChange, onAddBotao, onDelBotao }: {
  p: Passo;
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
      return texto('Texto do Direct', p.texto, (v) => onChange({ texto: v }));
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
        <Field label="Esperar quantas horas" hint={`Número inteiro, de 1 a ${ESPERA_HORAS_MAX}.`}>
          <input {...campo} inputMode="numeric" value={p.horas} onChange={(e) => onChange({ horas: e.target.value })} />
        </Field>
      );
    case 'condicao':
      return (
        <>
          <Field label="Verificar">
            <select {...campo} value={p.condTipo} onChange={(e) => onChange({ condTipo: e.target.value as Passo['condTipo'] })}>
              <option value="etiqueta">Se o contato tem a etiqueta</option>
              <option value="campo">Se o contato tem o campo preenchido</option>
            </select>
          </Field>
          <Field label={p.condTipo === 'etiqueta' ? 'Nome da etiqueta' : 'Nome do campo'}>
            <input {...campo} value={p.condValor} onChange={(e) => onChange({ condValor: e.target.value })} />
          </Field>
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

function Saidas({ passos, indice, onChange }: { passos: Passo[]; indice: number; onChange: (chave: string, d: Destino) => void }) {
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
                : <option key={o.id} value={o.id}>{`Passo ${k + 1}: ${nomeDoTipo(o.tipo)}`}</option>))}
              {!(r === 'proximo' && !proximo) && <option value="@fim">Termina aqui</option>}
            </select>
          </Field>
        );
      })}
    </>
  );
}
