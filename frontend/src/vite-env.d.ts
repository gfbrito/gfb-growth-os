/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Abas do portal do cliente liberadas neste build, separadas por vírgula (ver src/config/tabs.ts). */
  readonly VITE_ENABLED_TABS?: string;
}
