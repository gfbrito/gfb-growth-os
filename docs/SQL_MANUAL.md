# Objetos só de SQL

O que existe no banco e não aparece no `backend/prisma/schema.prisma`. O `prisma migrate diff` não enxerga estes objetos (ou propõe apagá-los); por isso:

- o passo de `migrate diff` do CI (job `backend-db`) desconta as linhas que citam um nome desta tabela (`node scripts/ci/migracoes.mjs filtrar-diff`);
- `backend/src/test/sqlManual.db.test.ts` confere no banco do CI que cada linha existe (`pg_indexes`, `pg_constraint`, `pg_trigger`).

Regra: migração que cria objeto só de SQL acrescenta a linha aqui no mesmo PR (ver `docs/MIGRACOES.md`).

## Postgres

Versão principal do Postgres de produção: 16

Fonte: imagem `postgres:16` do serviço `growthos-db` e `docker-compose.yml:12` (`postgres:16-alpine`). O CI usa `postgres:16`. Pendente: conferir a versão exata (`SHOW server_version`) no dump restaurado do P2.

## Tabela

Tipos aceitos pelo teste: `índice único parcial`, `índice parcial`, `CHECK`, `gatilho`.

| tabela | nome | tipo | motivo | migração |
|---|---|---|---|---|
| knowledge_items | knowledge_items_title_chk | CHECK | título de 1 a 200 caracteres, não só espaços | 20261221161200_6_6_e_knowledge_items |
| knowledge_items | knowledge_items_content_chk | CHECK | conteúdo texto de 1 a 50.000 caracteres (char_length, não bytes) | 20261221161200_6_6_e_knowledge_items |
| knowledge_items | knowledge_items_version_chk | CHECK | versão inteira maior ou igual a 1 | 20261221161200_6_6_e_knowledge_items |
| knowledge_items | knowledge_items_kind_chk | CHECK | `kind` só NUNCA_PROMETER, TOM, SERVICOS, PRECOS, HORARIOS ou OUTROS | 20261222100000_6_6_1_knowledge_kind |
| chat_messages | chat_messages_number_provider_message_uq | índice único parcial | uma mensagem do provedor por número, quando ambos existem | 20261221160100_1_9_1_e_chat_provider_idx |
| chat_messages | chat_messages_ia_aprovada_chk | CHECK | `sender` AI só com `ai_suggestion_id` e `approved_by_user_id` (mensagem da IA depois da aprovação humana; `NOT VALID`) | 20261222120000_6_8_1_mensagem_ia_aprovada |
| tasks | tasks_one_open_per_series_uq | índice único parcial | no máximo uma ocorrência aberta por série de rotina | 20261119190340_tasks_integrity |
| tasks | tasks_one_open_system_per_ref_uq | índice único parcial | uma tarefa de sistema aberta por `source_ref` | 20261119190340_tasks_integrity |
| tasks | tasks_status_chk | CHECK | status só entre os valores do app | 20261119190340_tasks_integrity |
| tasks | tasks_due_date_fmt_chk | CHECK | `due_date` no formato AAAA-MM-DD | 20261119190340_tasks_integrity |
| tasks | tasks_checklists_array_chk | CHECK | `checklists` é sempre lista JSON | 20261119190340_tasks_integrity |
| tasks | tasks_attachments_array_chk | CHECK | `attachments` é sempre lista JSON | 20261119190340_tasks_integrity |
| client_routine_subscriptions | client_routine_subscriptions_schedule_overrides_obj_chk | CHECK | `schedule_overrides` é nulo ou objeto JSON | 20261122150000_routine_weekdays |
| governance_events | governance_events_kind_v2_chk | CHECK | `kind` só entre switch, teto, fluxo, pausa, aprovacao, atribuicao, permissao, meta, campanha_status, exportacao, politica, calendario e hub_cadastro (troca o `governance_events_kind_chk`, que só tinha os 5 primeiros; NOT VALID até a GT.33) | 20261227120000_gt_5_governance_events |
| governance_events | governance_events_motivo_v2_chk | CHECK | `motivo` obrigatório e não vazio em switch, teto, fluxo, pausa, aprovacao, atribuicao e politica; nos outros kinds, nulo ou não vazio (troca o `governance_events_motivo_chk`; NOT VALID até a GT.33) | 20261227120000_gt_5_governance_events |
| governance_events | governance_events_result_chk | CHECK | `result` nulo ou ok, falhou, negado, solicitado (NOT VALID até a GT.33) | 20261227120000_gt_5_governance_events |
| governance_events | governance_events_approval_via_chk | CHECK | `approval_via` é nulo ou cliente_na_tela, atestado_admin, autoaprovado_master | 20261213130000_e_gov_governance_events |
| governance_events | governance_events_no_update_delete | gatilho | tabela só de inserção: recusa UPDATE e DELETE (função `governance_events_somente_insercao`) | 20261213130000_e_gov_governance_events |
| governance_events | governance_events_no_truncate | gatilho | tabela só de inserção: recusa TRUNCATE (mesma função) | 20261213130000_e_gov_governance_events |
| ads_leads | ads_leads_received_via_chk | CHECK | `received_via` é nulo, webhook ou busca (`NOT VALID` até o código que grava estar no ar há 7 dias) | 20261214100000_v2b_ads_leads_origem |
| hub_retro_account_hour | hub_retro_account_hour_hour_chk | CHECK | `hour` de 0 a 23, hora do fuso da conta (`NOT VALID` até o código que grava estar no ar há 7 dias) | 20261224100000_hub_6_retro_hora |
| ads_leads | ads_leads_kick_arm_chk | CHECK | `kick_arm` é nulo, A ou B (`NOT VALID` até o código que grava estar no ar há 7 dias) | 20261214100000_v2b_ads_leads_origem |
| ads_leads | ads_leads_routing_state_chk | CHECK | `routing_state` é nulo, OWNED, BLOCKED_OTHER_OWNER ou QUARANTINED (`NOT VALID` até o código que grava estar no ar há 7 dias) | 20261224110000_fix_lead_cliente_roteamento |
| ads_leads | ads_leads_roteamento_retido_idx | índice parcial | linhas sem OWNED por `(routing_checked_at NULLS FIRST, client_id, id)`: reavaliação periódica das retidas e backfill | 20261224110800_fix_lead_cliente_leads_retido_idx |
| ads_leads | ads_leads_roteamento_sujo_idx | índice parcial | linhas com vínculo mudado por `routing_dirty_at`, só quando preenchido (fila da reavaliação) | 20261224110900_fix_lead_cliente_leads_sujo_idx |
| ads_adsets | ads_adsets_pagina_idx | índice parcial | expressão `promoted_object->>'page_id'`, só quando preenchida (clientes de uma página no roteamento do lead) | 20261224110500_fix_lead_cliente_adsets_pagina_idx |
| ads_lead_quarantine | ads_lead_quarantine_state_chk | CHECK | `state` só aberta, resolvida, entregue ou descartada | 20261224110000_fix_lead_cliente_roteamento |
| ads_lead_quarantine | ads_lead_quarantine_origin_chk | CHECK | `origin` só busca, webhook ou reavaliacao | 20261224110000_fix_lead_cliente_roteamento |
| ads_lead_quarantine | ads_lead_quarantine_dono_chk | CHECK | `owner_client_id` preenchido se e só se `state` é resolvida ou entregue (descartada livre) | 20261224110000_fix_lead_cliente_roteamento |
| lead_routing_epoch | lead_routing_epoch_um_chk | CHECK | linha única (`id` = 1) da época global do roteamento | 20261224110000_fix_lead_cliente_roteamento |
| ads_leads | ads_leads_sem_ref_form_idx | índice parcial | linhas sem anúncio nem página por `form_id` (o formulário decide o dono) | 20261224111200_fix_lead_cliente_leads_sem_ref_idx |
| ai_suggestions | ai_suggestions_alvo_chk | CHECK | toda sugestão tem alvo: `lead_id`, `channel_contact_id`, (6.7) `comment_id` ou (6.8/2) `conversation_id` preenchido (R5 da 6.10; `NOT VALID` até 7 dias com o escritor da 6.5/1, da 6.7 e da 6.8/2 em produção e `scripts/precheck/6_5_1_validar.sql` sem linha); recriado na 6.7 e na 6.8/2 com o mesmo nome | 20261223110000_6_8_2_resposta_whatsapp |
| ai_suggestions | ai_suggestions_comentario_chk | CHECK | `ig_user_id` e `comment_id` juntos, e só no tipo INSTAGRAM_COMMENT_REPLY (`NOT VALID`) | 20261222110000_6_7_resposta_comentario |
| ai_suggestions | ai_suggestions_envio_chk | CHECK | `send_status` só SENDING, SENT ou FAILED, em sugestão aprovada; SENT exige `sent_reply_id` e `sent_at` (`NOT VALID`) | 20261222110000_6_7_resposta_comentario |
| ai_suggestions | ai_suggestions_comentario_idx | índice parcial | sugestões de um comentário por `(client_id, ig_user_id, comment_id, created_at)` com `comment_id` preenchido (teto por dia, estado e CASCADE de organic_comments) | 20261222110100_6_7_comentario_idx |
| ai_suggestions | ai_suggestions_comentario_pendente_uq | índice único parcial | no máximo uma sugestão PENDING por comentário | 20261222110200_6_7_comentario_pendente_uq |
| ai_suggestions | ai_suggestions_conversa_chk | CHECK | `conversation_id` só no tipo WHATSAPP_REPLY, e WHATSAPP_REPLY sempre com `conversation_id` (`NOT VALID`) | 20261223110000_6_8_2_resposta_whatsapp |
| ai_suggestions | ai_suggestions_conversa_idx | índice parcial | sugestões de uma conversa por `(conversation_id, created_at)` com `conversation_id` preenchido (teto por dia, estado no painel e CASCADE de chat_conversations) | 20261223110100_6_8_2_conversa_idx |
| ai_suggestions | ai_suggestions_conversa_pendente_uq | índice único parcial | no máximo uma sugestão PENDING por conversa | 20261223110200_6_8_2_conversa_pendente_uq |
| ai_qualification_jobs | ai_qualification_jobs_state_chk | CHECK | `state` só na_fila, processando, feito, falhou ou pulado | 20261221165100_6_5_1_qualificacao_fila |
| ai_qualification_jobs | ai_qualification_jobs_contadores_chk | CHECK | `attempts` e `calls` não negativos | 20261221165100_6_5_1_qualificacao_fila |
| ai_qualification_jobs | ai_qualification_jobs_janela_uq | índice único parcial | um job por lead, versão do prompt e janela fora de `pulado` (idempotência da 6.5/1) | 20261221165100_6_5_1_qualificacao_fila |
| ai_qualification_jobs | ai_qualification_jobs_fila_idx | índice parcial | aluguel da fila por `(next_at, id)` com `state` = na_fila | 20261221165100_6_5_1_qualificacao_fila |
| ai_qualification_jobs | ai_qualification_jobs_lock_idx | índice parcial | lock vencido por `locked_until` com `state` = processando | 20261221165100_6_5_1_qualificacao_fila |
| channel_accounts | channel_accounts_active_uniq | índice único parcial | uma conta ativa por `(channel, external_id)`; troca de dono = linha nova | 20261214110000_ig_2_e_ig2e_inbound_tables |
| channel_accounts | channel_accounts_channel_chk | CHECK | `channel` só instagram ou whatsapp | 20261214110000_ig_2_e_ig2e_inbound_tables |
| channel_accounts | channel_accounts_scope_chk | CHECK | `scope` só CLIENT, AGENCY_SHARED ou MASTER | 20261214110000_ig_2_e_ig2e_inbound_tables |
| channel_accounts | channel_accounts_cliente_chk | CHECK | sem `client_id` só com `scope` MASTER | 20261214110000_ig_2_e_ig2e_inbound_tables |
| channel_accounts | channel_accounts_mestre_sem_cliente_chk | CHECK | `scope` MASTER não tem `client_id` (`NOT VALID` até a migração de validação, depois de `scripts/precheck/1b_2_validar.sql` dar zero linha) | 20261216210000_1b_2_mestre_sem_cliente |
| channel_accounts | channel_accounts_status_chk | CHECK | `status` só active ou released | 20261214110000_ig_2_e_ig2e_inbound_tables |
| channel_accounts | channel_accounts_released_chk | CHECK | `released_at` preenchido se e só se `status` = released | 20261214110000_ig_2_e_ig2e_inbound_tables |
| channel_accounts | channel_accounts_recusa_troca_de_dono | gatilho | recusa UPDATE de `client_id` (função `recusa_troca_de_dono`) | 20261214110000_ig_2_e_ig2e_inbound_tables |
| whatsapp_connection_codes | whatsapp_connection_codes_hash_chk | CHECK | `code_hash` é SHA-256 em hex minúsculo (64 caracteres): o texto do código nunca cabe (`NOT VALID`) | 20261223100000_1c_3_codigo_conexao |
| whatsapp_connection_codes | whatsapp_connection_codes_validade_chk | CHECK | `expires_at` depois de `created_at` e no máximo 15 min depois (`NOT VALID`) | 20261223100000_1c_3_codigo_conexao |
| whatsapp_connection_codes | whatsapp_connection_codes_uso_chk | CHECK | `used_at` e `used_by_user_id` juntos (`NOT VALID`) | 20261223100000_1c_3_codigo_conexao |
| inbound_events | inbound_events_channel_chk | CHECK | `channel` só instagram ou whatsapp | 20261214110000_ig_2_e_ig2e_inbound_tables |
| inbound_items | inbound_items_channel_chk | CHECK | `channel` só instagram ou whatsapp | 20261214110000_ig_2_e_ig2e_inbound_tables |
| inbound_items | inbound_items_scope_chk | CHECK | `scope` só CLIENT, MASTER ou UNKNOWN | 20261214110000_ig_2_e_ig2e_inbound_tables |
| inbound_items | inbound_items_state_chk | CHECK | `state` só recebido, processando, feito, falhou ou ignorado | 20261214110000_ig_2_e_ig2e_inbound_tables |
| inbound_items | inbound_items_via_chk | CHECK | `via` só webhook ou poll | 20261214110000_ig_2_e_ig2e_inbound_tables |
| inbound_items | inbound_items_cliente_chk | CHECK | `scope` CLIENT exige `client_id` | 20261214110000_ig_2_e_ig2e_inbound_tables |
| inbound_items | inbound_items_sem_dono_chk | CHECK | sem `client_id` só como MASTER com `organization_id` ou `state` ignorado | 20261214110000_ig_2_e_ig2e_inbound_tables |
| inbound_items | inbound_items_fila_idx | índice parcial | fila: `(state, locked_until)` só de recebido e processando | 20261214110000_ig_2_e_ig2e_inbound_tables |
| inbound_items | inbound_items_recusa_troca_de_dono | gatilho | recusa UPDATE de `client_id` e `channel_account_id` (função `recusa_troca_de_dono`) | 20261214110000_ig_2_e_ig2e_inbound_tables |
| channel_contacts | channel_contacts_channel_chk | CHECK | `channel` só instagram ou whatsapp | 20261215100000_ig_3a_e_motor_contato |
| channel_contacts | channel_contacts_recusa_troca_de_dono | gatilho | recusa UPDATE de `client_id` e `channel_account_id` (função `recusa_troca_de_dono_contato`) | 20261215100000_ig_3a_e_motor_contato |
| channel_contacts | channel_contacts_mesmo_canal_da_conta | gatilho | recusa INSERT ou UPDATE com `channel` diferente do `channel` da conta (função `contato_mesmo_canal_da_conta`) | 20261215100000_ig_3a_e_motor_contato |
| channel_contacts | channel_contacts_origin_kind_chk | CHECK | `origin_kind` é nulo, post, ref ou anuncio (`NOT VALID` até o código que grava estar no ar há 7 dias) | 20261221120000_ig_4b_e_contato_etiquetas_campos_origem |
| channel_contacts | channel_contacts_custom_fields_obj_chk | CHECK | `custom_fields` é sempre objeto JSON (`NOT VALID` até o código que grava estar no ar há 7 dias) | 20261221120000_ig_4b_e_contato_etiquetas_campos_origem |
| automation_flows | automation_flows_status_chk | CHECK | `status` só rascunho, em_teste, no_ar, pausada ou pausado_por_sinal | 20261215100000_ig_3a_e_motor_contato |
| automation_flow_versions | automation_flow_versions_schema_version_chk | CHECK | `schema_version` >= 1 | 20261215100000_ig_3a_e_motor_contato |
| automation_triggers | automation_triggers_kind_v2_chk | CHECK | `kind` só comentario, mensagem, resposta_story, mencao_story, link_ref, botao (Instagram) ou lead_criado, etapa_mudou, etiqueta_aplicada, mensagem_recebida, sem_resposta, aniversario (CRM e WhatsApp, 4.3); substitui `automation_triggers_kind_chk` (`NOT VALID`; a lista só cresceu, toda linha antiga já cabe) | 20261221110000_4_3_e_gatilhos_crm |
| automation_triggers | automation_triggers_valid_for_chk | CHECK | `valid_for_seconds` nulo ou de 1 a 604800 (7 dias, L664) | 20261215100000_ig_3a_e_motor_contato |
| automation_triggers | automation_triggers_min_interval_chk | CHECK | `min_interval_seconds` >= 0 | 20261215100000_ig_3a_e_motor_contato |
| automation_runs | automation_runs_status_chk | CHECK | `status` só nova, esperando, aguardando, concluida, parada, humano ou cancelada | 20261215100000_ig_3a_e_motor_contato |
| automation_runs | automation_runs_aberta_uniq | índice único parcial | uma execução aberta (nova, esperando, aguardando) por `(flow_id, channel_contact_id)` | 20261215100000_ig_3a_e_motor_contato |
| automation_runs | automation_runs_fila_idx | índice parcial | fila: `next_run_at` só das execuções abertas | 20261215100000_ig_3a_e_motor_contato |
| automation_runs | automation_runs_mode_chk | CHECK | `mode` só simulacao, sem_envio ou real (`NOT VALID` até o código que grava estar no ar há 7 dias) | 20261221100000_ig_8_b_e_modo_execucao |
| automation_run_steps | automation_run_steps_passagem_chk | CHECK | `passagem` de 1 a 3 (`MAX_PASSAGENS` de `stepKey.ts`) | 20261215100000_ig_3a_e_motor_contato |
| automation_run_steps | automation_run_steps_state_chk | CHECK | `state` só pendente, aguardando, feito, falhou ou cancelado | 20261215100000_ig_3a_e_motor_contato |
| automation_links | automation_links_https_chk | CHECK | `destination_url` começa com https:// (sem redirecionamento aberto, IG.7a) | 20261221130000_ig_7a_l_e_destino_link |
| automation_links | automation_links_token_chk | CHECK | `token` de 16 a 64 caracteres `[A-Za-z0-9_-]` (vai na URL /r/:token) | 20261221130000_ig_7a_l_e_destino_link |
| usage_tab_daily | usage_tab_daily_cliente_uniq | índice único parcial | um contador por `(day, organization_id, client_id, role, tab)` quando há cliente | 20261215110000_v0_e_uso_por_aba |
| usage_tab_daily | usage_tab_daily_agencia_uniq | índice único parcial | um contador por `(day, organization_id, role, tab)` quando `client_id` é nulo (tela da agência) | 20261215110000_v0_e_uso_por_aba |
| usage_tab_daily | usage_tab_daily_role_chk | CHECK | `role` só SUPER_ADMIN, OWNER, ADMIN, GESTOR, COLLABORATOR ou CLIENT | 20261215110000_v0_e_uso_por_aba |
| usage_tab_daily | usage_tab_daily_tab_chk | CHECK | `tab` só chave de aba (`^[a-z0-9_-]{1,40}$`), nunca texto livre | 20261215110000_v0_e_uso_por_aba |
| usage_tab_daily | usage_tab_daily_opens_chk | CHECK | `opens` >= 0 | 20261215110000_v0_e_uso_por_aba |
| privacy_requests | privacy_requests_kind_chk | CHECK | `kind` só apagar_titular, exportar_titular ou apagar_cliente | 20261215120000_0_29_e_privacy_requests |
| privacy_requests | privacy_requests_status_chk | CHECK | `status` só aberto, concluido ou recusado | 20261215120000_0_29_e_privacy_requests |
| privacy_requests | privacy_requests_completed_chk | CHECK | `completed_at` nulo se e só se `status = 'aberto'` | 20261215120000_0_29_e_privacy_requests |
| privacy_requests | privacy_requests_due_chk | CHECK | `due_at` > `requested_at` | 20261215120000_0_29_e_privacy_requests |
| contact_suppressions | contact_suppressions_channel_chk | CHECK | `channel` só instagram ou whatsapp | 20261215130000_ig_4a_e_contact_suppressions |
| contact_suppressions | contact_suppressions_scope_chk | CHECK | `scope` só client ou organization | 20261215130000_ig_4a_e_contact_suppressions |
| contact_suppressions | contact_suppressions_cliente_chk | CHECK | `client_id` preenchido se e só se `scope = 'client'` | 20261215130000_ig_4a_e_contact_suppressions |
| contact_suppressions | contact_suppressions_hash_chk | CHECK | `contact_hash` é HMAC-SHA256 em hex minúsculo (64), nunca IGSID ou telefone em claro | 20261215130000_ig_4a_e_contact_suppressions |
| contact_suppressions | contact_suppressions_state_chk | CHECK | `state` só pending_review ou confirmed | 20261215130000_ig_4a_e_contact_suppressions |
| contact_suppressions | contact_suppressions_origin_chk | CHECK | `origin` só mensagem, botao ou manual | 20261215130000_ig_4a_e_contact_suppressions |
| contact_suppressions | contact_suppressions_revogacao_chk | CHECK | `revoked_at`, `revoked_by_user_id` e `revoked_reason` (não vazio) juntos ou nenhum | 20261215130000_ig_4a_e_contact_suppressions |
| contact_suppressions | contact_suppressions_ativa_uniq | índice único parcial | uma supressão ativa (`revoked_at` nulo) por `(channel, scope, coalesce(client_id, organization_id), contact_hash)` | 20261215130000_ig_4a_e_contact_suppressions |
| contact_suppressions | contact_suppressions_portao_idx | índice parcial | leitura do portão de envio: `(channel, contact_hash)` só das ativas | 20261215130000_ig_4a_e_contact_suppressions |
| contact_suppressions | contact_suppressions_no_delete | gatilho | linha nunca é apagada: recusa DELETE (função `contact_suppressions_nunca_apaga`) | 20261215130000_ig_4a_e_contact_suppressions |
| contact_suppressions | contact_suppressions_no_truncate | gatilho | recusa TRUNCATE (mesma função) | 20261215130000_ig_4a_e_contact_suppressions |
| contact_suppressions | contact_suppressions_so_confirma_ou_revoga | gatilho | UPDATE só de `state` pending_review para confirmed e da revogação, uma vez; linha revogada não muda (função `contact_suppressions_so_confirma_ou_revoga`) | 20261215130000_ig_4a_e_contact_suppressions |
| whatsapp_instances | whatsapp_instances_provider_chk | CHECK | `provider` é nulo, evogo ou evolution; nunca cloud_api, que vive em `whatsapp_cloud_accounts` (`NOT VALID` até o código que grava estar no ar há 7 dias) | 20261215140000_v3_2_canal_do_chip |
| whatsapp_instances | whatsapp_instances_scope_chk | CHECK | `scope` é nulo, CLIENT ou AGENCY_SHARED (`NOT VALID` até o código que grava estar no ar há 7 dias) | 20261215140000_v3_2_canal_do_chip |
| whatsapp_instances | whatsapp_instances_cliente_chk | CHECK | com `scope`, `client_id` preenchido se e só se `scope = 'CLIENT'` (`NOT VALID` até o código que grava estar no ar há 7 dias) | 20261215140000_v3_2_canal_do_chip |
| whatsapp_cloud_accounts | whatsapp_cloud_accounts_token_v3_chk | CHECK | `access_token` é nulo ou começa com `enc:v3:`; texto puro, v1 e v2 recusados (`NOT VALID` até o código que grava estar no ar) | 20261217100000_v3_11a_conta_oficial |
| whatsapp_cloud_accounts | whatsapp_cloud_accounts_status_chk | CHECK | `status` é nulo, CONNECTED, NEEDS_PAYMENT, TOKEN_INVALID ou DISABLED (`NOT VALID` até o código que grava estar no ar) | 20261217100000_v3_11a_conta_oficial |
| whatsapp_outbox | whatsapp_outbox_client_provider_message_idx | índice parcial | busca de eco e status por `(client_id, provider_message_id)` quando o id do provedor existe | 20261221160600_1_8a_status_e_outbox_provider_idx |
| whatsapp_outbox | whatsapp_outbox_priority_chk | CHECK | `priority` é nulo, 0 (resposta ao lead), 1 (automação) ou 2 (envio em massa) (`NOT VALID` até o código que grava estar no ar há 7 dias) | 20261216100000_v3_7_outbox_prioridade |
| cost_rates | cost_rates_provider_chk | CHECK | `provider` só meta_whatsapp | 20261216110000_v3_10_cost_rates |
| cost_rates | cost_rates_category_chk | CHECK | `category` só marketing, utility, authentication ou service | 20261216110000_v3_10_cost_rates |
| cost_rates | cost_rates_amount_chk | CHECK | `amount` não negativo | 20261216110000_v3_10_cost_rates |
| cost_rates | cost_rates_country_chk | CHECK | `country` com duas letras maiúsculas | 20261216110000_v3_10_cost_rates |
| cost_rates | cost_rates_currency_chk | CHECK | `currency` com três letras maiúsculas | 20261216110000_v3_10_cost_rates |
| cost_rates | cost_rates_source_url_chk | CHECK | `source_url` começa com https:// | 20261216110000_v3_10_cost_rates |
| terms_acceptances | terms_acceptances_ip_hash_chk | CHECK | `ip_hash` é HMAC-SHA256 em hex minúsculo (64), nunca o IP em claro | 20261219120000_1_23_e_aceite |
| instagram_outbox | instagram_outbox_account_comment_key | índice único parcial | uma resposta privada por conta e comentário não nulo | 20261219130000_ig_6_a_instagram_outbox |
| instagram_outbox | instagram_outbox_status_chk | CHECK | `status` só PENDING, SENDING, RETRY, SENT, FAILED, NOT_SENT, SKIPPED ou CANCELED | 20261219130000_ig_6_a_instagram_outbox |
| instagram_outbox | instagram_outbox_attempts_chk | CHECK | `attempts` não negativo | 20261219130000_ig_6_a_instagram_outbox |

