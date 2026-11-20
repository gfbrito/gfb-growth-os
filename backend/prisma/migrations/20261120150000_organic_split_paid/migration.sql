-- Alcance/views pagos (breakdown media_product_type = AD) por dia. Aditivo, nullable.
ALTER TABLE "organic_daily_metrics" ADD COLUMN "reach_paid" INTEGER;
ALTER TABLE "organic_daily_metrics" ADD COLUMN "views_paid" INTEGER;
