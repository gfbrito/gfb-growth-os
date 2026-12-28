/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Abas do portal do cliente liberadas neste build, separadas por vírgula (ver src/config/tabs.ts). */
  readonly VITE_ENABLED_TABS?: string;
  /** "1" mostra o funil de leads no celular como lista agrupada por etapa (ver funilModo.ts). */
  readonly VITE_LEADS_FUNIL_LISTA_CELULAR?: string;
  /** "1" mostra a janela de aceite dos termos ao usuário do cliente (ver legal/termsAccept.ts). */
  readonly VITE_TERMS_ACCEPT_MODAL?: string;
  /** "1" liga a caixa de entrada da 3.1a (lista e conversa lado a lado em 1280 px, gaveta de lead e ações da 2.1). */
  readonly VITE_INBOX_31A_ENABLED?: string;
  /** "1" liga a caixa de entrada no celular da 3.1b (telas separadas até 768 px, Voltar, alvo de 44 px). Exige a 3.1a ligada. */
  readonly VITE_INBOX_31B_ENABLED?: string;
  /** "1" mostra, na conversa de número oficial, se a janela de 24 h está aberta e a escolha de modelo aprovado quando fechou (3.1c). Exige a 3.1a ligada e INBOX_WINDOW_TEMPLATE_ENABLED no backend. */
  readonly VITE_INBOX_31C_ENABLED?: string;
  /** "1" liga o canal de eventos da caixa (3.2e, useInboxEvents): EventSource, pausa com a aba oculta, sem polling de 15 s com o canal vivo. Exige INBOX_SSE_ENABLED=1 no backend; sem a chave, polling de hoje. */
  readonly VITE_INBOX_32E_ENABLED?: string;
  /** "1" mostra o diagnóstico da conexão do Instagram na aba Integrações do cliente (IG.1b, só agência). */
  readonly VITE_IG_CONNECTION_DIAGNOSTIC_ENABLED?: string;
  /** "1" mostra a aba Automações do Instagram (IG.9a): lista Ligado/Desligado, formulário mínimo e ativação só depois de simular. */
  readonly VITE_IG_AUTOMATIONS_UI_ENABLED?: string;
  readonly VITE_IG_DM_INBOX_UI_ENABLED?: string;
  readonly VITE_IG_FLOW_EDITOR_ENABLED?: string;
  readonly VITE_WA_FLOW_EDITOR_ENABLED?: string;
  readonly VITE_IG_SENDS_CONTROL_UI_ENABLED?: string;
  /** "1" mostra a seção Sugestões da IA na aba Automações (6.11): lista, editar, aprovar e rejeitar. */
  readonly VITE_AI_SUGGESTIONS_REVIEW_ENABLED?: string;
  readonly VITE_AI_QUALIFY_UI_ENABLED?: string;
  readonly VITE_AI_COMMENT_REPLY_ENABLED?: string;
  /** "1" (6.8/2) mostra na conversa da caixa a sugestão de resposta da IA, só para a agência; padrão desligado. */
  readonly VITE_AI_WHATSAPP_SUGGEST_ENABLED?: string;
  /** "1" mostra na aba Automações os contatos (etiquetas, campos, histórico por contato, CSV) e os contadores de 7 dias (IG.9c). */
  readonly VITE_IG_CONTACTS_ENABLED?: string;
  /** "1" mostra o "?" de ajuda por papel nas telas da caixa de entrada (3.8/1, ver src/ajuda). */
  readonly VITE_HELP_BY_ROLE_ENABLED?: string;
  /** 6.6/2: só "1" mostra a tela Base da IA. */
  readonly VITE_AI_KNOWLEDGE_UI_ENABLED?: string;
  /** 1C.2: só "1" mostra a página /conectar (Cadastro Incorporado do WhatsApp). Precisa de WHATSAPP_CONNECTION_START_ENABLED no backend. */
  readonly VITE_WHATSAPP_CONNECT_UI_ENABLED?: string;
  /** 1C.7: "1" mostra no painel e em /conectar de quem são o número e as conversas. */
  readonly VITE_WHATSAPP_POSSE_ENABLED?: string;
  /** 1C.7: "1" mostra o aviso de limpeza ao desconectar. Manter desligada até a limpeza existir. */
  readonly VITE_WHATSAPP_LIMPEZA_AVISO_ENABLED?: string;
  /** 1C.2: ID do app da Meta (público). Sem ele a página /conectar mostra o erro e não carrega o SDK. */
  readonly VITE_WHATSAPP_META_APP_ID?: string;
  /** 1C.2: ID da configuração do Cadastro Incorporado (Login do Facebook para Empresas). */
  readonly VITE_WHATSAPP_META_CONFIG_ID?: string;
  /** 1C.2: versão da API da Meta no FB.init (ex.: v23.0). */
  readonly VITE_WHATSAPP_META_GRAPH_VERSION?: string;
}