| chat_conversations | chat_conversations_situation_chk | CHECK | situação nula, OPEN, PENDING ou RESOLVED; NOT VALID até a escrita estar em produção por 7 dias | 20261221160700_2_1c_e_situacao_notas |
| chat_conversations | chat_conversations_client_number_contact_key | índice único parcial | identidade por `(client_id, number_id, contact_key)` quando número e contato não são nulos | 20261220110100_1_7_e2_conversa_chave_idx |
| leads | leads_whatsapp_opt_in_category_chk | CHECK | categoria da prova WhatsApp: nulo, marketing ou utility (NOT VALID até 7 dias com o escritor em produção) | 20261221161000_1_21_e_whatsapp_opt_in |
| channel_contacts | channel_contacts_whatsapp_opt_in_category_chk | CHECK | categoria da prova WhatsApp: nulo, marketing ou utility (NOT VALID até 7 dias com o escritor em produção) | 20261221161000_1_21_e_whatsapp_opt_in |
| leads | leads_whatsapp_opt_in_source_chk | CHECK | origem da prova WhatsApp: nulo ou lista fechada aprovada pelo coordenador em 17/12/2026 (NOT VALID até 7 dias com o escritor em produção) | 20261221161000_1_21_e_whatsapp_opt_in |
| channel_contacts | channel_contacts_whatsapp_opt_in_source_chk | CHECK | origem da prova WhatsApp: nulo ou lista fechada aprovada pelo coordenador em 17/12/2026 (NOT VALID até 7 dias com o escritor em produção) | 20261221161000_1_21_e_whatsapp_opt_in |
| leads | leads_whatsapp_opt_in_todos_chk | CHECK | prova WhatsApp todos ou nenhum: os 4 campos `whatsapp_opt_in_*` nulos juntos ou preenchidos juntos (NOT VALID até 7 dias com o escritor em produção) | 20261221161100_1_21_whatsapp_opt_in_todos_ou_nenhum |
| channel_contacts | channel_contacts_whatsapp_opt_in_todos_chk | CHECK | prova WhatsApp todos ou nenhum: os 4 campos `whatsapp_opt_in_*` nulos juntos ou preenchidos juntos (NOT VALID até 7 dias com o escritor em produção) | 20261221161100_1_21_whatsapp_opt_in_todos_ou_nenhum |
| gov_assignments | gov_assignments_role_chk | CHECK | `role` só TITULAR, SUBSTITUTO ou APOIO | 20261224160000_gt_7_gov_assignments |
| gov_assignments | gov_assignments_intervalo_chk | CHECK | `valid_until` nulo (sem fim) ou maior que `valid_from` | 20261224160000_gt_7_gov_assignments |
| gov_assignments | gov_assignments_motivo_chk | CHECK | `motivo` não pode ser vazio nem só espaços | 20261224160000_gt_7_gov_assignments |
| gov_assignments | gov_assignments_fim_chk | CHECK | aberta: `ended_at`, `ended_by` e `end_motivo` nulos; encerrada: os três preenchidos, `end_motivo` não vazio | 20261224160000_gt_7_gov_assignments |
| gov_assignments | gov_assignments_encerrada_com_fim_chk | CHECK | atribuição encerrada (`ended_at`) tem `valid_until` preenchido (decisão restritiva da GT.7) | 20261224160000_gt_7_gov_assignments |
| gov_assignments | gov_assignments_ad_account_mvp_chk | CHECK | `ad_account_id` sempre nulo no MVP (exceção por conta é a GOV-26, DEP da D-02; decisão restritiva da GT.7) | 20261224160000_gt_7_gov_assignments |
| gov_assignments | gov_assignments_um_titular_aberto_uq | índice único parcial | no máximo um TITULAR aberto (`valid_until` nulo, sem conta de anúncio) por cliente | 20261224160000_gt_7_gov_assignments |
| gov_assignments | gov_assignments_vigencia_so_encurta | gatilho | UPDATE só encurta `valid_until` (não alonga, não volta a nulo, não vai para antes de `now()` truncado no ms) e encerra; colunas de origem não mudam; linha encerrada não muda (função `gov_assignments_so_encurta`) | 20261224160000_gt_7_gov_assignments |
| gov_assignments | gov_assignments_no_delete | gatilho | recusa DELETE (função `gov_assignments_sem_apagar`) | 20261224160000_gt_7_gov_assignments |
| gov_assignments | gov_assignments_no_truncate | gatilho | recusa TRUNCATE (mesma função) | 20261224160000_gt_7_gov_assignments |
| gov_assignments | gov_assignments_titular_sem_sobreposicao | gatilho | INSERT de TITULAR recusado se a vigência sobrepõe outro TITULAR do cliente, sob `pg_advisory_xact_lock` do cliente (função de mesmo nome; SQLSTATE 23P01); fora de READ COMMITTED recusa (0A000) | 20261224160000_gt_7_gov_assignments |
| gov_policies | gov_policies_key_chk | CHECK | `key` só entre calendario.expediente, checkin.unidade, checkin.vencimento, checkin.nota_obrigatoria_fora_de_normal, checkin.normal_com_dado_velho, checkin.quem_cumpre, checkin.graca_atribuicao, frescor.limiares, conta_ativa.definicao, alertas.prazos, substituto.regras, escalada.cadeia, aviso.finalidade (mesma lista de `CHAVES_POLITICA`) | 20261228220000_gt_17_politicas_calendario |
| gov_policies | gov_policies_version_chk | CHECK | `version` maior ou igual a 1 | 20261228220000_gt_17_politicas_calendario |
| gov_policies | gov_policies_motivo_chk | CHECK | `motivo` não pode ser vazio nem só espaços | 20261228220000_gt_17_politicas_calendario |
| gov_policies | gov_policies_no_update_delete | gatilho | tabela só de inserção: recusa UPDATE e DELETE (função `gov_policies_somente_insercao`) | 20261228220000_gt_17_politicas_calendario |
| gov_policies | gov_policies_no_truncate | gatilho | tabela só de inserção: recusa TRUNCATE (mesma função) | 20261228220000_gt_17_politicas_calendario |
| gov_holidays | gov_holidays_nome_chk | CHECK | `nome` não pode ser vazio nem só espaços | 20261228220000_gt_17_politicas_calendario |
| gov_holidays | gov_holidays_cancel_chk | CHECK | ativo: `canceled_at`, `canceled_by` e `cancel_motivo` nulos; cancelado: `canceled_at` e `cancel_motivo` preenchidos (`canceled_by` nulo só após exclusão LGPD) | 20261228220000_gt_17_politicas_calendario |
| gov_holidays | gov_holidays_dia_uq | índice único parcial | um feriado ativo (`canceled_at` nulo) por organização e dia | 20261228220000_gt_17_politicas_calendario |
| gov_absences | gov_absences_intervalo_chk | CHECK | `ends_on` maior ou igual a `starts_on` | 20261228220000_gt_17_politicas_calendario |
| gov_absences | gov_absences_tipo_chk | CHECK | `tipo` só AUSENCIA (minimização: sem motivo da ausência) | 20261228220000_gt_17_politicas_calendario |
| gov_absences | gov_absences_cancel_chk | CHECK | ativa: campos de cancelamento nulos; cancelada: `canceled_at` e `cancel_motivo` preenchidos (`canceled_by` nulo só após exclusão LGPD) | 20261228220000_gt_17_politicas_calendario |
| gov_absences | gov_absences_usuario_idx | índice parcial | ausências ativas por usuário e intervalo | 20261228220000_gt_17_politicas_calendario |
| gov_checkin_obligations | gov_checkin_obligations_kind_chk | CHECK | `kind` só DIARIO | 20261229100000_gt_19_checkins |
| gov_checkin_obligations | gov_checkin_obligations_subject_chk | CHECK | `subject_key` é `client` ou `ad:<ad_account_id>` (D-01 = C) | 20261229100000_gt_19_checkins |
| gov_checkin_obligations | gov_checkin_obligations_status_chk | CHECK | `status` só PENDENTE, DISPENSADO_FOLGA, DISPENSADO_FERIADO, DISPENSADO_CLIENTE_PAUSADO, SUBSTITUIDO ou SEM_RESPONSAVEL | 20261229100000_gt_19_checkins |
| gov_checkin_obligations | gov_checkin_obligations_mode_chk | CHECK | `mode` só SOMBRA ou ATIVO | 20261229100000_gt_19_checkins |
| gov_checkin_obligations | gov_checkin_obligations_responsavel_chk | CHECK | `responsible_user_id` e `responsible_role` nulos juntos; papel só TITULAR ou SUBSTITUTO | 20261229100000_gt_19_checkins |
| gov_checkin_obligations | gov_checkin_obligations_status_responsavel_chk | CHECK | PENDENTE tem responsável; SEM_RESPONSAVEL não tem | 20261229100000_gt_19_checkins |
| gov_checkin_obligations | gov_checkin_obligations_dispensa_chk | CHECK | `dispensed_at` e `dispense_reason` nulos juntos ou preenchidos juntos (motivo não vazio, status DISPENSADO_*) | 20261229100000_gt_19_checkins |
| gov_checkin_obligations | gov_checkin_obligations_policy_versions_chk | CHECK | `policy_versions` é objeto JSON | 20261229100000_gt_19_checkins |
| gov_checkin_obligations | gov_obl_pendente_idx | índice parcial | obrigações PENDENTE por organização e vencimento | 20261229100000_gt_19_checkins |
| gov_checkin_obligations | gov_checkin_obligations_so_dispensa | gatilho | UPDATE só PENDENTE -> DISPENSADO_* com `dispensed_at` e motivo, sem mexer no resto, e só sem check-in registrado; UPDATE idêntico passa (função de mesmo nome) | 20261229100000_gt_19_checkins |
| gov_checkin_obligations | gov_checkin_obligations_no_delete | gatilho | recusa DELETE (função `gov_checkin_obligations_sem_apagar`) | 20261229100000_gt_19_checkins |
| gov_checkin_obligations | gov_checkin_obligations_no_truncate | gatilho | recusa TRUNCATE (mesma função) | 20261229100000_gt_19_checkins |
| gov_checkins | gov_checkins_resultado_chk | CHECK | `resultado` só NORMAL, PROBLEMA, ACAO_TOMADA, AGUARDANDO_TERCEIRO ou PRECISA_APROVACAO | 20261229100000_gt_19_checkins |
| gov_checkins | gov_checkins_recorded_role_chk | CHECK | `recorded_role` só TITULAR, SUBSTITUTO, APOIO, OWNER ou ADMIN | 20261229100000_gt_19_checkins |
| gov_checkins | gov_checkins_nota_chk | CHECK | `nota` nula ou não vazia | 20261229100000_gt_19_checkins |
| gov_checkins | gov_checkins_ressalva_chk | CHECK | `ressalva` nula ou não vazia | 20261229100000_gt_19_checkins |
| gov_checkins | gov_checkins_retificacao_chk | CHECK | retificação (`supersedes_id` preenchido) tem nota e não aponta para si mesma | 20261229100000_gt_19_checkins |
| gov_checkins | gov_checkins_prefill_chk | CHECK | `prefill_snapshot` é objeto JSON | 20261229100000_gt_19_checkins |
| gov_checkins | gov_checkins_original_uq | índice único parcial | um check-in original (`supersedes_id` nulo) por obrigação (T4) | 20261229100000_gt_19_checkins |
| gov_checkins | gov_checkins_cadeia_uq | índice único parcial | cada linha é retificada no máximo uma vez: cadeia linear, só a cabeça é corrigida | 20261229100000_gt_19_checkins |
| gov_checkins | gov_checkins_calcula_late | gatilho | BEFORE INSERT: retificação só sobre check-in já existente da mesma obrigação e ainda cabeça da cadeia (sem ciclo; toda cadeia chega ao original); `recorded_at` = relógio do servidor (ms) e `late` = `recorded_at > due_at` da obrigação, lida com FOR SHARE; sobrescreve o que a aplicação mandar (função de mesmo nome) | 20261229100000_gt_19_checkins |
| gov_checkins | gov_checkins_no_update_delete | gatilho | tabela só de inserção: recusa UPDATE e DELETE (função `gov_checkins_somente_insercao`) | 20261229100000_gt_19_checkins |
| gov_checkins | gov_checkins_no_truncate | gatilho | tabela só de inserção: recusa TRUNCATE (mesma função) | 20261229100000_gt_19_checkins |
| gov_notifications | gov_notifications_kind_chk | CHECK | `kind` só CHECKIN_VENCIDO, SEM_TITULAR, FONTE_OBSOLETA ou ESCALADA_OWNER | 20261229100000_gt_19_checkins |
| gov_notifications | gov_notifications_state_chk | CHECK | `state` só pendente, enviado, sombra, descartado ou falhou | 20261229100000_gt_19_checkins |
| gov_notifications | gov_notifications_mode_chk | CHECK | ATIVO nunca fica em `sombra`; SOMBRA só fica em `sombra` ou `descartado` (nunca é enviado, GOV-19) | 20261229100000_gt_19_checkins |
| gov_notifications | gov_notifications_enviado_chk | CHECK | `sent_at` preenchido se e só se `state` = enviado | 20261229100000_gt_19_checkins |
| gov_notifications | gov_notifications_dedupe_chk | CHECK | `dedupe_key` não vazia | 20261229100000_gt_19_checkins |
| gov_notifications | gov_notifications_entrega_chk | CHECK | `deliver_after` não antes de `detected_at` | 20261229100000_gt_19_checkins |
| gov_notifications | gov_notifications_payload_chk | CHECK | `payload` é objeto JSON | 20261229100000_gt_19_checkins |
| gov_notifications | gov_notifications_fila_idx | índice parcial | fila dos avisos `pendente` por `deliver_after` | 20261229100000_gt_19_checkins |
| ibge_ufs | ibge_ufs_sigla_chk | CHECK | `sigla` da UF com exatamente duas letras maiúsculas ASCII (`^[A-Z]{2}$`) | 20261224170000_hub_12_ibge_lite |
| ibge_ufs | ibge_ufs_codigo_chk | CHECK | `codigo` IBGE da UF com exatamente dois dígitos (`^[0-9]{2}$`) | 20261224170000_hub_12_ibge_lite |
| ibge_municipios | ibge_municipios_codigo_chk | CHECK | `codigo` IBGE do município com exatamente sete dígitos (`^[0-9]{7}$`) | 20261224170000_hub_12_ibge_lite |
| ibge_municipios | ibge_municipios_lat_chk | CHECK | `latitude` válida no intervalo `-90` a `90` | 20261224170000_hub_12_ibge_lite |
| ibge_municipios | ibge_municipios_lng_chk | CHECK | `longitude` válida no intervalo `-180` a `180` | 20261224170000_hub_12_ibge_lite |
| ibge_municipio_aliases | ibge_municipio_aliases_metodo_chk | CHECK | `metodo` do alias só `ALIAS` ou `MANUAL` | 20261224170000_hub_12_ibge_lite |
| ig_dm_conversations | ig_dm_conversations_unread_chk | CHECK | contagem de não lidas maior ou igual a 0 | 20261224180000_ig_dm_caixa_direct |
| ig_dm_conversations | ig_dm_conversations_preview_chk | CHECK | prévia da última mensagem com até 140 caracteres | 20261224180000_ig_dm_caixa_direct |
| ig_dm_conversations | ig_dm_conversations_direction_chk | CHECK | direção da última mensagem só `in` ou `out` | 20261224180000_ig_dm_caixa_direct |
| ig_dm_messages | ig_dm_messages_direction_chk | CHECK | direção só `in` ou `out` | 20261224180000_ig_dm_caixa_direct |
| ig_dm_messages | ig_dm_messages_origin_chk | CHECK | origem só contato, equipe, automacao ou instagram | 20261224180000_ig_dm_caixa_direct |
| ig_dm_messages | ig_dm_messages_kind_chk | CHECK | tipo só texto, resposta_story, mencao_story, anexo ou nao_suportada | 20261224180000_ig_dm_caixa_direct |
| ig_dm_messages | ig_dm_messages_status_chk | CHECK | status só recebida, enviada, falhou ou nao_confirmada | 20261224180000_ig_dm_caixa_direct |
| ig_dm_messages | ig_dm_messages_via_chk | CHECK | via só webhook, poll ou envio | 20261224180000_ig_dm_caixa_direct |
| ig_dm_messages | ig_dm_messages_text_chk | CHECK | texto da mensagem com até 2.000 caracteres | 20261224180000_ig_dm_caixa_direct |
| ads_accounts | ads_accounts_billing_entity_chk | CHECK | `billing_entity` nulo ou FSOB, FOREIGN, UNKNOWN (`NOT VALID`) | 20261228120000_hub_4_regime_fiscal |
| ads_accounts | ads_accounts_billing_entity_source_chk | CHECK | `billing_entity_source` nulo ou INFERRED_CURRENCY, DOCUMENT, MANUAL (`NOT VALID`) | 20261228120000_hub_4_regime_fiscal |
| hub_tax_regime_versions | hub_tax_regime_versions_platform_chk | CHECK | `platform` só META ou GOOGLE | 20261228120000_hub_4_regime_fiscal |
| hub_tax_regime_versions | hub_tax_regime_versions_entity_chk | CHECK | `billing_entity` só FSOB, GOOGLE_BR, FOREIGN ou ANY | 20261228120000_hub_4_regime_fiscal |
| hub_tax_regime_versions | hub_tax_regime_versions_mode_chk | CHECK | `mode` só NONE, IN, OUT ou MIX | 20261228120000_hub_4_regime_fiscal |
| hub_tax_regime_versions | hub_tax_regime_versions_status_chk | CHECK | `status` só CONFIRMED, PROVISIONAL ou UNKNOWN | 20261228120000_hub_4_regime_fiscal |
| hub_tax_regime_versions | hub_tax_regime_versions_factor_chk | CHECK | fator é texto decimal com ponto | 20261228120000_hub_4_regime_fiscal |
| hub_tax_regime_versions | hub_tax_regime_versions_vigencia_chk | CHECK | `valid_to` nulo ou depois de `valid_from` | 20261228120000_hub_4_regime_fiscal |
| hub_tax_regime_versions | hub_tax_regime_versions_supersedes_chk | CHECK | linha não substitui a si mesma | 20261228120000_hub_4_regime_fiscal |
| hub_tax_regime_versions | hub_tax_regime_versions_no_update_delete | gatilho | só inserção: recusa UPDATE e DELETE (função `hub_tax_regime_somente_insercao`) | 20261228120000_hub_4_regime_fiscal |
| hub_tax_regime_versions | hub_tax_regime_versions_no_truncate | gatilho | só inserção: recusa TRUNCATE (mesma função) | 20261228120000_hub_4_regime_fiscal |
| hub_store_units | hub_store_units_alcance_chk | CHECK | `alcance` nulo (desconhecido) ou LOCAL, REGIONAL, ESTADUAL, NACIONAL, ECOMMERCE | 20261228180000_hub_10_cadastro_hub |
| hub_store_units | hub_store_units_geo_chk | CHECK | precisão do geocódigo na lista; `lat` e `lng` juntos e no intervalo | 20261228180000_hub_10_cadastro_hub |
| hub_store_units | hub_store_units_raio_chk | CHECK | `max_radius_km` maior que 0 | 20261228180000_hub_10_cadastro_hub |
| hub_identities | hub_identities_kind_chk | CHECK | `kind` só os tipos de identidade do PLANO_HUB 3.3 | 20261228180000_hub_10_cadastro_hub |
| hub_identities | hub_identities_telefone_chk | CHECK | WHATSAPP e PHONE só como contactKey, nunca o número digitado | 20261228180000_hub_10_cadastro_hub |
| hub_identities | hub_identities_trust_chk | CHECK | `trust` de 0 a 90 | 20261228180000_hub_10_cadastro_hub |
| hub_field_claims | hub_field_claims_source_chk | CHECK | `source` só as origens do PLANO_HUB 2.3 | 20261228180000_hub_10_cadastro_hub |
| hub_field_claims | hub_field_claims_polarity_chk | CHECK | `polarity` só AFIRMA ou NEGA | 20261228180000_hub_10_cadastro_hub |
| hub_field_claims | hub_field_claims_status_chk | CHECK | `status` só ATIVA, PENDENTE, SUPERADA, EXPIRADA, REVOGADA ou QUARENTENA | 20261228180000_hub_10_cadastro_hub |
| hub_field_claims | hub_field_claims_telefone_chk | CHECK | afirmação de telefone só como contactKey | 20261228180000_hub_10_cadastro_hub |
| hub_field_claims | hub_field_claims_trust_chk | CHECK | `trust` de 0 a 90 | 20261228180000_hub_10_cadastro_hub |
| hub_budget_targets | hub_budget_targets_platform_chk | CHECK | `platform` só META, GOOGLE ou TOTAL | 20261228180000_hub_10_cadastro_hub |
| hub_budget_targets | hub_budget_targets_month_chk | CHECK | `month` no formato AAAA-MM | 20261228180000_hub_10_cadastro_hub |
| hub_budget_targets | hub_budget_targets_basis_chk | CHECK | bases só GROSS, MEDIA_NET ou UNKNOWN | 20261228180000_hub_10_cadastro_hub |
| hub_budget_targets | hub_budget_targets_valores_chk | CHECK | centavos nunca negativos | 20261228180000_hub_10_cadastro_hub |
| hub_budget_targets | hub_budget_targets_trust_chk | CHECK | `trust` de 0 a 90 | 20261228180000_hub_10_cadastro_hub |
| hub_budget_targets | hub_budget_targets_cliente_uq | índice único parcial | uma meta do cliente todo (`unit_id` nulo) por plataforma e mês | 20261228180000_hub_10_cadastro_hub |
| hub_episode_ledger | hub_episode_ledger_form_category_chk | CHECK | `form_category` nulo ou uma das 10 opções do formulário | 20261229120000_hub_20_episodios |
| hub_episode_ledger | hub_episode_ledger_category_chk | CHECK | `category` só as categorias do livro (PLANO_HUB 3.3) | 20261229120000_hub_20_episodios |
| hub_episode_ledger | hub_episode_ledger_severity_chk | CHECK | `severity` nulo ou P1 a P4 | 20261229120000_hub_20_episodios |
| hub_episode_ledger | hub_episode_ledger_source_chk | CHECK | `source` só as fontes do livro | 20261229120000_hub_20_episodios |
| hub_episode_ledger | hub_episode_ledger_confidence_chk | CHECK | `confidence` só ALTA, MEDIA ou BAIXA | 20261229120000_hub_20_episodios |
| hub_episode_ledger | hub_episode_ledger_precision_chk | CHECK | precisão na lista; só DESCONHECIDO fica sem `started_at` | 20261229120000_hub_20_episodios |
| hub_episode_ledger | hub_episode_ledger_via_chk | CHECK | `discovered_via` nulo ou na lista | 20261229120000_hub_20_episodios |
| hub_episode_ledger | hub_episode_ledger_money_band_chk | CHECK | `money_band_by_manager` nulo ou uma das faixas do formulário | 20261229120000_hub_20_episodios |
| hub_episode_ledger | hub_episode_ledger_phase_chk | CHECK | `phase` só H0, H1, H2 ou H3P | 20261229120000_hub_20_episodios |
| hub_episode_ledger | hub_episode_ledger_valores_chk | CHECK | centavos, horas paradas e tempo do formulário nunca negativos | 20261229120000_hub_20_episodios |
| hub_episode_weekly | hub_episode_weekly_answer_chk | CHECK | `answer` só NADA ou REGISTREI | 20261229120000_hub_20_episodios |
| hub_episode_weekly | hub_episode_weekly_segunda_chk | CHECK | `week_start` é uma segunda-feira | 20261229120000_hub_20_episodios |

