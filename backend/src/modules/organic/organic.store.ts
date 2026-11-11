import { Prisma } from "@prisma/client";
import { prisma, toJson, fromJson } from "../../services/db.js";
import {
  IgMidia,
  IgStory,
  IgComentario,
  IgDemografiaItem,
  OrganicKpis,
  OrganicPreferences,
} from "./organic.types.js";
import { DEFAULT_PREFERENCES } from "./organic.service.js";

/**
 * Store do módulo Orgânico (Instagram) — persistido no model OrganicStore
 * (chave composta clientId + igUserId; o documento OrganicStoreData inteiro fica na coluna Json `data`).
 * Antes ficava em data/organic_<clientId>_<igUserId>.json.
 */

export interface OrganicStoreData {
  clientId: string;
  igUserId: string;
  username: string;
  followersCount: number;
  followsCount: number;
  mediaCount: number;
  kpis: OrganicKpis;
  historicoDiario: Array<{
    data: string;
    alcance: number;
    interacoes: number;
    views: number;
    novosSeguidores: number;
    foraDaBolhaPct: number;
    podeMudar?: boolean; // últimos 2 dias (Regra 14.12)
    contasEngajadas?: number;
    cliquesBio?: number;
    perdidos?: number;
  }>;
  midias: IgMidia[];
  stories: IgStory[];
  comentarios: IgComentario[];
  demografia: IgDemografiaItem[];
  onlineFollowers: Array<{ hora: number; valor: number }>;
  preferencias: OrganicPreferences;
  marcacoes?: Array<{
    id: string;
    username: string;
    caption: string;
    mediaType: string;
    permalink: string;
    timestamp: string;
    likeCount: number;
    commentsCount: number;
  }>;
  referencias?: Array<{
    id: string;
    username: string;
    nome: string;
    followersCount: number;
    crescimentoMensalPct: number;
    postsDestaque: Array<{
      id: string;
      caption: string;
      likes: number;
      comments: number;
      views: number;
      timestamp: string;
    }>;
  }>;
}

// ==========================================
// Documento inicial (vazio) de um perfil ainda não sincronizado
// ==========================================
// Obs: os dados de demonstração calibrados (perfil fictício) não são mais gerados —
// produção começa vazia até a sincronização real com a API da Meta preencher o store.
export function createEmptyStoreData(clientId: string, igUserId: string, username: string = ""): OrganicStoreData {
  const kpis: OrganicKpis = {
    seguidores: { total: 0, ganhos: 0, perdidos: 0, saldo: 0 },
    alcance: { valor: 0, medianaPorPost: 0 },
    views: { valor: 0 },
    contasEngajadas: { valor: 0 },
    interacoes: { valor: 0 },
    taxaEngajamento: { valor: 0 },
    foraDaBolhaPct: { valor: 0 },
    cliquesBio: { valor: 0 },
  };

  return {
    clientId,
    igUserId,
    username,
    followersCount: 0,
    followsCount: 0,
    mediaCount: 0,
    kpis,
    historicoDiario: [],
    midias: [],
    stories: [],
    comentarios: [],
    demografia: [],
    onlineFollowers: [],
    preferencias: DEFAULT_PREFERENCES,
  };
}

/**
 * Lê o store do perfil. Se ainda não existir, cria o documento inicial e o persiste
 * (upsert para não falhar em requisições concorrentes).
 */
export async function getOrganicData(clientId: string, igUserId: string, username?: string): Promise<OrganicStoreData> {
  const row = await prisma.organicStore.findUnique({
    where: { clientId_igUserId: { clientId, igUserId } },
  });
  if (row) {
    return fromJson<OrganicStoreData>(row.data, createEmptyStoreData(clientId, igUserId, username));
  }

  const initial = createEmptyStoreData(clientId, igUserId, username);
  const saved = await prisma.organicStore.upsert({
    where: { clientId_igUserId: { clientId, igUserId } },
    create: { clientId, igUserId, data: toJson(initial) },
    update: {},
  });
  return fromJson<OrganicStoreData>(saved.data, initial);
}

export async function saveOrganicData(clientId: string, igUserId: string, data: OrganicStoreData): Promise<void> {
  const json: Prisma.InputJsonValue = toJson(data);
  await prisma.organicStore.upsert({
    where: { clientId_igUserId: { clientId, igUserId } },
    create: { clientId, igUserId, data: json },
    update: { data: json },
  });
}
