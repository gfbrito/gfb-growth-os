/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Abas do portal do cliente liberadas neste build, separadas por vírgula (ver src/config/tabs.ts). */
  readonly VITE_ENABLED_TABS?: string;
  /** "1" mostra o funil de leads no celular como lista agrupada por etapa (ver funilModo.ts). */
  readonly VITE_LEADS_FUNIL_LISTA_CELULAR?: string;
  /** "1" mostra a janela de aceite dos termos ao usuário do cliente (ver legal/termsAccept.ts). */
  readonly VITE_TERMS_ACCEPT_MODAL?: string;
}
