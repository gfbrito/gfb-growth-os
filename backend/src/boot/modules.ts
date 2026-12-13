/**
 * Módulos registrados no boot. Módulo novo entra nesta lista; o server.ts só chama bootModules().
 * Vazia por ora: nenhum módulo existente foi ligado ao registro.
 */
import { registerModules, type ModuleDescriptor } from "../modules/registry/index.js";

export const MODULES: readonly ModuleDescriptor[] = [];

export function bootModules(): void {
  registerModules(MODULES);
}
