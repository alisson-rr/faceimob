-- =============================================================================
-- 0377 — temperatura do lead: Frio, Morno, Quente, "Ainda não falei", funil
-- que não volta, resumo do gerente e eventos de qualidade para a Meta.
-- =============================================================================
\set ON_ERROR_STOP on
begin;

create or replace function pg_temp.t377(ok boolean, label text)
returns void language plpgsql as $$
begin
  if not ok then raise exception 'FALHOU: %', label; end if;
  raise notice '  ok  %', label;
end;
$$;

do $$
declare
  cor    uuid := '00000000-0000-0000-0000-000003770001';
  outro  uuid := '00000000-0000-0000-0000-000003770002';
  l_frio uuid; l_morno uuid; l_quente uuid; l_visita uuid; l_novo uuid; l_adiado uuid; l_site uuid;
  v_res  jsonb;
  v_n    int;
  v_err  text;
begin
  insert into auth.users (id, email, raw_user_meta_data) values
    (cor,   'cor@c377.test',   '{"full_name":"Corretor 377"}'),
    (outro, 'outro@c377.test', '{"full_name":"Outro 377"}');
  insert into public.user_roles (profile_id, role) values (cor, 'broker'), (outro, 'broker') on conflict do nothing;

  -- Leads em "Conversa iniciada" há 3 h (os do formulário da Meta têm leadgen_id).
  insert into public.leads (full_name, phone, assigned_to, status, funnel_stage, first_contact_at, assigned_at, external_id)
  values ('Frio 377',   '5551999937701', cor, 'attending', 'first_contact', now() - interval '3 hours', now() - interval '4 hours', '3770000000001')
  returning id into l_frio;
  insert into public.leads (full_name, phone, assigned_to, status, funnel_stage, first_contact_at, assigned_at, external_id)
  values ('Morno 377',  '5551999937702', cor, 'attending', 'no_response', now() - interval '3 hours', now() - interval '4 hours', '3770000000002')
  returning id into l_morno;
  insert into public.leads (full_name, phone, assigned_to, status, funnel_stage, first_contact_at, assigned_at, external_id)
  values ('Quente 377', '5551999937703', cor, 'attending', 'first_contact', now() - interval '3 hours', now() - interval '4 hours', '3770000000003')
  returning id into l_quente;
  insert into public.leads (full_name, phone, assigned_to, status, funnel_stage, first_contact_at, assigned_at, external_id)
  values ('Visita 377', '5551999937704', cor, 'in_progress', 'scheduled_visit', now() - interval '3 hours', now() - interval '4 hours', '3770000000004')
  returning id into l_visita;
  insert into public.leads (full_name, phone, assigned_to, status, funnel_stage, first_contact_at, assigned_at)
  values ('Recente 377', '5551999937705', cor, 'attending', 'first_contact', now() - interval '30 minutes', now() - interval '1 hour')
  returning id into l_novo;
  insert into public.leads (full_name, phone, assigned_to, status, funnel_stage, first_contact_at, assigned_at)
  values ('Adiado 377', '5551999937706', cor, 'attending', 'first_contact', now() - interval '3 hours', now() - interval '4 hours')
  returning id into l_adiado;
  insert into public.leads (full_name, phone, assigned_to, status, funnel_stage, first_contact_at, assigned_at)
  values ('Site 377', '5551999937707', cor, 'attending', 'first_contact', now() - interval '3 hours', now() - interval '4 hours')
  returning id into l_site;

  perform set_config('request.jwt.claims', json_build_object('sub', cor, 'role', 'authenticated')::text, true);

  -- Quem pede a pergunta: há mais de 2 h, sem temperatura. O de 30 min não.
  select count(*) into v_n from public.leads_sem_temperatura() where id in (l_frio, l_morno, l_quente, l_adiado, l_site);
  perform pg_temp.t377(v_n = 5, 'pergunta aparece para os leads há mais de 2 h em conversa ou aguardando retorno');
  perform pg_temp.t377(not exists (select 1 from public.leads_sem_temperatura() where id = l_novo),
    'lead com menos de 2 h na etapa ainda não pergunta');
  perform pg_temp.t377(not exists (select 1 from public.leads_sem_temperatura() where id = l_visita),
    'lead em Visita combinada não pergunta');

  -- Os três botões.
  v_res := public.marcar_temperatura_lead(l_frio, 'frio');
  perform pg_temp.t377((select funnel_stage::text from public.leads where id = l_frio) = 'first_contact'
                       and (v_res->>'moveu')::boolean = false,
    'Frio mantém a etapa');
  v_res := public.marcar_temperatura_lead(l_morno, 'morno');
  perform pg_temp.t377((select funnel_stage::text from public.leads where id = l_morno) = 'warm',
    'Morno leva para Interesse inicial');
  v_res := public.marcar_temperatura_lead(l_quente, 'quente');
  perform pg_temp.t377((select funnel_stage::text from public.leads where id = l_quente) = 'hot',
    'Quente leva para Interesse confirmado');
  perform pg_temp.t377((select temperatura_por = cor and temperatura_em is not null from public.leads where id = l_quente),
    'grava quem marcou e quando');
  perform pg_temp.t377(exists (select 1 from public.lead_events where lead_id = l_quente and kind = 'temperatura' and to_value = 'quente'),
    'a marcação entra no histórico do lead');
  perform pg_temp.t377(exists (select 1 from public.lead_events where lead_id = l_quente and kind = 'stage_changed' and to_value = 'hot'),
    'a mudança de etapa entra no histórico');

  -- Nunca para trás.
  perform public.marcar_temperatura_lead(l_visita, 'quente');
  perform pg_temp.t377((select funnel_stage::text from public.leads where id = l_visita) = 'scheduled_visit',
    'Quente não volta um lead que já está em Visita combinada');
  perform public.marcar_temperatura_lead(l_quente, 'morno');
  perform pg_temp.t377((select funnel_stage::text from public.leads where id = l_quente) = 'hot'
                       and (select temperatura from public.leads where id = l_quente) = 'morno',
    'trocar Quente por Morno troca o selo e não volta a etapa');

  -- "Ainda não falei": some por 24 h.
  perform public.adiar_temperatura_lead(l_adiado);
  perform pg_temp.t377(not exists (select 1 from public.leads_sem_temperatura() where id = l_adiado),
    '"Ainda não falei" tira o lead da pergunta');
  perform pg_temp.t377((select temperatura_adiada_ate between now() + interval '23 hours' and now() + interval '25 hours'
                          from public.leads where id = l_adiado),
    'o adiamento é de 24 horas');

  -- Só o dono (ou quem o enxerga) marca; UPDATE direto não passa.
  perform set_config('request.jwt.claims', json_build_object('sub', outro, 'role', 'authenticated')::text, true);
  begin
    perform public.marcar_temperatura_lead(l_site, 'quente');
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.t377(v_err like '%não é seu%', 'outro corretor não marca o lead de quem não enxerga');
  begin
    perform public.adiar_temperatura_lead(l_site);
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.t377(v_err like '%não é seu%', 'outro corretor não adia o lead alheio');

  perform set_config('request.jwt.claims', json_build_object('sub', cor, 'role', 'authenticated')::text, true);
  begin
    update public.leads set temperatura = 'quente' where id = l_site;
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  perform pg_temp.t377(v_err like '%só muda pelos botões%', 'UPDATE direto da temperatura é recusado');

  -- Meta: LeadQuente uma vez, só para quem tem leadgen_id; Visita ao chegar em Visita combinada.
  select count(*) into v_n from public.meta_crm_events where event_name = 'LeadQuente';
  perform pg_temp.t377(v_n = 2, 'LeadQuente entra uma vez por lead da Meta marcado Quente');
  perform public.marcar_temperatura_lead(l_quente, 'quente');
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  select count(*) into v_n from public.meta_crm_events where event_name = 'LeadQuente' and lead_id = l_quente;
  perform pg_temp.t377(v_n = 1, 'remarcar Quente não duplica o LeadQuente');

  update public.leads set funnel_stage = 'scheduled_visit' where id = l_quente;
  perform pg_temp.t377(exists (select 1 from public.meta_crm_events where lead_id = l_quente and event_name = 'Visita'),
    'Visita entra ao chegar em Visita combinada');

  -- Desligado por padrão: a reserva comum não entrega os eventos de qualidade.
  perform pg_temp.t377(not exists (select 1 from public.meta_crm_reservar(500) r
                                    where r.event_name in ('LeadQuente', 'Visita', 'Aprovado')),
    'sem a chave ligada, os eventos de qualidade esperam na fila');
  perform pg_temp.t377(exists (select 1 from public.meta_crm_reservar(500, true) r
                                where r.event_name = 'LeadQuente' and r.lead_id = l_quente),
    'com a chave ligada, a reserva entrega o evento com o lead');

  update public.meta_crm_events set status = 'sent', sent_at = now()
   where lead_id = l_quente and event_name = 'LeadQuente';
  perform pg_temp.t377(exists (select 1 from public.lead_events
                                where lead_id = l_quente and kind = 'meta_evento_enviado' and to_value = 'LeadQuente'),
    'o envio à Meta fica no histórico do lead');
end;
$$;

rollback;