## Pendência: VALIDATE dos CHECKs da prova de permissão (1.21)

Os 6 CHECKs da prova de permissão WhatsApp (`leads` e `channel_contacts`: `_category_chk`, `_source_chk` e `_todos_chk`) entraram `NOT VALID`. Validar em migração própria, **7 dias depois do escritor da 1.21 em produção** (o deploy do backend com `backend/src/modules/crm/permissaoWhatsapp.ts`; a data conta do deploy, não do merge). Antes, conferir no banco real que nenhuma linha viola (as consultas devem voltar 0):

```sql
SELECT count(*) FROM leads WHERE num_nonnulls(whatsapp_opt_in_at, whatsapp_opt_in_source, whatsapp_opt_in_text_version, whatsapp_opt_in_category) NOT IN (0, 4);
SELECT count(*) FROM channel_contacts WHERE num_nonnulls(whatsapp_opt_in_at, whatsapp_opt_in_source, whatsapp_opt_in_text_version, whatsapp_opt_in_category) NOT IN (0, 4);
```

A migração (lock SHARE UPDATE EXCLUSIVE, não bloqueia leitura nem escrita):

```sql
SET lock_timeout = '3s';
ALTER TABLE "leads" VALIDATE CONSTRAINT "leads_whatsapp_opt_in_category_chk";
ALTER TABLE "leads" VALIDATE CONSTRAINT "leads_whatsapp_opt_in_source_chk";
ALTER TABLE "leads" VALIDATE CONSTRAINT "leads_whatsapp_opt_in_todos_chk";
ALTER TABLE "channel_contacts" VALIDATE CONSTRAINT "channel_contacts_whatsapp_opt_in_category_chk";
ALTER TABLE "channel_contacts" VALIDATE CONSTRAINT "channel_contacts_whatsapp_opt_in_source_chk";
ALTER TABLE "channel_contacts" VALIDATE CONSTRAINT "channel_contacts_whatsapp_opt_in_todos_chk";
-- Volta: nada a desfazer (VALIDATE não muda dado; para voltar a NOT VALID, DROP e ADD ... NOT VALID de novo).
```

