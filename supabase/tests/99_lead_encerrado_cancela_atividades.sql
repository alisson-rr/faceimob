-- =============================================================================
-- 0383 — lead perdido/descartado cancela as atividades abertas dele; as de
-- outro lead e as já concluídas não mudam.
-- =============================================================================
\set ON_ERROR_STOP on
begin;

do $$
declare
  cor     uuid := '00000000-0000-0000-0000-000003830001';
  v_lead  uuid;
  v_outro uuid;
  t_aberta  uuid;
  t_feita   uuid;
  t_outro   uuid;
begin
  insert into auth.users (id, email, raw_user_meta_data) values
    (cor, 'cor@c383.test', '{"full_name":"Corretor 383"}');
  insert into public.leads (full_name, phone)
    values ('Lead 383 A', '51900003830') returning id into v_lead;
  insert into public.leads (full_name, phone)
    values ('Lead 383 B', '51900003831') returning id into v_outro;

  insert into public.tasks (title, assigned_to, created_by, due_at, ref_type, ref_id)
    values ('Retornar A', cor, cor, now() - interval '2 days', 'lead', v_lead) returning id into t_aberta;
  insert into public.tasks (title, assigned_to, created_by, due_at, ref_type, ref_id, status, completed_at)
    values ('Feita A', cor, cor, now() - interval '3 days', 'lead', v_lead, 'done', now()) returning id into t_feita;
  insert into public.tasks (title, assigned_to, created_by, due_at, ref_type, ref_id)
    values ('Retornar B', cor, cor, now() - interval '2 days', 'lead', v_outro) returning id into t_outro;

  update public.leads set status = 'discarded' where id = v_lead;

  if (select status from public.tasks where id = t_aberta) <> 'cancelled' then
    raise exception 'FALHOU: atividade aberta do lead descartado deveria ser cancelada';
  end if;
  if (select status from public.tasks where id = t_feita) <> 'done' then
    raise exception 'FALHOU: atividade concluída não pode mudar';
  end if;
  if (select status from public.tasks where id = t_outro) <> 'open' then
    raise exception 'FALHOU: atividade de outro lead não pode mudar';
  end if;
  raise notice '  ok  lead descartado cancela só as atividades abertas dele';

  update public.leads set status = 'lost', lost_at = now() where id = v_outro;
  if (select status from public.tasks where id = t_outro) <> 'cancelled' then
    raise exception 'FALHOU: atividade aberta do lead perdido deveria ser cancelada';
  end if;
  raise notice '  ok  lead perdido cancela as atividades abertas dele';
end;
$$;

rollback;
