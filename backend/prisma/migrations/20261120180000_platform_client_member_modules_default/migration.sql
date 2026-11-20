-- Vínculo usuário↔cliente novo nasce só com Orgânico, Tráfego e Tarefas (CS-7, IAM-9).
-- Só muda o DEFAULT: os vínculos existentes ficam como estão.
ALTER TABLE "client_members" ALTER COLUMN "modules" SET DEFAULT ARRAY['organic', 'traffic', 'tasks']::TEXT[];