Depois dela, os inventários de CHECK em `backend/src/test/automationTables.db.test.ts` (conjunto `depois`) passam a esperar `convalidated = true` para os três de `channel_contacts`.

## contact_suppressions: chave do hash

`contact_hash` é HMAC-SHA256 com chave do ambiente (L385, L392 b; INFERÊNCIA: derivada de `APP_ENCRYPTION_KEY`, como `utils/ipHash.ts`, decisão da IG.4a-c). Trocar a chave invalida todos os hashes: o descadastro antigo deixa de bater com o contato. Troca de chave exige plano de recálculo antes.

## 6.6-e: conhecimento por cliente e volta

A migração `20261221161200_6_6_e_knowledge_items` é aditiva e cria a tabela vazia `knowledge_items`. Sem backfill, rotas ou telas. O índice `(organization_id, client_id)` e as FKs estão no Prisma; os três CHECKs acima são mantidos só no SQL.

A FK composta `(client_id, organization_id)` aponta para `clients(id, organization_id)` e impede vínculo com cliente de outra organização, também no UPDATE. O novo índice único `clients_id_organization_id_key` não pode encontrar duplicatas porque `clients.id` já é PK. A FK da organização usa RESTRICT, como `ai_suggestions`; a do cliente também usa RESTRICT (padrão de `docs/MIGRACOES.md`): o DELETE físico do cliente é barrado enquanto houver itens. Anonimizar ou cancelar o cadastro não é afetado. As FKs dos autores internos usam SET NULL.

