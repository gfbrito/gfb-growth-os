-- Sessões revogáveis (P1-08): a versão vai no JWT (claim `sv`); incrementar derruba
-- todas as sessões do usuário. Aditiva: tokens antigos sem `sv` valem como versão 0.
ALTER TABLE "users" ADD COLUMN "session_version" INTEGER NOT NULL DEFAULT 0;
