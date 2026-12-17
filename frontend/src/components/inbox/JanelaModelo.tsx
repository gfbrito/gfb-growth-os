import { useId } from 'react';
import { Clock, Send } from 'lucide-react';
import { Button } from '../ui/Button';
import {
  chaveModelo,
  previaCorpo,
  rotuloModelo,
  rotuloVariavel,
  textoJanela,
  type JanelaCalculada,
  type ModeloEscolha,
} from './inboxJanela';

/** Faixa com a situação da janela de 24 h da conversa do número oficial (3.1c). */
export function FaixaJanela({ janela, agora }: { janela: JanelaCalculada; agora: number }) {
  const t = textoJanela(janela, agora);
  const aviso = janela.estado !== 'aberta' || janela.fechandoEmBreve;
  return (
    <div
      role="status"
      className={`gfb-inbox__janela ${aviso ? 'gfb-inbox__janela--aviso' : ''}`}
      data-estado={janela.estado}
    >
      <Clock size={16} aria-hidden="true" />
      <span>
        <strong>{t.titulo}.</strong> {t.detalhe}
      </span>
    </div>
  );
}

/** Faixa de erro da consulta da janela, com nova tentativa. */
export function FaixaErroJanela({ texto, onTentar }: { texto: string; onTentar: () => void }) {
  return (
    <div role="alert" className="gfb-inbox__janela gfb-inbox__janela--aviso">
      <Clock size={16} aria-hidden="true" />
      <span>{texto}</span>
      <Button type="button" variant="secondary" onClick={onTentar}>
        Tentar de novo
      </Button>
    </div>
  );
}

export interface EscolhaModeloProps {
  modelos: readonly ModeloEscolha[];
  escolhida: string;
  valores: readonly string[];
  enviando: boolean;
  erro: string | null;
  onEscolher: (chave: string) => void;
  onValor: (indice: number, valor: string) => void;
  onEnviar: () => void;
}

/** Escolha do modelo aprovado e preenchimento das variáveis, no lugar do texto livre com a janela fechada. */
export function EscolhaModelo({ modelos, escolhida, valores, enviando, erro, onEscolher, onValor, onEnviar }: EscolhaModeloProps) {
  const uid = useId();
  const modelo = modelos.find((m) => chaveModelo(m) === escolhida);
  if (modelos.length === 0) {
    return (
      <div className="gfb-inbox__modelo" role="group" aria-label="Modelo aprovado">
        <p className="gfb-inbox__modelo-vazio">
          Nenhum modelo aprovado disponível para este número. Peça à agência para sincronizar os modelos.
        </p>
      </div>
    );
  }
  return (
    <form
      className="gfb-inbox__modelo"
      aria-label="Enviar modelo aprovado"
      onSubmit={(e) => {
        e.preventDefault();
        onEnviar();
      }}
    >
      <label htmlFor={`${uid}-modelo`} className="gfb-inbox__modelo-label">
        Modelo aprovado
      </label>
      <select
        id={`${uid}-modelo`}
        className="gfb-inbox__select"
        value={escolhida}
        onChange={(e) => onEscolher(e.target.value)}
      >
        <option value="">Escolha um modelo</option>
        {modelos.map((m) => (
          <option key={chaveModelo(m)} value={chaveModelo(m)}>
            {rotuloModelo(m)}
          </option>
        ))}
      </select>
      {modelo && (
        <>
          {modelo.variaveis.map((v, i) => (
            <div key={`${v.componente}-${v.indice ?? ''}-${v.nome ?? v.posicao}-${i}`} className="gfb-inbox__modelo-campo">
              <label htmlFor={`${uid}-v${i}`}>{rotuloVariavel(v, i)}</label>
              <input
                id={`${uid}-v${i}`}
                type="text"
                className="gfb-inbox__composer-input"
                value={valores[i] ?? ''}
                maxLength={500}
                onChange={(e) => onValor(i, e.target.value)}
              />
            </div>
          ))}
          <div className="gfb-inbox__modelo-previa" aria-label="Prévia do texto principal do modelo">
            <strong>Prévia só do texto principal.</strong>{' '}
            {modelo.variaveis.some((v) => v.componente !== 'body')
              ? 'O título e os botões seguem o modelo aprovado, com os valores que você preencheu.'
              : null}
            <div>{previaCorpo(modelo, valores)}</div>
          </div>
        </>
      )}
      {erro && (
        <div role="alert" className="gfb-inbox__modelo-erro">
          {erro}
        </div>
      )}
      <Button type="submit" variant="primary" disabled={!modelo || enviando} aria-label="Enviar modelo">
        <Send size={16} aria-hidden="true" /> {enviando ? 'Enviando' : 'Enviar modelo'}
      </Button>
    </form>
  );
}
