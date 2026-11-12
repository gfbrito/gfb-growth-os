-- Módulos liberados por vínculo usuário↔cliente (aditivo; vínculos existentes ficam com tudo)
ALTER TABLE "client_members"
  ADD COLUMN "modules" TEXT[] NOT NULL DEFAULT ARRAY['dashboard','organic','tasks','reports','crm','whatsapp','media']::TEXT[];
