-- =============================================================================
-- 0382 — APROVADO POTENCIAL: o corretor reenvia pela Esteira Ágil e a análise
-- p/ virar negócio fica fechada, mesmo com o caso aprovado na CCA.
-- =============================================================================
\set ON_ERROR_STOP on
begin;

do $$
declare
  cor    uuid := '00000000-0000-0000-0000-000003820001';
  v_deal uuid;
  v_msg  text;
begin
  insert into auth.users (id, email, raw_user_meta_data) values
    (cor, 'cor@c382.test', '{"full_name":"Corretor 382"}');
  insert into public.user_roles (profile_id, role) values (cor, 'broker') on conflict do nothing;
  insert into public.deals (stage_id, created_by, status_detail)
    values ((select id from public.pipeline_stages where is_initial limit 1), cor, 'APROVADO POTENCIAL')
    returning id into v_deal;
  insert into public.deal_participants (deal_id, profile_id, role, ordinal)
    values (v_deal, cor, 'broker', 1) on conflict do nothing;
  insert into public.cca_cases (deal_id, status, submitted_at, decided_at) values (v_deal, 'approved', now(), now());
  -- Status 2 e conferência gravados depois do caso, como a CCA faz: o insert
  -- do negócio não fixa o Status 2 (os gatilhos de entrada o normalizam).
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
  update public.deals set status_detail = 'APROVADO POTENCIAL', document_review_status = 'approved' where id = v_deal;
  if (select public.status2_chave(status_detail) from public.deals where id = v_deal) <> 'APROVADO POTENCIAL' then
    raise exception 'FALHOU: montagem — Status 2 ficou %', (select status_detail from public.deals where id = v_deal);
  end if;

  perform set_config('request.jwt.claims', json_build_object('sub', cor, 'role', 'authenticated')::text, true);

  begin
    perform public.submit_deal_for_manager_review(v_deal, 'virar', 'virar');
    v_msg := null;
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg is null or v_msg not like '%APROVADO POTENCIAL%' then
    raise exception 'FALHOU: em APROVADO POTENCIAL a análise p/ virar negócio deveria ser recusada (veio: %)', v_msg;
  end if;
  raise notice '  ok  APROVADO POTENCIAL fecha a análise p/ virar negócio';

  begin
    perform public.submit_deal_for_manager_review(v_deal, 'aprovar de fato', 'agil');
    v_msg := null;
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg like '%APROVADO POTENCIAL%' or v_msg like '%em análise na CCA%' or v_msg like '%Somente corretor%' then
    raise exception 'FALHOU: em APROVADO POTENCIAL o corretor deveria poder enviar pela Ágil (veio: %)', v_msg;
  end if;
  raise notice '  ok  APROVADO POTENCIAL libera a Esteira Ágil ao corretor (%)', coalesce(v_msg, 'enviado');

  -- Controle: fora do APROVADO POTENCIAL, o caso aprovado segue abrindo o 2º envio.
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
  update public.deals set status_detail = '09. APROV. TOTAL', document_review_status = 'approved' where id = v_deal;
  perform set_config('request.jwt.claims', json_build_object('sub', cor, 'role', 'authenticated')::text, true);
  begin
    perform public.submit_deal_for_manager_review(v_deal, 'virar', 'virar');
    v_msg := null;
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg like '%APROVADO POTENCIAL%' or v_msg like '%2º envio%' then
    raise exception 'FALHOU: em APROV. TOTAL o 2º envio deveria seguir liberado (veio: %)', v_msg;
  end if;
  raise notice '  ok  aprovado total segue abrindo a análise p/ virar negócio';
end;
$$;

rollback;
