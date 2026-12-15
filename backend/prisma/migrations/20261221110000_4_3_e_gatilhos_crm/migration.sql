SET lock_timeout = '3s';

-- 4.3-e: automation_triggers.kind passa a aceitar os gatilhos do CRM e do WhatsApp da 4.3 (plano, linha da 4.3;
-- nomes da tabela "Gatilhos" de docs/ADENDO_WHATSAPP_MOTOR.md): lead_criado, etapa_mudou, etiqueta_aplicada,
-- mensagem_recebida, sem_resposta e aniversario. Os seis do Instagram continuam.
-- Troca de CHECK sem travar escrita: o novo entra NOT VALID (não varre a tabela) e só depois o antigo sai; os dois
-- pegam trava curta, limitada pelo lock_timeout. A lista só cresce, então toda linha válida no antigo vale no novo.
-- segunda-versao: 20261215100000_ig_3a_e_motor_contato
-- Volta, nesta ordem (só se nenhuma linha usar os nomes novos):
--   ALTER TABLE "automation_triggers" ADD CONSTRAINT "automation_triggers_kind_chk"
--       CHECK ("kind" IN ('comentario', 'mensagem', 'resposta_story', 'mencao_story', 'link_ref', 'botao')) NOT VALID;
--   ALTER TABLE "automation_triggers" DROP CONSTRAINT "automation_triggers_kind_v2_chk";

-- Só de SQL (docs/SQL_MANUAL.md)
ALTER TABLE "automation_triggers" ADD CONSTRAINT "automation_triggers_kind_v2_chk"
    CHECK ("kind" IN ('comentario', 'mensagem', 'resposta_story', 'mencao_story', 'link_ref', 'botao',
                      'lead_criado', 'etapa_mudou', 'etiqueta_aplicada', 'mensagem_recebida', 'sem_resposta', 'aniversario')) NOT VALID;

ALTER TABLE "automation_triggers" DROP CONSTRAINT "automation_triggers_kind_chk";
