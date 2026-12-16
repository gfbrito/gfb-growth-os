/**
 * Módulos registrados no boot. Módulo novo entra nesta lista; o server.ts só chama bootModules().
 * Ordem importa para a LGPD: automations antes de channels (execução tem FK RESTRICT para o contato).
 */
import { channelsPrivacy } from "../modules/channels/privacy.js";
import { automationsPrivacy } from "../modules/automations/privacy.js";
import { registerModules, type ModuleDescriptor } from "../modules/registry/index.js";
import { registrarPortasAutomacao } from "./automationPorts.js";

export const MODULES: readonly ModuleDescriptor[] = [automationsPrivacy, channelsPrivacy];

export function bootModules(): void {
  registerModules(MODULES);
  registrarPortasAutomacao();
}
