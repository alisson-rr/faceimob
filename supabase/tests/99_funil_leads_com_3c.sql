-- =============================================================================
-- 0381 — o card "Leads" do funil conta o criado no mês e a entrega da IA da
-- 3C no mês, uma vez por lead (mesma regra da aba Leads e de leads_recebidos).
-- =============================================================================
\set ON_ERROR_STOP on
begin;

create function pg_temp.ok(cond boolean, label text) returns void language plpgsql as $$
begin
  if not coalesce(cond, false) then raise exception 'FALHOU: %', label; end if;
  raise notice '  ok  %', label;
end;
$$;

do $$
declare
  adm    uuid := '00000000-0000-0000-0000-000003810001';
  v_mes  date := date '2031-05-01';
  v_dia  timestamptz := timestamptz '2031-05-10 12:00-03';
  novo   uuid; antigo uuid; agendado uuid; sem uuid; dobrado uuid;
  v_base int;
  r      jsonb;
begin
  insert into auth.users (id, email, raw_user_meta_data) values (adm, 'adm@c381.test', '{"full_name":"Admin 381"}');
  insert into public.user_roles (profile_id, role) values (adm, 'admin') on conflict do nothing;

  perform set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated')::text, true);
  v_base := (public.funil_por_etapas(v_mes) ->> 'leads')::int;

  insert into public.leads (full_name, phone) values ('Novo 381', '51990381001') returning id into novo;
  insert into public.leads (full_name, phone) values ('Antigo 381', '51990381002') returning id into antigo;
  insert into public.leads (full_name, phone) values ('Agendado 381', '51990381003') returning id into agendado;
  insert into public.leads (full_name, phone) values ('Sem interesse 381', '51990381004') returning id into sem;
  insert into public.leads (full_name, phone) values ('Dobrado 381', '51990381005') returning id into dobrado;
  update public.leads set created_at = v_dia where id in (novo, dobrado);
  update public.leads set created_at = v_dia - interval '6 months' where id in (antigo, agendado, sem);

  insert into public.lead_events (lead_id, kind, detail, created_at) values
    (antigo,   'interessado_3c_roleta', '{}'::jsonb, v_dia),
    (agendado, 'voice_ai_call', '{"desfecho":"agendado"}'::jsonb, v_dia),
    (sem,      'voice_ai_call', '{"desfecho":"sem_interesse"}'::jsonb, v_dia),
    (dobrado,  'visita_3c_pendente', '{}'::jsonb, v_dia);

  r := public.funil_por_etapas(v_mes);
  perform pg_temp.ok((r ->> 'leads')::int - v_base = 4,
    format('criados no mês + entregues pela 3C, uma vez por lead (esperado +4, veio +%s)',
           (r ->> 'leads')::int - v_base));
end;
$$;

rollback;
