import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, apiFetch } from '../api'
import {
  TEXTOS, coletaVazia, conectarUiLigada, corpoConclusao, lerClienteDaUrl, lerCodigoMeta, lerConfigMeta,
  lerEventoSignup, mensagemErroApi, travaEnvio, origemMetaValida, pronta, type Coleta,
} from './conectar'
import { linhasConectar } from '../components/whatsapp/posse'
import { carregarSdk } from './sdk'

type Fase = 'inicio' | 'gerando' | 'codigo' | 'meta' | 'concluindo' | 'ok' | 'erro'

/** Página /conectar: Cadastro Incorporado do WhatsApp (Meta). Fica atrás de VITE_WHATSAPP_CONNECT_UI_ENABLED e do backend. */
export function ConectarPage() {
  const ligada = conectarUiLigada()
  const cfg = lerConfigMeta()
  const clientId = lerClienteDaUrl(window.location.search)
  const posse = linhasConectar()
  const [fase, setFase] = useState<Fase>('inicio')
  const [aviso, setAviso] = useState('')
  const [sdkPronto, setSdkPronto] = useState(false)
  const [sdkErro, setSdkErro] = useState(false)
  const codigo = useRef<string | null>(null)
  const coleta = useRef<Coleta>(coletaVazia())
  const abertaMeta = useRef(false)
  const trava = useRef(travaEnvio())

  const bloqueio = !ligada ? TEXTOS.indisponivel : !clientId ? TEXTOS.semCliente : !cfg.ok ? TEXTOS.semConfig : null

  useEffect(() => {
    if (bloqueio || !cfg.ok) return
    let vivo = true
    carregarSdk(cfg.config).then(() => vivo && setSdkPronto(true), () => vivo && setSdkErro(true))
    return () => { vivo = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bloqueio])

  const concluir = useCallback(async () => {
    if (!codigo.current || !clientId) return
    const corpo = corpoConclusao(codigo.current, clientId, coleta.current)
    if (!corpo) return
    if (!trava.current.pegar()) return // FINISH repetido com o POST pendente não reenvia o código de uso único
    setFase('concluindo')
    try {
      await apiFetch('/api/whatsapp/connection/complete', { method: 'POST', body: corpo })
      codigo.current = null
      setFase('ok')
    } catch (e) {
      codigo.current = null // o código é de uso único: gastou, gera outro
      setAviso(e instanceof ApiError ? mensagemErroApi(e.status, e.message) : TEXTOS.erroMeta)
      setFase('erro')
    } finally {
      trava.current.soltar()
    }
  }, [clientId])

  // Mensagem do popup da Meta: só vale com origem facebook.com e depois de abrirmos o popup (event.source não é conferido: o SDK não entrega a janela).
  useEffect(() => {
    if (bloqueio) return
    const onMsg = (ev: MessageEvent) => {
      if (!origemMetaValida(ev.origin) || !abertaMeta.current) return
      const e = lerEventoSignup(ev.data)
      if (!e) return
      if (e.tipo === 'finish') {
        coleta.current.evento = e
        if (pronta(coleta.current)) void concluir()
      } else if (e.tipo === 'cancel') {
        abertaMeta.current = false
        setAviso(`${TEXTOS.canceladoPre}${e.etapa ? ` (etapa: ${e.etapa})` : ''}. ${TEXTOS.canceladoPos}`)
        setFase('codigo')
      } else {
        abertaMeta.current = false
        setAviso(TEXTOS.erroMeta)
        setFase('erro')
      }
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [bloqueio, concluir])

  const gerar = async () => {
    if (!clientId) return
    setAviso('')
    setFase('gerando')
    try {
      const r = await apiFetch<{ codigo: string }>('/api/whatsapp/connection/start', { method: 'POST', body: { clientId } })
      codigo.current = r.codigo
      coleta.current = coletaVazia()
      setFase('codigo')
    } catch (e) {
      setAviso(e instanceof ApiError ? mensagemErroApi(e.status, e.message) : TEXTOS.erroMeta)
      setFase('erro')
    }
  }

  // FB.login precisa rodar direto no clique (senão o navegador bloqueia o popup); por isso o código é gerado antes, em outro botão.
  const abrirMeta = () => {
    if (!cfg.ok || !window.FB) return
    setAviso('')
    coleta.current = coletaVazia()
    abertaMeta.current = true
    setFase('meta')
    // O FB.login não devolve a janela do popup, então não dá para comparar event.source: valem a origem facebook.com e o popup em aberto.
    window.FB.login(
      (r) => {
        const c = lerCodigoMeta(r.authResponse)
        if (!c) return // cancelado: quem avisa é o evento CANCEL
        coleta.current.codigoMeta = c
        if (pronta(coleta.current)) void concluir()
      },
      { config_id: cfg.config.configId, response_type: 'code', override_default_response_type: true, extras: { setup: {} } },
    )
  }

  const recomecar = () => { setAviso(''); setFase('inicio') }

  return (
    <main className="conectar">
      <section className="conectar__card" aria-live="polite">
        <h1>{TEXTOS.titulo}</h1>
        {bloqueio && <p className="conectar__erro" role="alert">{bloqueio}</p>}
        {bloqueio && !cfg.ok && ligada && (
          <p className="conectar__erro">Faltando no build: {cfg.faltando.join(', ')}</p>
        )}
        {!bloqueio && (
          <>
            {(fase === 'inicio' || fase === 'gerando') && <p>{TEXTOS.intro}</p>}
            {(fase === 'inicio' || fase === 'gerando') && posse && (
              <>
                <p><strong>{posse.deQuem}</strong></p>
                <p>{posse.desconexao}</p>
              </>
            )}
            {sdkErro && <p className="conectar__erro" role="alert">{TEXTOS.sdkFalhou}</p>}
            {fase === 'codigo' && <p>{TEXTOS.codigoPronto}</p>}
            {fase === 'meta' && <p>{TEXTOS.aguardando}</p>}
            {fase === 'concluindo' && <p>{TEXTOS.concluindo}</p>}
            {fase === 'ok' && <p className="conectar__ok" role="status">{TEXTOS.sucesso}</p>}
            {aviso && <p className="conectar__erro" role="alert">{aviso}</p>}
            <div className="conectar__acoes">
              {(fase === 'inicio' || fase === 'gerando') && (
                <button type="button" className="o-btn o-btn--primary" disabled={fase === 'gerando' || !sdkPronto} onClick={gerar}>
                  {fase === 'gerando' ? TEXTOS.gerando : sdkPronto ? TEXTOS.passo1 : TEXTOS.carregandoSdk}
                </button>
              )}
              {fase === 'codigo' && (
                <button type="button" className="o-btn o-btn--primary" disabled={!sdkPronto} onClick={abrirMeta}>{TEXTOS.passo2}</button>
              )}
              {fase === 'erro' && <button type="button" className="o-btn o-btn--primary" onClick={recomecar}>{TEXTOS.tentarDeNovo}</button>}
              <a className="o-btn" href="/">{TEXTOS.voltar}</a>
            </div>
          </>
        )}
        {bloqueio && <div className="conectar__acoes"><a className="o-btn" href="/">{TEXTOS.voltar}</a></div>}
      </section>
    </main>
  )
}