Limites escolhidos nesta pista: título de 1 a 200 caracteres, conteúdo de 1 a 50.000 caracteres e versão positiva com padrão 1. `updated_at` tem default no banco e `@updatedAt` no Prisma; quem escrever SQL direto deve atualizá-lo e incrementar a versão ao editar. Não há histórico automático nem gatilho de edição.

Down manual (destrutivo apenas para os itens desta funcionalidade; fazer backup antes se já houver conteúdo e interromper os escritores da base):

```sql
SET lock_timeout = '3s';
BEGIN;
DROP TABLE "knowledge_items";
DROP INDEX "clients_id_organization_id_key";
COMMIT;
```

O DROP não usa CASCADE: se outra migração passar a depender do índice, a volta falha e a transação preserva os objetos. Em ambiente gerenciado pelo Prisma, reconciliar também o histórico de migrações no procedimento de rollback; executar o SQL acima não altera `_prisma_migrations`. Para ensaiar sem alterar o histórico, executar down e up dentro de uma transação externa e terminar com ROLLBACK, omitindo BEGIN/COMMIT dos trechos internos.

## 6.6/1: tipo do item da base e volta

A migração `20261222100000_6_6_1_knowledge_kind` acrescenta `kind TEXT NOT NULL DEFAULT 'OUTROS'` (default constante: só metadado) e o CHECK
`knowledge_items_kind_chk`. O CHECK entra validado, e não `NOT VALID` como pede a regra N-1 de `docs/MIGRACOES.md`: a regra protege contra o
código antigo gravando valor fora do CHECK, e nenhum código no ar grava `knowledge_items` (a 6.6-e não tem escritor); toda linha existente
recebe o default, que cumpre o CHECK. A validação percorre a tabela, vazia ou mínima, sob `lock_timeout` de 3 s.

Down manual. Antes, parar quem lê ou grava a coluna: desligar `AI_KNOWLEDGE_ENABLED` e `AI_KNOWLEDGE_CONTEXT_ENABLED` e esperar as
chamadas de IA em voo terminarem, ou já voltar o app para a versão anterior à 6.6/1 (a leitura do montador consulta `kind`):

```sql
SET lock_timeout = '3s';
BEGIN;
ALTER TABLE "knowledge_items" DROP CONSTRAINT "knowledge_items_kind_chk";
ALTER TABLE "knowledge_items" DROP COLUMN "kind";
COMMIT;
```

## 6.7: resposta a comentário e volta

A migração `20261222110000_6_7_resposta_comentario` acrescenta a `ai_suggestions` seis colunas nulas (`ig_user_id`, `comment_id`, `send_status`,
`sent_at`, `sent_reply_id`, `send_error`), os CHECKs `ai_suggestions_comentario_chk` e `ai_suggestions_envio_chk` e a FK composta
`ai_suggestions_comentario_fkey` para `organic_comments(client_id, ig_user_id, id)` com ON DELETE CASCADE, todos `NOT VALID` (N-1). Também troca
`ai_suggestions_alvo_chk` pela versão que aceita `comment_id`, com o mesmo nome e ainda `NOT VALID`. Isso afrouxa a regra (o código no ar continua
a cumpri-la); o `DROP CONSTRAINT` leva a marca `segunda-versao` que o CI exige. As pastas `20261222110100_6_7_comentario_idx` e
`20261222110200_6_7_comentario_pendente_uq` criam os dois índices com `CONCURRENTLY`, um por arquivo. O índice único não tem precheck:
`comment_id` nasce nulo e só o código da 6.7 o grava.

Validar depois de 7 dias com o escritor da 6.7 no ar (migração nova, sem linha em `scripts/precheck/6_5_1_validar.sql`, que já confere o alvo novo):
`ALTER TABLE "ai_suggestions" VALIDATE CONSTRAINT` para `ai_suggestions_alvo_chk`, `ai_suggestions_comentario_chk`, `ai_suggestions_envio_chk`
e `ai_suggestions_comentario_fkey`.

Down manual, nesta ordem (R6 da revisão): desligar a chave não basta, porque o backend da 6.7 lê `ig_user_id` e `comment_id` em toda
listagem e decisão da 6.11, de qualquer tipo, mesmo com a chave desligada.

1. Desligar `AI_COMMENT_REPLY_ENABLED` e esperar os envios em curso (nenhuma linha com `send_status = 'SENDING'` recente; as antigas são
   envio incerto, conferir no Instagram e anotar antes de apagar).
2. Fazer backup das sugestões de comentário, se houver, e apagá-las (`DELETE FROM "ai_suggestions" WHERE "comment_id" IS NOT NULL;`):
   elas não cumprem o CHECK antigo, e a versão anterior mostraria as pendentes como uma aprovação comum, sem publicar.
3. Voltar **todas** as instâncias do backend para a versão anterior à 6.7 (cliente Prisma N-1) e esperar drenar as requisições da versão
   nova. Só então mexer no banco: com qualquer instância da 6.7 no ar, o `DROP COLUMN` derruba a tela de aprovação de todos os tipos.
4. Rodar (o `DELETE` repete o passo 2 para o que entrou no meio tempo):

```sql
DROP INDEX CONCURRENTLY IF EXISTS "ai_suggestions_comentario_pendente_uq";
DROP INDEX CONCURRENTLY IF EXISTS "ai_suggestions_comentario_idx";
SET lock_timeout = '3s';
BEGIN;
DELETE FROM "ai_suggestions" WHERE "comment_id" IS NOT NULL;
ALTER TABLE "ai_suggestions" DROP CONSTRAINT "ai_suggestions_alvo_chk";
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_alvo_chk" CHECK (num_nonnulls("lead_id", "channel_contact_id") >= 1) NOT VALID;
ALTER TABLE "ai_suggestions" DROP CONSTRAINT "ai_suggestions_comentario_fkey";
ALTER TABLE "ai_suggestions" DROP CONSTRAINT "ai_suggestions_comentario_chk";
ALTER TABLE "ai_suggestions" DROP CONSTRAINT "ai_suggestions_envio_chk";
ALTER TABLE "ai_suggestions" DROP COLUMN "ig_user_id", DROP COLUMN "comment_id", DROP COLUMN "send_status",
  DROP COLUMN "sent_at", DROP COLUMN "sent_reply_id", DROP COLUMN "send_error";
COMMIT;
```

Os dois `DROP INDEX CONCURRENTLY` rodam fora da transação, cada um sozinho. Reconciliar `_prisma_migrations` como nas seções acima.

## 6.8/1: mensagem da IA aprovada e volta

A migração `20261222120000_6_8_1_mensagem_ia_aprovada` acrescenta a `chat_messages` as colunas nulas `ai_suggestion_id` e
`approved_by_user_id` e o CHECK `chat_messages_ia_aprovada_chk` (`NOT VALID`): linha nova ou alterada com `sender = 'AI'` exige as duas.
O único escritor é `gravarMensagemIa` (`backend/src/modules/ai/whatsappPortao.store.ts`), que confere na mesma transação que a sugestão foi
aprovada por quem consta em `approved_by_user_id`. Sem FK para `ai_suggestions` (a exclusão do titular apaga a sugestão e a mensagem fica).

Validar depois de 7 dias com o código da 6.8/1 no ar (antes, conferir que a consulta abaixo não devolve linha):

```sql
SELECT id FROM chat_messages WHERE sender = 'AI' AND (ai_suggestion_id IS NULL OR approved_by_user_id IS NULL) LIMIT 20;
ALTER TABLE "chat_messages" VALIDATE CONSTRAINT "chat_messages_ia_aprovada_chk";
```

Down manual, nesta ordem: desligar `AI_WHATSAPP_SUGGEST_ENABLED`; voltar **todas** as instâncias do backend para a versão anterior à 6.8/1
(o cliente Prisma novo lê as duas colunas em toda consulta de `chat_messages`) e esperar drenar; só então:

```sql
SET lock_timeout = '3s';
ALTER TABLE "chat_messages" DROP CONSTRAINT "chat_messages_ia_aprovada_chk";
ALTER TABLE "chat_messages" DROP COLUMN "ai_suggestion_id", DROP COLUMN "approved_by_user_id";
```

## 1C.3: código de uso único da conexão e volta

A migração `20261223100000_1c_3_codigo_conexao` cria `whatsapp_connection_codes` vazia, com as FKs `whatsapp_connection_codes_organization_id_fkey`
(para `organizations`) e `whatsapp_connection_codes_client_id_organization_id_fkey` (composta, para `clients(id, organization_id)`), as duas com
ON DELETE RESTRICT, e os três CHECKs da tabela acima, tudo `NOT VALID`. As pastas `20261223100100_1c_3_codigo_hash_uq` (único em `code_hash`) e
`20261223100200_1c_3_codigo_cliente_idx` (`organization_id, client_id`) criam os índices com `CONCURRENTLY`, um por arquivo; sem precheck, a
tabela nasce vazia. Os dois índices estão no `schema.prisma`; o que só o SQL sabe é o `NOT VALID`.

Validar depois de 7 dias com o código da 1C.3 no ar:
`ALTER TABLE "whatsapp_connection_codes" VALIDATE CONSTRAINT` para as duas FKs e os três CHECKs.

Down manual, nesta ordem: desligar `WHATSAPP_CONNECTION_START_ENABLED`; voltar **todas** as instâncias do backend para a versão anterior à 1C.3
(o cliente Prisma novo conhece o modelo, mas só a rota lê a tabela) e esperar drenar; só então (a trilha em `governance_events` fica):

```sql
DROP INDEX CONCURRENTLY IF EXISTS "whatsapp_connection_codes_org_client_idx";
DROP INDEX CONCURRENTLY IF EXISTS "whatsapp_connection_codes_code_hash_key";
SET lock_timeout = '3s';
DROP TABLE "whatsapp_connection_codes";
```

## 6.8/2: resposta da IA no WhatsApp e volta

A migração `20261223110000_6_8_2_resposta_whatsapp` acrescenta a `ai_suggestions` a coluna nula `conversation_id`, o CHECK
`ai_suggestions_conversa_chk` e a FK `ai_suggestions_conversa_fkey` para `chat_conversations(id)` com ON DELETE CASCADE, ambos `NOT VALID` (N-1),
e troca `ai_suggestions_alvo_chk` pela versão que aceita `conversation_id`, com o mesmo nome e ainda `NOT VALID`. É afrouxar (o código no ar
continua cumprindo a regra); o `DROP CONSTRAINT` leva a marca `segunda-versao` exigida pelo CI. As pastas `20261223110100_6_8_2_conversa_idx` e
`20261223110200_6_8_2_conversa_pendente_uq` criam os dois índices com `CONCURRENTLY`, um por arquivo. O índice único não tem precheck:
`conversation_id` nasce nulo e só o código da 6.8/2 o grava. O roteiro `scripts/precheck/6_5_1_validar.sql` já conta `conversation_id`.

Validar depois de 7 dias com o escritor da 6.8/2 no ar: `ALTER TABLE "ai_suggestions" VALIDATE CONSTRAINT` para `ai_suggestions_alvo_chk`
(com o roteiro sem linha), `ai_suggestions_conversa_chk` e `ai_suggestions_conversa_fkey`.

Down manual, nesta ordem: o backend da 6.8/2 lê `conversation_id` em toda listagem e decisão da 6.11, de qualquer tipo, mesmo com a chave
desligada.

1. Desligar `AI_WHATSAPP_SUGGEST_ENABLED` e esperar a fila esvaziar (nenhuma linha `AI_REPLY` em `PENDING`, `RETRY` ou `SENDING`; a validade é de
   15 min).
2. Fazer backup das sugestões de WhatsApp, se houver, e apagá-las (`DELETE FROM "ai_suggestions" WHERE "conversation_id" IS NOT NULL;`). As
   mensagens da IA já gravadas ficam na conversa (`chat_messages` não tem FK para a sugestão).
3. Voltar **todas** as instâncias do backend para a versão anterior à 6.8/2 e esperar drenar as requisições da versão nova.
4. Rodar (o `DELETE` repete o passo 2 para o que entrou no meio tempo):

