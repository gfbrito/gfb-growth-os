-- TRK-10: por pixel, o snippet pode deixar o fbq('init') e o PageView para o pixel base do site.
-- Aditiva: default true mantém o comportamento atual de todos os pixels existentes.
ALTER TABLE "client_pixels" ADD COLUMN "fire_page_view" BOOLEAN NOT NULL DEFAULT true;
