-- =============================================================================
-- 0370 — BACEN devolve o dossiê ao comercial e libera o reenvio pela Esteira
-- Ágil, mesmo com o caso numa coluna de análise da CCA.
-- =============================================================================
\set ON_ERROR_STOP on
begin;

do $$
declare
  cor    uuid := '00000000-0000-0000-0000-000003700001';
  v_deal uuid;
  v_msg  text;
begin
  insert into auth.users (id, email, raw_user_meta_data) values
    (cor, 'cor@c370.test', '{"full_name":"Corretor 370"}');
  insert into public.user_roles (profile_id, role) values (cor, 'broker') on conflict do nothing;
  insert into public.deals (stage_id, created_by, status_detail)
    values ((select id from public.pipeline_stages where is_initial limit 1), cor, '13. ESTEIRA AGIL')
    returning id into v_deal;
  insert into public.deal_participants (deal_id, profile_id, role, ordinal)
    values (v_deal, cor, 'broker', 1) on conflict do nothing;
  update public.deals set document_review_status = 'approved' where id = v_deal;
  insert into public.cca_cases (deal_id, status, submitted_at) values (v_deal, 'under_review', now());

  perform set_config('request.jwt.claims', json_build_object('sub', cor, 'role', 'authenticated')::text, true);

  -- Controle: em análise de verdade, o reenvio segue barrado.
  begin
    perform public.submit_deal_for_manager_review(v_deal, 'reenvio', 'agil');
    v_msg := null;
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg is null or v_msg not like '%em análise na CCA%' then
    raise exception 'FALHOU: fora do BACEN, o caso em análise deveria barrar o reenvio (veio: %)', v_msg;
  end if;

  update public.deals set status_detail = '20. BACEN' where id = v_deal;
  if not public.dossie_com_o_comercial(v_deal) then
    raise exception 'FALHOU: BACEN deveria devolver o dossiê ao comercial';
  end if;
  raise notice '  ok  BACEN devolve o dossiê ao comercial';

  begin
    perform public.submit_deal_for_manager_review(v_deal, 'reenvio pós BACEN', 'agil');
    v_msg := null;
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg like '%em análise na CCA%' then
    raise exception 'FALHOU: em BACEN o reenvio pela Ágil não pode ser barrado pela análise da CCA';
  end if;
  raise notice '  ok  em BACEN o reenvio pela Esteira Ágil passa da trava da CCA (%)', coalesce(v_msg, 'enviado');
end;
$$;

rollback;