```sql
DROP INDEX CONCURRENTLY IF EXISTS "ai_suggestions_conversa_pendente_uq";
DROP INDEX CONCURRENTLY IF EXISTS "ai_suggestions_conversa_idx";
SET lock_timeout = '3s';
BEGIN;
DELETE FROM "ai_suggestions" WHERE "conversation_id" IS NOT NULL;
ALTER TABLE "ai_suggestions" DROP CONSTRAINT "ai_suggestions_alvo_chk";
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_alvo_chk" CHECK (num_nonnulls("lead_id", "channel_contact_id", "comment_id") >= 1) NOT VALID;
ALTER TABLE "ai_suggestions" DROP CONSTRAINT "ai_suggestions_conversa_fkey";
ALTER TABLE "ai_suggestions" DROP CONSTRAINT "ai_suggestions_conversa_chk";
ALTER TABLE "ai_suggestions" DROP COLUMN "conversation_id";
COMMIT;
```

Os dois `DROP INDEX CONCURRENTLY` rodam fora da transação, cada um sozinho. Reconciliar `_prisma_migrations` como nas seções acima.

## HUB.6: retro horário da Black Friday 2025 e volta

A migração `20261224100000_hub_6_retro_hora` cria `hub_retro_account_hour` (Insights por hora no nível conta, chave primária
`ad_account_id, date, hour`) e `hub_backfill_progress` (progresso do `backend/scripts/hub-backfill.mjs` por job e conta), as duas vazias.
As FKs `hub_retro_account_hour_client_id_fkey` e `hub_backfill_progress_client_id_fkey` (para `clients`, ON DELETE RESTRICT) e o CHECK
`hub_retro_account_hour_hour_chk` entram `NOT VALID`. Sem índice além das chaves primárias. Só o script grava, e só com
`HUB_BACKFILL_ENABLED=1`.

Validar depois de 7 dias com o código da HUB.6 no ar:
`ALTER TABLE ... VALIDATE CONSTRAINT` para as duas FKs e o CHECK.

Down manual, nesta ordem: não rodar o script; voltar **todas** as instâncias do backend para a versão anterior à HUB.6 (o cliente Prisma
novo conhece os modelos, mas nada do app lê as tabelas) e esperar drenar; só então (o dado do retro se perde: exportar antes se já rodou):

```sql
SET lock_timeout = '3s';
DROP TABLE "hub_backfill_progress";
DROP TABLE "hub_retro_account_hour";
```

## FIX-lead-cliente: roteamento do lead e volta

Pastas `20261224110000_fix_lead_cliente_roteamento` (colunas `routing_*` em `ads_leads`, `ads_lead_quarantine`, `lead_routing_links` e os CHECKs) e `20261224110100` a `20261224111200` (um `CREATE INDEX CONCURRENTLY` cada; a tabela `lead_routing_epoch` e as colunas `routing_version`/`routing_epoch` também estão na primeira). Nenhuma linha existente é preenchida pela migração: o estado das linhas antigas é `backend/scripts/backfill-fix-lead-cliente.mjs` (contagem por padrão, `--aplicar` só com o ok do dono). Enquanto a linha antiga estiver sem estado, o código novo a retém em toda leitura; `LEAD_OWNER_GUARD_DISABLED=1` volta ao comportamento anterior sem mexer no banco.

Volta (manual, ordem inversa). Antes: `LEAD_OWNER_GUARD_DISABLED=1` e voltar TODAS as instâncias do backend para a versão anterior (o cliente Prisma novo seleciona as colunas `routing_*`). As pendências de `ads_lead_quarantine` só têm ids; se precisar guardar, exportar antes.

```sql
DROP INDEX CONCURRENTLY IF EXISTS "ads_leads_sem_ref_form_idx";
DROP INDEX CONCURRENTLY IF EXISTS "ads_leads_campaign_id_idx";
DROP INDEX CONCURRENTLY IF EXISTS "ads_leads_adset_id_idx";
DROP INDEX CONCURRENTLY IF EXISTS "ads_leads_roteamento_sujo_idx";
DROP INDEX CONCURRENTLY IF EXISTS "ads_leads_roteamento_retido_idx";
DROP INDEX CONCURRENTLY IF EXISTS "ads_leads_page_id_idx";
DROP INDEX CONCURRENTLY IF EXISTS "ads_leads_ad_id_idx";
DROP INDEX CONCURRENTLY IF EXISTS "ads_adsets_pagina_idx";
DROP INDEX CONCURRENTLY IF EXISTS "ads_creatives_page_id_idx";
DROP INDEX CONCURRENTLY IF EXISTS "ads_campaigns_id_idx";
DROP INDEX CONCURRENTLY IF EXISTS "ads_adsets_id_idx";
DROP INDEX CONCURRENTLY IF EXISTS "ads_ads_id_idx";
BEGIN;
SET LOCAL lock_timeout = '3s';
DROP TABLE IF EXISTS "lead_routing_epoch";
DROP TABLE IF EXISTS "lead_routing_links";
DROP TABLE IF EXISTS "ads_lead_quarantine";
ALTER TABLE "ads_leads" DROP CONSTRAINT IF EXISTS "ads_leads_routing_state_chk";
ALTER TABLE "ads_leads" DROP COLUMN IF EXISTS "routing_epoch",
  DROP COLUMN IF EXISTS "routing_version",
  DROP COLUMN IF EXISTS "routing_released_at",
  DROP COLUMN IF EXISTS "routing_dirty_at",
  DROP COLUMN IF EXISTS "routing_checked_at",
  DROP COLUMN IF EXISTS "routing_reason",
  DROP COLUMN IF EXISTS "routing_owner_client_id",
  DROP COLUMN IF EXISTS "routing_state";
DELETE FROM "_prisma_migrations" WHERE "migration_name" LIKE '2026122411%_fix_lead_cliente_%';
COMMIT;
```

Cada `DROP INDEX CONCURRENTLY` roda fora de transação, sozinho. Ensaiado no banco de teste: aplicar, voltar e aplicar de novo (relatório da tarefa).

### Trava do roteamento: teto e limitações aceitas

Toda transação que toma a trava global do roteamento (`routingLock`, trava consultiva de transação `growthos:lead_routing`) recebe, na mesma transação e antes de adquiri-la:
- `SET LOCAL idle_in_transaction_session_timeout`;
- `SET LOCAL statement_timeout`;
- `SET LOCAL lock_timeout` (a espera pela trava).

Assim, no instante em que o servidor concede a trava, a sessão já tem teto: uma réplica que pare logo depois da aquisição, sem mandar mais nenhum comando, é encerrada pelo servidor. Nenhum outro caminho do código toma essa trava fora de `routingLock`. Durante o comando de aquisição, o `statement_timeout` vale o maior entre o teto e a espera, para não encurtar a espera; com a trava na mão, volta ao teto e o `lock_timeout` cai para 3 s (travas de linha).

O teto ocioso e o de comando usam o valor de `LEAD_ROUTING_TX_CEILING_MS`, com padrão de 20000. Passou do teto, o servidor reage assim:
- comando longo: é cancelado (57014);
- transação parada entre comandos, como réplica suspensa ou rede caída: a sessão é encerrada (25P03).

Nos dois casos a transação aborta e a trava sai. Depois disso:
- a ingestão grava o lead retido e sujo pelo fallback, sem perda;
- os jobs (estrutura, formulário, vínculo, reavaliação) tentam de novo na próxima passada.

Limitações aceitas (trabalho proporcional ao histórico sob a trava, cortado pelo teto):
- **Troca de página de formulário:** retira a prova de todas as linhas sem anúncio nem página do formulário numa transação. Acima do teto, a troca fica adiada e é tentada de novo a cada passada. O webhook continua gravando os leads novos.
- **Ingestão:** grava o vetor inteiro de uma busca numa transação. Acima do teto, os leads entram retidos pelo fallback e esperam a reavaliação.
- **Estrutura:** a retirada das linhas que dependem do que mudou num lote (anúncio, conjunto, campanha ou página) vai na mesma transação do lote. A diferença é calculada pelos itens do lote, sem foto da estrutura inteira.
- **Mudança de vínculo do cliente** (rotas e rede de 1 min): retirada na mesma transação.

Com o volume atual de leads, isso é aceitável. A reengenharia por lotes (retirada e gravação em transações limitadas com controle de época) fica para quando um formulário ou uma página passar de 50 mil leads, ou quando o log `formulario_adiado_teto` aparecer em produção.

## GT.2: `task_history.author_id` anulável e volta

A migração `20261224130000_gt_2_task_history_author` acrescenta `task_history.author_id` (texto, anulável, sem default, sem backfill:
o histórico antigo e os eventos do sistema ficam com nulo) e a FK `task_history_author_id_fkey` (para `users`, ON DELETE SET NULL)
entra `NOT VALID`. Os escritores atuais não gravam a coluna; a GT.3 passa a gravar.

Validar depois de 7 dias com o código da GT.3 no ar (passo manual, fora de migração):
`ALTER TABLE "task_history" VALIDATE CONSTRAINT "task_history_author_id_fkey";`

Down manual (o dado é só id; o nome fica em `author_name`). Antes, voltar as instâncias do backend para a versão anterior à GT.2
(o cliente Prisma novo lista a coluna no SELECT):

```sql
SET lock_timeout = '3s';
ALTER TABLE "task_history" DROP CONSTRAINT "task_history_author_id_fkey";
ALTER TABLE "task_history" DROP COLUMN "author_id";
```

## GT.7: `gov_assignments` e volta

A migração `20261224160000_gt_7_gov_assignments` cria a tabela vazia `gov_assignments` (05 §4.2.1): atribuição de
TITULAR, SUBSTITUTO e APOIO por cliente, com vigência `[valid_from, valid_until)`. Sem escritor (a GT.8 escreve) e sem
backfill (GT.10). FK composta `(client_id, organization_id) → clients(id, organization_id)` e FKs de `user_id`,
`created_by` e `ended_by` para `users`, todas `ON DELETE RESTRICT ON UPDATE RESTRICT`, validadas (tabela nova). Índices comuns
(`gov_assignments_cliente_idx`, `gov_assignments_usuario_idx`) estão no Prisma.

Fora da tabela acima, também só de SQL: `modules` é `TEXT[] NOT NULL` sem default (o Prisma não representa NOT NULL em
lista; o `migrate diff` não acusa). O escritor manda a lista sempre; `[]` é permitido.

Regras dos gatilhos:

- UPDATE: `id`, `organization_id`, `client_id`, `ad_account_id`, `user_id`, `role`, `valid_from`, `modules`, `motivo`,
  `created_by` e `created_at` não mudam. `ended_at`, `ended_by` e `end_motivo` só mudam no ato de encerrar (de nulos
  para os três preenchidos; o CHECK `gov_assignments_fim_chk` exige os três nulos na linha aberta). `valid_until` só encurta: de nulo para uma data, ou para uma data menor, nunca
  menor que `date_trunc('milliseconds', now())` (início da transação; truncado porque a coluna é
  `timestamptz(3)` e arredonda `now()`, que pode cair até 0,5 ms abaixo). Encerrar = preencher `ended_at`, `ended_by` e `end_motivo` juntos, com
  `valid_until` preenchido. Linha com `ended_at` não muda mais (UPDATE idêntico passa).
- DELETE e TRUNCATE: recusados.
- INSERT de TITULAR (sem conta de anúncio): só em READ COMMITTED; em REPEATABLE READ ou SERIALIZABLE é recusado
  (SQLSTATE `0A000`, falha fechada: o snapshot antigo não veria a linha da transação concorrente e deixaria passar
  sobreposição de intervalos fechados, que o índice parcial não cobre). Pega
  `pg_advisory_xact_lock(hashtext('gov:assign:' || client_id))`, a mesma chave do serviço, e recusa com SQLSTATE
  `23P01` se a vigência `[valid_from, valid_until)` sobrepõe a de outro TITULAR do cliente. A troca (encerrar a linha
  aberta em `t` e inserir a nova com `valid_from = t`, na mesma transação) não sobrepõe. Alternativa sem gatilho:
  `EXCLUDE USING gist` com `btree_gist`; não usada porque a extensão não está confirmada no Postgres de produção.

Down manual, só **antes** do backfill da GT.10 (depois dele, a volta é desligar as chaves, 08 §8.3). Antes, voltar as
instâncias do backend para a versão anterior à GT.7. Rodar em janela calma: o `DROP TABLE` tira os gatilhos de FK de
`clients` e `users` e pede `ACCESS EXCLUSIVE` nelas por um instante (com `lock_timeout` de 3 s, falha em vez de travar;
repetir depois). Transacional: ou volta tudo, inclusive a linha de `_prisma_migrations` (para o `migrate deploy`
reaplicar depois), ou nada.
## HUB.12: IBGE lite (`ibge_ufs`, `ibge_municipios`, `ibge_municipio_aliases`) e volta

A migração `20261224170000_hub_12_ibge_lite` cria três tabelas novas e vazias (`ibge_ufs`, `ibge_municipios` e `ibge_municipio_aliases`),
sem dependência de tabelas existentes. Os seis CHECKs acima são mantidos só no SQL e entram já validados porque as tabelas nascem vazias e
nenhum código N-1 grava nelas. A carga de referência é feita fora da migração pelo script idempotente `backend/scripts/ibge-carga.mjs`
(não roda automaticamente em produção).

