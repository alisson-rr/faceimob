-- =============================================================================
-- 0371 · Relatório mensal da Meta pelo WhatsApp (01/12/2026)
--
-- No dia 1º, às 08:35, sócios e administradores recebem o modelo oficial
-- `relatorio_mensal` (botão "Receber relatório do mês"). O clique é atendido
-- pelo `whatsapp-inbound-webhook`, que responde com o texto desta função: o mês
-- anterior fechado, comparado ao mês antes dele. Mesmo caminho do diário (0336):
-- fora da janela de 24 h a Meta só aceita modelo, e o texto vai na resposta.
-- =============================================================================

create or replace function public.meta_relatorio_mensal_whatsapp_texto(p_mes date default null)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_ini        date := date_trunc('month', coalesce(p_mes,
                         ((now() at time zone 'America/Sao_Paulo')::date - interval '1 month')::date))::date;
  v_fim        date;
  v_ant_ini    date;
  v_ant_fim    date;
  v_contas     uuid[];
  v_limite     numeric;
  v_claims     text;
  v_gasto      numeric;
  v_cad        int;
  v_cad_gasto  numeric;
  v_conv       int;
  v_conv_gasto numeric;
  a_gasto      numeric;
  a_cad        int;
  a_cad_gasto  numeric;
  a_conv       int;
  a_conv_gasto numeric;
  v_melhores   text;
  v_acima      text;
  v_sem        text;
  v_meses      text[] := array['janeiro','fevereiro','março','abril','maio','junho','julho',
                               'agosto','setembro','outubro','novembro','dezembro'];
begin
  v_fim     := (v_ini + interval '1 month' - interval '1 day')::date;
  v_ant_ini := (v_ini - interval '1 month')::date;
  v_ant_fim := (v_ini - interval '1 day')::date;

  select array_agg(a.id), max(a.cpl_limite) into v_contas, v_limite
    from public.meta_ad_accounts a where a.enabled;
  if v_contas is null then
    return 'Nenhuma conta de anúncios ligada ao CRM.';
  end if;
  v_limite := coalesce(v_limite, 20);

  -- `meta_metricas` cobra reports.view_finance ou service_role; o webhook não tem JWT.
  v_claims := current_setting('request.jwt.claims', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  create temporary table if not exists pg_temp.rel371 on commit drop as
    select * from public.meta_metricas(v_ini, v_fim) where false;
  delete from pg_temp.rel371 where true;  -- pg_safeupdate recusa DELETE sem WHERE
  insert into pg_temp.rel371
    select * from public.meta_metricas(v_ini, v_fim) m where m.account_id = any (v_contas);

  select coalesce(sum(spend), 0),
         coalesce(sum(leads_form + lp_leads), 0)::int,
         coalesce(sum(spend) filter (where channel in ('formulario', 'landing_page')), 0),
         coalesce(sum(conversations), 0)::int,
         coalesce(sum(spend) filter (where channel = 'whatsapp'), 0)
    into a_gasto, a_cad, a_cad_gasto, a_conv, a_conv_gasto
    from public.meta_metricas(v_ant_ini, v_ant_fim) m where m.account_id = any (v_contas);

  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);

  select coalesce(sum(spend), 0),
         coalesce(sum(leads_form + lp_leads), 0)::int,
         coalesce(sum(spend) filter (where channel in ('formulario', 'landing_page')), 0),
         coalesce(sum(conversations), 0)::int,
         coalesce(sum(spend) filter (where channel = 'whatsapp'), 0)
    into v_gasto, v_cad, v_cad_gasto, v_conv, v_conv_gasto
    from pg_temp.rel371;

  select string_agg(format('* %s — %s %s a %s', name, resultados,
                           case when channel = 'whatsapp' then 'conversas' else 'leads' end,
                           public.meta_brl(custo_por_resultado)), E'\n')
    into v_melhores
    from (select * from pg_temp.rel371 where resultados > 0 and custo_por_resultado is not null
           order by custo_por_resultado, spend desc limit 5) x;

  select string_agg(format('* %s — %s', name, public.meta_brl(custo_por_resultado)), E'\n') into v_acima
    from (select * from pg_temp.rel371 where custo_por_resultado > v_limite
           order by custo_por_resultado desc limit 5) x;

  select string_agg(format('* %s — %s', name, public.meta_brl(spend)), E'\n') into v_sem
    from (select * from pg_temp.rel371 where spend > 0 and coalesce(resultados, 0) = 0
           order by spend desc limit 5) x;

  return left(concat_ws(E'\n\n',
    format('🏢 Faceimob — Relatório de %s/%s', v_meses[extract(month from v_ini)::int], extract(year from v_ini)),
    concat_ws(E'\n',
      format('💰 Investido: %s (%s: %s)', public.meta_brl(v_gasto),
             v_meses[extract(month from v_ant_ini)::int], public.meta_brl(a_gasto)),
      format('🎯 Resultados: %s (antes: %s) — %s por resultado (antes: %s)',
             v_cad + v_conv, a_cad + a_conv,
             case when v_cad + v_conv > 0 then public.meta_brl(v_gasto / (v_cad + v_conv)) else '—' end,
             case when a_cad + a_conv > 0 then public.meta_brl(a_gasto / (a_cad + a_conv)) else '—' end),
      format('📝 Cadastros: %s — CPL %s (antes: %s a %s)', v_cad,
             case when v_cad > 0 then public.meta_brl(v_cad_gasto / v_cad) else '—' end,
             a_cad, case when a_cad > 0 then public.meta_brl(a_cad_gasto / a_cad) else '—' end),
      format('💬 Conversas: %s — %s/conversa (antes: %s a %s)', v_conv,
             case when v_conv > 0 then public.meta_brl(v_conv_gasto / v_conv) else '—' end,
             a_conv, case when a_conv > 0 then public.meta_brl(a_conv_gasto / a_conv) else '—' end)),
    case when v_melhores is not null then '🏆 Melhores resultados:' || E'\n' || v_melhores end,
    case when v_acima is not null
         then format('🚨 Acima de %s por resultado:', public.meta_brl(v_limite)) || E'\n' || v_acima end,
    case when v_sem is not null then '🔴 Gastou sem resultado:' || E'\n' || v_sem end,
    'Controle Faceimob'), 4000);
