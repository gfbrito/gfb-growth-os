-- Vendas sem valor/id inventado (PAY-4, PAY-11, DB-11).
-- Moeda do pedido (Hotmart vende em outras moedas).
ALTER TABLE "orders" ADD COLUMN "currency" TEXT NOT NULL DEFAULT 'BRL';
-- Pedido sem id da plataforma não tinha idempotência (NULL != NULL no índice único).
-- Pedidos antigos sem id recebem o próprio id; a partir daqui o código sempre informa.
UPDATE "orders" SET "platform_order_id" = "id" WHERE "platform_order_id" IS NULL;
ALTER TABLE "orders" ALTER COLUMN "platform_order_id" SET NOT NULL;
