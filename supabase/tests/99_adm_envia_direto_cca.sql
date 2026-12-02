-- 0374 — administrador e sócio enviam direto à CCA, sem gerente vinculado e sem conferência.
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
  adm uuid := '00000000-0000-0000-0000-000003740001';
  cor uuid := '00000000-0000-0000-0000-000003740002';
  v_dev uuid;
  v_deal uuid;
  v_deal2 uuid;
  v_tipo uuid := (select id from public.document_types where active order by sort_order limit 1);
  v_msg text;
begin
  insert into public.developers (name, slug) values ('Construtora 374', 'construtora-374') returning id into v_dev;
  insert into auth.users (id, email, raw_user_meta_data) values
    (adm, 'adm@c374.test', '{"full_name":"Sócio 374"}'),
    (cor, 'cor@c374.test', '{"full_name":"Corretor 374"}');
  insert into public.user_roles (profile_id, role) values (adm, 'partner'), (cor, 'broker') on conflict do nothing;
  update public.document_types set required_for_conversion = false;

  insert into public.deals (stage_id, created_by, developer_id)
    values ((select id from public.pipeline_stages where is_initial limit 1), cor, v_dev) returning id into v_deal;
  insert into public.deals (stage_id, created_by, developer_id)
    values ((select id from public.pipeline_stages where is_initial limit 1), cor, v_dev) returning id into v_deal2;
  insert into public.deal_participants (deal_id, profile_id, role, ordinal) values
    (v_deal, cor, 'broker', 1), (v_deal2, cor, 'broker', 1) on conflict do nothing;
  insert into public.deal_documents (deal_id, document_type_id, storage_path, original_name, stored_name, uploaded_by) values
    (v_deal, v_tipo, v_deal || '/374.pdf', '374.pdf', '374.pdf', cor),
    (v_deal2, v_tipo, v_deal2 || '/374b.pdf', '374b.pdf', '374b.pdf', cor);

  -- Corretor sem gerente vinculado continua barrado.
  perform set_config('request.jwt.claims', json_build_object('sub', cor, 'role', 'authenticated')::text, true);
  begin
    perform public.submit_deal_for_manager_review(v_deal2, 'envio do corretor', 'agil');
    v_msg := null;
  exception when others then v_msg := sqlerrm;
  end;
  perform pg_temp.ok(v_msg like '%Vincule ao menos um gerente%', format('corretor sem gerente segue barrado (%s)', v_msg));

  -- Sócio (admin) envia sem gerente e já sai aprovado, com o caso aberto na CCA.
  perform set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated')::text, true);
  perform public.submit_deal_for_manager_review(v_deal, 'Cliente de renda informal', 'agil');
  perform pg_temp.ok((select document_review_status from public.deals where id = v_deal) = 'approved',
    'envio do sócio já sai aprovado, sem conferência do gerente');
  perform pg_temp.ok(exists (select 1 from public.cca_cases where deal_id = v_deal and status in ('under_review', 'sent_to_developer')),
    'o caso abre na CCA');
  perform pg_temp.ok(exists (select 1 from public.deal_history where deal_id = v_deal and kind = 'comment'
                             and to_value = 'ENVIO ESTEIRA ÁGIL: Cliente de renda informal'),
    'a mensagem do envio fica no histórico');
end;
$$;

rollback;