end;
$$;
revoke all on function public.meta_relatorio_mensal_whatsapp_texto(date) from public, anon, authenticated;
grant execute on function public.meta_relatorio_mensal_whatsapp_texto(date) to service_role;

create or replace function public.dispatch_relatorio_meta_mensal()
returns boolean
language plpgsql
security definer
set search_path = public, private, extensions, pg_temp
as $$
declare
  v_url text;
  v_key text;
begin
  select secret into v_url from private.integration_credentials
   where provider = 'supabase' and label = 'functions_url' and active;
  select secret into v_key from private.integration_credentials
   where provider = 'supabase' and label = 'service_role_key' and active;
  if v_url is null or v_key is null then
    raise warning 'dispatch_relatorio_meta_mensal: cadastre functions_url e service_role_key em Integrações.';
    return false;
  end if;
  perform net.http_post(
    url                  := rtrim(v_url, '/') || '/relatorio-meta-whatsapp',
    headers              := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
    body                 := '{"tipo":"mensal"}'::jsonb,
    timeout_milliseconds := 60000
  );
  return true;
end;
$$;
revoke all on function public.dispatch_relatorio_meta_mensal() from public, anon, authenticated;
grant execute on function public.dispatch_relatorio_meta_mensal() to service_role;

do $do$
begin
  if to_regprocedure('cron.schedule(text,text,text)') is null then
    raise notice '[0371] cron.schedule ausente; nada agendado (ambiente de teste).';
    return;
  end if;
  -- Dia 1º, 08:35 em Brasília (11:35 UTC): depois do diário das 08:30.
  perform cron.schedule('faceimob-relatorio-meta-mensal', '35 11 1 * *',
                        $cmd$select public.dispatch_relatorio_meta_mensal();$cmd$);
end
$do$;
