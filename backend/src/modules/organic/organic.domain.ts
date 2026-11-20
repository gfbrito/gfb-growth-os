/**
 * Domain and storage types of the Instagram "Orgânico" module.
 * Re-exported by organic.types.ts (`export * from "./organic.domain.js"`).
 */
export type MediaProductType = "FEED" | "REELS" | "STORY" | "CAROUSEL" | "AD";
export type MediaType = "IMAGE" | "VIDEO" | "CAROUSEL_ALBUM";
export type CommentCategory = "possivel_lead" | "pergunta" | "critica" | "elogio" | "marcou_alguem" | "outros";

export interface IgMidia {
  id: string;
  mediaType: MediaType;
  mediaProductType: MediaProductType;   // CAROUSEL when media_type=CAROUSEL_ALBUM
  legenda: string;
  permalink: string;
  timestamp: string;                     // ISO from Meta (UTC)
  likeCount: number;
  commentsCount: number;
  mediaUrl: string;                      // video URL for VIDEO; never use as <img>
  thumbnailUrl?: string;                 // thumbnail_url; for non-VIDEO falls back to media_url; never a video
  tema?: string;                         // only when set manually (temaManual=true)
  temaManual?: boolean;
  adsJson?: string[];                    // boost ad ids, if fetched (optional, see B1-OPT1)
  adsConhecido?: boolean;                // true when boost_ads_list was fetched successfully for this media
  insightsAt?: string | null;            // ISO, last time insights were requested (success or not)
  insightsErro?: string | null;          // redacted reason when the last insights request failed
  reach?: number | null;
  views?: number | null;
  saved?: number | null;
  shares?: number | null;
  totalInteractions?: number | null;     // null when insights are unavailable (do NOT fall back to likes+comments)
  profileVisits?: number | null;
  follows?: number | null;
  avgWatchTimeMs?: number | null;
  totalWatchTimeMs?: number | null;
  /** @deprecated never populated by the Graph API; must not be read */ duracaoS?: number;
  /** @deprecated never populated; must not be read */ reelsSkipRate?: number | null;
}

export interface OrganicThemeConfig { nome: string; palavras: string[]; }
export interface OrganicPreferences {
  temas: OrganicThemeConfig[];
  termosLead: string[];
  termosCritica: string[];
  termosPergunta: string[];
  termosElogio: string[];
  metasSemanais: { feed: number; reels: number; carousel: number; storiesPorDia: number };
  alcanceMinimoRanking: number;
  referencias: string[];
}

export interface IgDemografiaItem {
  metrica: "follower_demographics";
  breakdown: "age" | "gender" | "city" | "country";
  chave: string;
  valor: number;
}

/** Unique-account totals for a closed window [from,to] (BRT dates, inclusive). */
export interface PeriodUniqueTotals {
  from: string; to: string;
  reach: number | null;               // reach, metric_type=total_value, since/until = whole window
  reachFollower: number | null;       // breakdown follow_type FOLLOWER
  reachNonFollower: number | null;    // breakdown follow_type NON_FOLLOWER
  reachUnknown: number | null;        // breakdown follow_type UNKNOWN (if returned)
  reachPaid?: number | null;          // reach with breakdown media_product_type, slice AD (ORGANIC_SPLIT_PAID=1 only)
  accountsEngaged: number | null;     // accounts_engaged, total_value, same window
  collectedAt: string;                // ISO
}

export interface DailyMetricRow {
  date: string;                       // YYYY-MM-DD (BRT)
  reach: number | null;
  reachNonFollower: number | null;    // raw count (no rounded pct)
  views: number | null;
  interactions: number | null;
  engagedAccounts: number | null;
  profileLinksTaps: number | null;    // null when Meta returned no value
  newFollowers: number | null;        // follows_and_unfollows FOLLOWER; null if call failed
  lostFollowers: number | null;       // follows_and_unfollows NON_FOLLOWER; null if call failed
  reachPaid: number | null;           // slice AD of reach (media_product_type); null when the split is off or the call failed
  viewsPaid: number | null;           // slice AD of views
  followersCount: number | null;      // snapshot of followers_count taken on that BRT day (last sync of the day wins)
  followersCountAt: string | null;    // ISO time of that snapshot
  isProvisional: boolean;             // date >= today-2 (Meta may still adjust)
  updatedAt: string;
}

export interface StoryRow {
  id: string;
  mediaType: MediaType;
  postedAt: string;                   // ISO
  permalink: string | null;
  mediaUrl: string | null;
  thumbnailUrl: string | null;
  views: number | null; reach: number | null; replies: number | null; shares: number | null;
  follows: number | null; profileVisits: number | null; totalInteractions: number | null;
  navigationTotal: number | null;
  tapForward: number | null; tapBack: number | null; swipeForward: number | null; tapExit: number | null;
  lessThan5: boolean;                 // Meta refused metrics (<5 views)
  metricsFinal: boolean;              // true once the story is no longer returned by /stories (expired)
  lastFetchedAt: string | null;
}

export type ReplyStatus = "PENDING" | "ANSWERED" | "IGNORED";
export type AnsweredSource = "meta" | "manual" | "painel" | "legacy";
export interface CommentRow {
  id: string;
  mediaId: string;
  parentId: string | null;            // null = top-level comment
  text: string;
  username: string;
  userId: string | null;
  postedAt: string;                   // ISO
  likeCount: number;
  fromProfile: boolean;               // from.id === igUserId || username === account username
  hidden: boolean;
  category: CommentCategory;          // classificarComentario(text, resolvePreferences(prefs)) at every upsert
  replyStatus: ReplyStatus;
  answeredAt: string | null;
  answeredSource: AnsweredSource | null;
  answeredBy: string | null;          // app user id (manual/painel)
  deletedAt?: string | null;          // ISO; set when Instagram no longer returns this top-level comment
  updatedAt: string;
}

export interface TokenStatusRow {
  checkedAt: string | null;           // null = never checked
  isValid: boolean | null;
  type: string | null;                // "SYSTEM_USER" | "USER" | "PAGE" ...
  neverExpires: boolean;              // debug_token expires_at === 0
  expiresAt: string | null;
  dataAccessExpiresAt: string | null; // null when 0/absent
  scopes: string[];
  error: string | null;               // redacted
}

export interface SyncCheck { nome: string; status: "OK" | "PARCIAL" | "ERRO"; detalhes: string; }