Down manual transacional (ordem inversa de dependência, sem `CASCADE`; antes, voltar as instâncias do backend que leiam essas tabelas e
exportar aliases manuais se já houver curadoria):

```sql
BEGIN;
SET LOCAL lock_timeout = '3s';
DROP TABLE IF EXISTS "gov_assignments";
DROP FUNCTION IF EXISTS "gov_assignments_so_encurta"();
DROP FUNCTION IF EXISTS "gov_assignments_sem_apagar"();
DROP FUNCTION IF EXISTS "gov_assignments_titular_sem_sobreposicao"();
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261224160000_gt_7_gov_assignments';
DROP TABLE IF EXISTS "ibge_municipio_aliases";
DROP TABLE IF EXISTS "ibge_municipios";
DROP TABLE IF EXISTS "ibge_ufs";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261224170000_hub_12_ibge_lite';
## IG.dm: caixa de Direct do Instagram e volta

A migração `20261224180000_ig_dm_caixa_direct` cria três tabelas novas e vazias: `ig_dm_conversations` (uma por contato do
Instagram), `ig_dm_messages` (o texto das mensagens: dado pessoal, sai na exclusão do cliente e do titular pelo `channelsPrivacy` e
na guarda de `IG_DM_RETENTION_DAYS`, padrão 90 dias, no ciclo diário `data-retention` e na rodada da busca) e `ig_dm_sync` (estado
da busca pela Graph, sem dado de pessoa). Nada é copiado de tabela antiga. As duas tabelas com `client_id` têm a FK direta
`client_id -> clients(id) ON DELETE RESTRICT` (docs/MIGRACOES.md) além das compostas. Todas as FKs e os 9 CHECKs entram `NOT VALID`.

Validar depois de 7 dias de escrita em produção (passo manual, fora de migração):

```sql
SET lock_timeout = '3s';
ALTER TABLE "ig_dm_conversations" VALIDATE CONSTRAINT "ig_dm_conversations_organization_id_fkey";
ALTER TABLE "ig_dm_conversations" VALIDATE CONSTRAINT "ig_dm_conversations_client_id_fkey";
ALTER TABLE "ig_dm_conversations" VALIDATE CONSTRAINT "ig_dm_conversations_channel_account_id_client_id_fkey";
ALTER TABLE "ig_dm_conversations" VALIDATE CONSTRAINT "ig_dm_conversations_channel_contact_id_channel_account_id_fkey";
ALTER TABLE "ig_dm_messages" VALIDATE CONSTRAINT "ig_dm_messages_conversation_id_client_id_fkey";
ALTER TABLE "ig_dm_messages" VALIDATE CONSTRAINT "ig_dm_messages_client_id_fkey";
ALTER TABLE "ig_dm_sync" VALIDATE CONSTRAINT "ig_dm_sync_channel_account_id_fkey";
ALTER TABLE "ig_dm_conversations" VALIDATE CONSTRAINT "ig_dm_conversations_unread_chk";
ALTER TABLE "ig_dm_conversations" VALIDATE CONSTRAINT "ig_dm_conversations_preview_chk";
ALTER TABLE "ig_dm_conversations" VALIDATE CONSTRAINT "ig_dm_conversations_direction_chk";
ALTER TABLE "ig_dm_messages" VALIDATE CONSTRAINT "ig_dm_messages_direction_chk";
ALTER TABLE "ig_dm_messages" VALIDATE CONSTRAINT "ig_dm_messages_origin_chk";
ALTER TABLE "ig_dm_messages" VALIDATE CONSTRAINT "ig_dm_messages_kind_chk";
ALTER TABLE "ig_dm_messages" VALIDATE CONSTRAINT "ig_dm_messages_status_chk";
ALTER TABLE "ig_dm_messages" VALIDATE CONSTRAINT "ig_dm_messages_via_chk";
ALTER TABLE "ig_dm_messages" VALIDATE CONSTRAINT "ig_dm_messages_text_chk";
```

Volta manual. Antes: desligar `IG_DM_INBOX_ENABLED` e voltar as instâncias do backend para a versão anterior à IG.dm (o cliente
Prisma novo conhece as tabelas). As mensagens não existem em outro lugar: se precisar delas, exportar antes
(`COPY (SELECT ...) TO STDOUT`). A volta é uma transação só (o DROP leva junto as FKs e os CHECKs das três tabelas, inclusive as FKs para `clients`); se qualquer passo falhar, nada muda:

```sql
SET lock_timeout = '3s';
BEGIN;
DROP TABLE "ig_dm_messages";
DROP TABLE "ig_dm_conversations";
DROP TABLE "ig_dm_sync";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261224180000_ig_dm_caixa_direct';
COMMIT;
```

## GT.5: `governance_events` com `request_id`, `result`, `actor_role`, `motivo` condicional e kinds novos, e volta

A migração `20261227120000_gt_5_governance_events` (05 §4.2.4) acrescenta três colunas texto anuláveis, sem default e sem
backfill: `request_id` (id da requisição), `result` (ok, falhou, negado ou solicitado) e `actor_role` (papel do ator no
momento). `motivo` perde o `NOT NULL` (sem marca: `DROP NOT NULL` só afrouxa). Os CHECKs `governance_events_kind_chk` e
`governance_events_motivo_chk` são trocados pelos `_v2` da tabela acima, no padrão "Acrescentar e depois limpar": o novo
entra `NOT VALID` e só depois o antigo sai (`-- segunda-versao: 20261213130000_e_gov_governance_events`). A lista de
`kind` só cresce e o `motivo` continua obrigatório nos 5 kinds antigos, então toda linha que o par antigo aceitava o par
novo aceita: nenhum escritor nem leitor de hoje muda. O gatilho só-inserção não muda.

Os escritores atuais (whatsapp, canais, automações, clientes) seguem gravando só os 5 kinds antigos com motivo e sem as
colunas novas. Quem grava os kinds novos e as colunas novas é a GT.6 (`registrarEvento()`, chave
`GOV_AUDIT_PERSIST_ENABLED`) e, para `hub_cadastro`, a HUB.16. Leitores que filtram por `kind`
(`qrRiskAcceptance`, `fluxoSimulacao`, `igLimites`) não enxergam os kinds novos. Dois leitores não filtram por `kind`:
`instagram/igConnection.ts` (último evento por `target` = id do fluxo, `motivo LIKE` prefixo) e
`whatsapp/descadastroConfirmacao.ts` (`target LIKE 'contact_suppression:%'`). Escritor novo não pode usar esses `target`
com kind novo, senão a saída deles muda.

Validar depois de 7 dias com o escritor da GT.6 no ar (GT.33, migração própria). Antes, conferir que as consultas
voltam 0:

```sql
SELECT count(*) FROM "governance_events" WHERE "kind" NOT IN ('switch', 'teto', 'fluxo', 'pausa', 'aprovacao',
  'atribuicao', 'permissao', 'meta', 'campanha_status', 'exportacao', 'politica', 'calendario', 'hub_cadastro');
SELECT count(*) FROM "governance_events" WHERE "motivo" IS NOT NULL AND length(btrim("motivo")) = 0;
SELECT count(*) FROM "governance_events" WHERE "motivo" IS NULL
  AND "kind" IN ('switch', 'teto', 'fluxo', 'pausa', 'aprovacao', 'atribuicao', 'politica');
SELECT count(*) FROM "governance_events" WHERE "result" IS NOT NULL
  AND "result" NOT IN ('ok', 'falhou', 'negado', 'solicitado');
```

Down manual, só **enquanto nenhuma linha usar kind novo, motivo nulo ou coluna nova** (a tabela é só-inserção: depois do
primeiro evento novo não há como apagar a linha, e a volta passa a ser desligar `GOV_AUDIT_PERSIST_ENABLED`). Antes, voltar as
instâncias do backend para a versão anterior à GT.5 (o cliente Prisma novo lista as colunas novas no `RETURNING` do
`create`, e a partir da etapa 1 o banco recusa kind novo e motivo nulo).

Em etapas, para não varrer a tabela sob `ACCESS EXCLUSIVE` (`lock_timeout` só limita a espera pela trava, não a duração
do comando que já a tem). Cada etapa é uma sessão de `psql -v ON_ERROR_STOP=1` própria. As guardas da etapa 1 entram `NOT VALID` (trava curta,
sem varredura) e passam a recusar, na hora, toda gravação incompatível com o estado antigo. A etapa 2 varre a tabela com
`VALIDATE CONSTRAINT`, que pega só `SHARE UPDATE EXCLUSIVE` (o app lê e grava normalmente). A etapa 3 é uma transação curta
com limite de execução: confere no catálogo que as 4 guardas estão validadas (sem varrer), faz `SET NOT NULL` (com o CHECK
`motivo IS NOT NULL` validado, o Postgres 12+ pula a varredura) e só apaga metadado. O teste
`backend/src/test/governanceEventsGt5.db.test.ts` roda as etapas num schema descartável.

Antes (opcional, só leitura, sem trava exclusiva): a consulta abaixo deve voltar 0. Se não voltar, não há volta.

```sql
-- volta GT.5: pré-checagem
SELECT count(*) FROM "governance_events"
WHERE "kind" NOT IN ('switch', 'teto', 'fluxo', 'pausa', 'aprovacao') OR "motivo" IS NULL OR length(btrim("motivo")) = 0
   OR "request_id" IS NOT NULL OR "result" IS NOT NULL OR "actor_role" IS NOT NULL;
```

Etapa 1, guardas `NOT VALID` (cada `ALTER` é um comando curto; tabela ocupada: falha em 3 s, repetir):

```sql
-- volta GT.5: etapa 1
SET lock_timeout = '3s';
SET statement_timeout = '5s';
ALTER TABLE "governance_events" ADD CONSTRAINT "governance_events_kind_chk"
    CHECK ("kind" IN ('switch', 'teto', 'fluxo', 'pausa', 'aprovacao')) NOT VALID;
ALTER TABLE "governance_events" ADD CONSTRAINT "governance_events_motivo_chk"
    CHECK (length(btrim("motivo")) > 0) NOT VALID;
ALTER TABLE "governance_events" ADD CONSTRAINT "governance_events_gt5_volta_motivo_nn_chk"
    CHECK ("motivo" IS NOT NULL) NOT VALID;
ALTER TABLE "governance_events" ADD CONSTRAINT "governance_events_gt5_volta_colunas_chk"
    CHECK ("request_id" IS NULL AND "result" IS NULL AND "actor_role" IS NULL) NOT VALID;
```

Etapa 2, validação com o app no ar (`SHARE UPDATE EXCLUSIVE`; o `statement_timeout` é o orçamento da varredura). Se algum
`VALIDATE` falhar, há linha incompatível e a volta acaba aqui: rodar o bloco "desistir".

```sql
-- volta GT.5: etapa 2
SET lock_timeout = '3s';
SET statement_timeout = '10min';
ALTER TABLE "governance_events" VALIDATE CONSTRAINT "governance_events_kind_chk";
ALTER TABLE "governance_events" VALIDATE CONSTRAINT "governance_events_motivo_chk";
ALTER TABLE "governance_events" VALIDATE CONSTRAINT "governance_events_gt5_volta_motivo_nn_chk";
ALTER TABLE "governance_events" VALIDATE CONSTRAINT "governance_events_gt5_volta_colunas_chk";
```

Etapa 3, transação curta. A conferência lê só `pg_constraint`: guarda validada cobre as linhas antigas, e as gravações
depois da etapa 1 já passaram por ela, então não há o que varrer de novo.

```sql
-- volta GT.5: etapa 3
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '5s';
LOCK TABLE "governance_events" IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF (SELECT count(*) FROM pg_constraint
      WHERE conrelid = '"governance_events"'::regclass AND contype = 'c' AND convalidated
        AND conname IN ('governance_events_kind_chk', 'governance_events_motivo_chk',
                        'governance_events_gt5_volta_motivo_nn_chk', 'governance_events_gt5_volta_colunas_chk')) <> 4 THEN
    RAISE EXCEPTION 'GT.5: volta recusada, as 4 guardas das etapas 1 e 2 não estão todas validadas';
  END IF;
