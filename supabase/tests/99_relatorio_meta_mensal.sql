-- 0371 — relatório mensal da Meta pelo WhatsApp: o texto do mês fechado e a
-- porta fechada para quem não é service role.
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
  values ('act_3710001', 'Conta 0371', true, true, 500, 20);

  v_txt := public.meta_relatorio_mensal_whatsapp_texto('2026-11-15');
  perform pg_temp.ok(v_txt like '🏢 Faceimob — Relatório de novembro/2026%'
    and v_txt like '%💰 Investido: R$ 0,00 (outubro: R$ 0,00)%'
    and v_txt like '%📝 Cadastros: 0 — CPL —%'
    and v_txt like '%Controle Faceimob',
    format('texto do mês fechado, mesmo sem gasto (%s)', left(v_txt, 160)));

  v_txt := public.meta_relatorio_mensal_whatsapp_texto('2026-01-10');
  perform pg_temp.ok(v_txt like '%Relatório de janeiro/2026%' and v_txt like '%(dezembro: %',
    'janeiro compara com dezembro do ano anterior');
end;
$$;

select pg_temp.ok(not has_function_privilege('authenticated', 'public.meta_relatorio_mensal_whatsapp_texto(date)', 'execute')
  and not has_function_privilege('anon', 'public.dispatch_relatorio_meta_mensal()', 'execute'),
  'só a service role monta e dispara o relatório mensal');
select pg_temp.ok(not exists (
    select 1 from regexp_matches(pg_get_functiondef('public.meta_relatorio_mensal_whatsapp_texto(date)'::regprocedure),
                                 '(delete\s+from\s+[^;]*;)', 'gi') m
     where m[1] !~* '\mwhere\M'),
  'relatório mensal sem DELETE sem WHERE (pg_safeupdate do PostgREST)');

rollback;
