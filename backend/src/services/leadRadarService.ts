/**
 * GFB Growth OS — LeadRadar (prospecção B2B por nicho e cidade).
 *
 * Não existe fonte real de empresas configurada. Até existir, a busca responde "fonte não configurada"
 * e a importação recusa: nada de base fictícia nem de itens vindos do navegador virando leads no CRM.
 * Para ligar: implementar um LeadRadarSource (API de dados de empresas) e registrá-lo em `source`.
 */

export interface LeadRadarResult {
  id: string;
  businessName: string;
  contactName: string;
  category: string;
  address: string;
  city: string;
  state: string;
  phone: string;
  formattedPhone: string;
  hasWhatsApp: boolean;
  rating: number | null;
  reviewCount: number | null;
  website?: string;
  instagram?: string;
  isImported: boolean;
}

export interface LeadRadarSource {
  search(params: { niche?: string; location?: string; onlyWithWhatsApp?: boolean }): Promise<LeadRadarResult[]>;
}

export const SOURCE_NOT_CONFIGURED = "Fonte de prospecção não configurada: o LeadRadar não tem de onde buscar empresas.";

export class LeadRadarService {
  constructor(private source: LeadRadarSource | null = null) {}

  public async search(params: { clientId?: string; niche?: string; location?: string; onlyWithWhatsApp?: boolean }): Promise<{
    configured: boolean;
    message: string | null;
    results: LeadRadarResult[];
    totalFound: number;
  }> {
    if (!this.source || !params.clientId) {
      return { configured: !!this.source, message: this.source ? "Escolha o cliente" : SOURCE_NOT_CONFIGURED, results: [], totalFound: 0 };
    }
    const results = await this.source.search(params);
    return { configured: true, message: null, results, totalFound: results.length };
  }

  /** Sem fonte real, não importa nada (os itens do corpo da requisição não são confiáveis). */
  public async importToCrm(_items: unknown, _clientId: string): Promise<{ ok: true; importedCount: number } | { ok: false; error: string }> {
    return { ok: false, error: SOURCE_NOT_CONFIGURED };
  }
}

export const leadRadarService = new LeadRadarService(null);