END $$;
ALTER TABLE "governance_events" ALTER COLUMN "motivo" SET NOT NULL;
ALTER TABLE "governance_events" DROP CONSTRAINT "governance_events_gt5_volta_motivo_nn_chk";
ALTER TABLE "governance_events" DROP CONSTRAINT "governance_events_gt5_volta_colunas_chk";
ALTER TABLE "governance_events" DROP CONSTRAINT "governance_events_result_chk";
ALTER TABLE "governance_events" DROP CONSTRAINT "governance_events_motivo_v2_chk";
ALTER TABLE "governance_events" DROP CONSTRAINT "governance_events_kind_v2_chk";
ALTER TABLE "governance_events" DROP COLUMN "actor_role", DROP COLUMN "request_id", DROP COLUMN "result";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261227120000_gt_5_governance_events';
COMMIT;
```

Desistir (etapa 2 falhou ou a volta foi cancelada entre as etapas): tira as guardas e a tabela fica como a GT.5 deixou.

```sql
-- volta GT.5: desistir
SET lock_timeout = '3s';
SET statement_timeout = '5s';
ALTER TABLE "governance_events" DROP CONSTRAINT IF EXISTS "governance_events_gt5_volta_colunas_chk";
ALTER TABLE "governance_events" DROP CONSTRAINT IF EXISTS "governance_events_gt5_volta_motivo_nn_chk";
ALTER TABLE "governance_events" DROP CONSTRAINT IF EXISTS "governance_events_motivo_chk";
ALTER TABLE "governance_events" DROP CONSTRAINT IF EXISTS "governance_events_kind_chk";
```

## HUB.7: `meta_call_stat` e volta

A migração `20261228210000_hub_7_meta_call_stat` cria uma tabela nova, sem FK, sem objeto só de SQL e sem dado de cliente.
Volta manual (antes, desligar `META_CALL_STAT_ENABLED` e voltar o backend que grava nela; a medição guardada se perde):

```sql
BEGIN;
SET LOCAL lock_timeout = '3s';
DROP TABLE IF EXISTS "meta_call_stat";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261228210000_hub_7_meta_call_stat';
COMMIT;
```

## Varredura

Feita nas 36 pastas (até `20261122180000_web_push`) com `grep -niE 'WHERE|CHECK|TRIGGER|FUNCTION|CONCURRENTLY|EXTENSION'`:

- `WHERE` fora de índice: só em `UPDATE`/`DELETE` de correção de dado (`tasks_integrity`, `sales_order_currency`, `sales_capi_outbox`, `launches_whatsapp_outbox`, `tracking_ingest`, `sales_conversion_config_audit`) e nos blocos `DO` das `tstz_*`. Nenhum objeto fica no banco.
- `TRIGGER`, `FUNCTION`, `CONCURRENTLY`, `EXTENSION`: nenhum (os acertos são nomes de coluna como `trigger_type`).
- Fora da tabela: as FKs `leads_client_id_fkey` e `orders_client_id_fkey` (`20261120173400_sales_crm_lgpd`) entraram `NOT VALID`. Também `whatsapp_instances_organization_id_fkey`, `whatsapp_instances_channel_account_id_fkey` e `whatsapp_outbox_channel_account_id_fkey` (`20261215140000_v3_2_canal_do_chip`). Elas estão no `schema.prisma`; o que só o SQL sabe é que ainda falta o `VALIDATE CONSTRAINT`.

As FKs `tasks_organization_id_fkey` e `task_routines_organization_id_fkey` da migração S-org4 são representadas no Prisma, mas entram `NOT VALID`. Validá-las somente em migração posterior, após o código de escrita estar em produção por pelo menos sete dias e o preenchimento ter sido conferido. Os índices `tasks_organization_id_idx` e `task_routines_organization_id_idx` são criados concorrentemente em migrações separadas; conferir `pg_index.indisvalid` após a aplicação. O preenchimento de `organization_id` é feito pelo script `backend/scripts/backfill-s-org4.mjs` (sem objeto só de SQL); rodar o modo contagem antes e depois de `--aplicar`.

## HUB.4: `hub_tax_regime_versions`, `ads_accounts.billing_entity` e volta

A migração `20261228120000_hub_4_regime_fiscal` cria a tabela vazia `hub_tax_regime_versions` (sem `client_id`: regra fiscal é
global) e duas colunas nulas em `ads_accounts`. Nada lê nem grava até a HUB.3. A carga dos regimes é o script idempotente
`backend/scripts/hub-regimes-carga.mjs` (em produção exige `HUB_REGIMES_CARGA_ENABLED=1`). A tabela é só de inserção: corrigir é
linha nova com `supersedes`.

Down manual transacional (antes, voltar as instâncias do backend para a versão anterior):
## GT.17: `gov_policies`, `gov_holidays`, `gov_absences` e volta

A migração `20261228220000_gt_17_politicas_calendario` cria as três tabelas vazias (05 §4.2.6 e §4.2.7). Ninguém escreve nelas em produção até a
GT.18a (funções `diaUtil`/`expediente` e rotas). FKs para `organizations` e `users` com `ON DELETE RESTRICT ON UPDATE
RESTRICT`, validadas (tabelas novas). `gov_policies` só aceita INSERT: corrigir é publicar a versão seguinte. A versão
vigente numa data é a maior `version` com `valid_from <= data`. `scope` fica nulo no MVP. Chave nova na lista pede
troca do `gov_policies_key_chk` (CHECK novo `NOT VALID`, depois `DROP` do antigo, com a marca `-- segunda-versao:`).

`frescor.limiares` (migração futura, ainda não feita): a carteira (GT.16) continua lendo `app_settings`
(`backend/src/modules/dashboard/portfolio.estados.ts`), e esta migração não copia nada. Na tarefa que trocar a leitura
(proposta: GT.18a): (1) script idempotente publica em `gov_policies`, por organização com a chave em `app_settings`, a
versão 1 com o mesmo `value`, `valid_from` = `updated_at` e motivo "migrado de app_settings" (linha sem `updated_by`
precisa de um usuário OWNER como autor); (2) a leitura passa a usar `politicaVigente()` e cai em `app_settings` quando
não há versão; (3) depois de conferir as organizações, sai a leitura antiga. O formato do `value` não muda.

Down manual, só **antes** de existir dado de prova (obrigação que cite `policy_version`, GT.20 em diante; depois disso,
a volta é desligar as chaves). Antes, voltar as instâncias do backend para a versão anterior à GT.17.
O script recusa rodar se qualquer das três tabelas tiver linha. O `DROP TABLE` pede `ACCESS EXCLUSIVE` em
`organizations` e `users` por um instante (gatilhos de FK): rodar em janela calma; com `lock_timeout` de 3 s, falha em
vez de travar. Rodar com `psql -v ON_ERROR_STOP=1`.

```sql
BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER TABLE "ads_accounts" DROP COLUMN IF EXISTS "billing_entity", DROP COLUMN IF EXISTS "billing_entity_source";
DROP TABLE IF EXISTS "hub_tax_regime_versions";
DROP FUNCTION IF EXISTS "hub_tax_regime_somente_insercao"();
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261228120000_hub_4_regime_fiscal';
## HUB.10: cadastro do hub e volta

A migração `20261228180000_hub_10_cadastro_hub` cria `hub_store_units`, `hub_identities`, `hub_field_claims`,
`hub_economic_groups`, `hub_economic_group_members` e `hub_budget_targets`, todas vazias e sem escritor no app.
Toda FK de cliente é composta `(client_id, organization_id)`, e as de unidade, afirmação e grupo levam o mesmo par:
o banco recusa ligação entre clientes ou organizações diferentes. FKs com RESTRICT.

Volta (antes de haver cadastro gravado; depois do `hub.bootstrap`, exportar antes):

```sql
SET lock_timeout = '3s';
BEGIN;
DROP TABLE "hub_budget_targets";
DROP TABLE "hub_identities";
DROP TABLE "hub_field_claims";
DROP TABLE "hub_economic_group_members";
DROP TABLE "hub_economic_groups";
DROP TABLE "hub_store_units";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261228180000_hub_10_cadastro_hub';
LOCK TABLE "gov_policies", "gov_holidays", "gov_absences" IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM "gov_policies") OR EXISTS (SELECT 1 FROM "gov_holidays")
       OR EXISTS (SELECT 1 FROM "gov_absences") THEN
        RAISE EXCEPTION 'GT.17: há dados nas tabelas; a volta não roda (desligue as chaves)';
    END IF;
END;
$$;
DROP TABLE IF EXISTS "gov_absences";
DROP TABLE IF EXISTS "gov_holidays";
DROP TABLE IF EXISTS "gov_policies";
DROP FUNCTION IF EXISTS "gov_policies_somente_insercao"();
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261228220000_gt_17_politicas_calendario';
COMMIT;
```

## GT.19: `gov_checkin_obligations`, `gov_checkins`, `gov_notifications` e volta

A migração `20261229100000_gt_19_checkins` cria as três tabelas vazias (05 §4.2.8 a §4.2.10). Ninguém escreve nelas em
produção até a GT.20 (job das obrigações), a GT.21 (API do check-in) e a GT.23 (avisos). FKs com `ON DELETE RESTRICT ON
UPDATE RESTRICT`, validadas (tabelas novas): cliente composto `(client_id, organization_id) → clients` nas três,
`users` (responsável, quem registrou, destinatário), `gov_assignments`, `tasks` (RESTRICT, como o 05 recomenda: tarefa
é soft delete) e `organizations` (avisos).

Regras que só o SQL sabe:

- Obrigação: chave natural `UNIQUE (organization_id, client_id, reference_date, kind, subject_key)` (no Prisma), para o
  `INSERT ... ON CONFLICT DO NOTHING` sem lock da GT.20. "Cumprida" e "atrasada" não são colunas. O único UPDATE aceito
  é PENDENTE → DISPENSADO_* com `dispensed_at` e motivo, sem check-in registrado e sem mexer em vencimento, responsável
  ou chave; DELETE e TRUNCATE são recusados.
- Check-in: só de inserção (UPDATE, DELETE e TRUNCATE recusados). `recorded_at` e `late` são do gatilho BEFORE INSERT
  (relógio do servidor; `late = recorded_at > due_at`); o que a aplicação mandar é sobrescrito. Um original por
  obrigação (`gov_checkins_original_uq`; o segundo INSERT dá 23505, a API devolve 409 `CHECKIN_JA_REGISTRADO`).
  Retificação é linha nova com `supersedes_id` = cabeça da cadeia: a FK composta `(supersedes_id, obligation_id) →
  gov_checkins(id, obligation_id)` prende a retificação à mesma obrigação, e `gov_checkins_cadeia_uq` impede corrigir
  uma linha já corrigida. O gatilho BEFORE INSERT exige que `supersedes_id` aponte para linha que já existe (o
  BEFORE ROW vê as linhas anteriores do mesmo comando, nunca as seguintes) e que seja a cabeça: duas linhas que se
  apontam num INSERT só (ciclo) são recusadas, e toda cadeia chega ao original. A retificação tem o próprio `late`; o do original não muda. A FK composta
  `(obligation_id, organization_id, client_id) → gov_checkin_obligations` impede check-in com cliente diferente do da
  obrigação.
- Aviso: `dedupe_key` único (no Prisma); duas réplicas gravam o mesmo aviso com `ON CONFLICT (dedupe_key) DO NOTHING` e
  o banco fica com uma linha. Sem colunas de lease (A-03). A tabela não é só de inserção (o estado muda na entrega).

Down manual, só **antes** de existir dado de prova (primeira obrigação gerada pela GT.20; depois disso, a volta é
desligar as chaves, 08 §8.3). Antes, voltar as instâncias do backend para a versão anterior à GT.19. O script tranca as
três tabelas e recusa se qualquer uma tiver linha. O `DROP TABLE` pede `ACCESS EXCLUSIVE` em `clients`, `users`,
`tasks`, `organizations` e `gov_assignments` por um instante (gatilhos de FK): rodar em janela calma; com
`lock_timeout` de 3 s, falha em vez de travar. Rodar com `psql -v ON_ERROR_STOP=1`. O teste
`backend/src/test/govCheckins.db.test.ts` roda este bloco num schema descartável.

```sql
-- volta GT.19
BEGIN;
SET LOCAL lock_timeout = '3s';
LOCK TABLE "gov_checkins", "gov_notifications", "gov_checkin_obligations" IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM "gov_checkins") OR EXISTS (SELECT 1 FROM "gov_notifications")
       OR EXISTS (SELECT 1 FROM "gov_checkin_obligations") THEN
        RAISE EXCEPTION 'GT.19: há dados nas tabelas; a volta não roda (desligue as chaves)';
    END IF;
END;
$$;
DROP TABLE "gov_checkins";
DROP TABLE "gov_notifications";
DROP TABLE "gov_checkin_obligations";
DROP FUNCTION "gov_checkins_somente_insercao"();
DROP FUNCTION "gov_checkins_calcula_late"();
DROP FUNCTION "gov_checkin_obligations_sem_apagar"();
DROP FUNCTION "gov_checkin_obligations_so_dispensa"();
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261229100000_gt_19_checkins';
COMMIT;
```

## HUB.20: livro de episódios, confirmação semanal e volta

A migração `20261229120000_hub_20_episodios` cria `hub_episode_ledger` (um episódio por fonte) e `hub_episode_weekly`
(uma resposta por usuário e semana), vazias. O app só grava com `HUB_BASELINE_ENABLED=1`. A FK do cliente é composta
`(client_id, organization_id)` e a da organização é simples, ambas com RESTRICT; ids de usuário não têm FK.

Desligar a chave (ou `HUB_DISABLED=1`) já para a escrita, e a versão anterior do backend convive com as tabelas. A volta
abaixo é só para tirar as tabelas, e **recusa** quando há qualquer linha: o relato do gestor não se reconstrói. Antes,
exportar e apagar à mão, com o ok do dono.

```sql
-- volta 20261229120000_hub_20_episodios
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
LOCK TABLE "hub_episode_ledger", "hub_episode_weekly" IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "hub_episode_ledger")
     OR EXISTS (SELECT 1 FROM "hub_episode_weekly") THEN
    RAISE EXCEPTION '20261229120000_hub_20_episodios: volta recusada, há dados da funcionalidade';
  END IF;
END $$;
DROP TABLE "hub_episode_weekly";
DROP TABLE "hub_episode_ledger";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261229120000_hub_20_episodios';
COMMIT;
```
