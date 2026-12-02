-- 0372 — relatório quinzenal (dias 1 a 15) e o mensal pela mesma função de período.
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
  v_txt text;
begin
  update public.meta_ad_accounts set enabled = false;
  insert into public.meta_ad_accounts (act_id, name, enabled, is_prepay, prepay_available, cpl_limite)
  values ('act_3720001', 'Conta 0372', true, true, 500, 20);

  v_txt := public.meta_relatorio_quinzenal_whatsapp_texto('2026-12-16');
  perform pg_temp.ok(v_txt like '🏢 Faceimob — Relatório da 1ª quinzena de dezembro/2026 (1 a 15)%'
    and v_txt like '%💰 Investido: R$ 0,00 (1ª quinzena de novembro: R$ 0,00)%'
    and v_txt like '%Controle Faceimob',
    format('texto da quinzena (%s)', left(v_txt, 160)));

  v_txt := public.meta_relatorio_mensal_whatsapp_texto('2026-11-15');
  perform pg_temp.ok(v_txt like '🏢 Faceimob — Relatório de novembro/2026%'
    and v_txt like '%💰 Investido: R$ 0,00 (outubro: R$ 0,00)%',
    'o mensal segue com o mesmo texto pela função de período');
end;
$$;

select pg_temp.ok(not has_function_privilege('authenticated', 'public.meta_relatorio_quinzenal_whatsapp_texto(date)', 'execute')
  and not has_function_privilege('authenticated', 'public.meta_relatorio_periodo_texto(date, date, date, date, text, text)', 'execute')
  and not has_function_privilege('anon', 'public.dispatch_relatorio_meta_periodo(text)', 'execute'),
  'só a service role monta e dispara o relatório quinzenal');
select pg_temp.ok(not exists (
    select 1 from regexp_matches(pg_get_functiondef('public.meta_relatorio_periodo_texto(date, date, date, date, text, text)'::regprocedure),
                                 '(delete\s+from\s+[^;]*;)', 'gi') m
     where m[1] !~* '\mwhere\M'),
  'relatório de período sem DELETE sem WHERE (pg_safeupdate do PostgREST)');

rollback;
