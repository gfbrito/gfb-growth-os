import { env } from "../../config/env.js";
import { logger } from "../../utils/logger.js";

export class EvolutionClient {
  private baseUrl: string;
  private apiKey: string;

  constructor() {
    this.baseUrl = (env.EVOLUTION_API_URL || "http://localhost:8080").replace(/\/$/, "");
    this.apiKey = env.EVOLUTION_API_KEY || "";
  }

  private getHeaders(): Record<string, string> {
    return {
      "Content-Type": "application/json",
      apikey: this.apiKey,
    };
  }

  /**
   * Connect and fetch QR Code for instance
   */
  public async connectInstance(instanceName: string): Promise<{ base64?: string; pairingCode?: string } | null> {
    try {
      const response = await fetch(`${this.baseUrl}/instance/connect/${instanceName}`, {
        method: "GET",
        headers: this.getHeaders(),
      });

      if (!response.ok) {
        return null;
      }

      return (await response.json()) as { base64?: string; pairingCode?: string };
    } catch (err: any) {
      logger.error({ err: err.message, instanceName }, "Failed to fetch QR Code from Evolution API");
      return null;
    }
  }
}

export const evolutionClient = new EvolutionClient();
