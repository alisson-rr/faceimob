-- =============================================================================
-- 0372 · Relatório quinzenal da Meta pelo WhatsApp (02/12/2026)
--
-- No dia 16, às 08:35, sócios e administradores recebem o modelo oficial
-- `relatorio_quinzenal` (botão "Relatório da quinzena"). O clique responde com
-- os dias 1 a 15 do mês comparados aos dias 1 a 15 do mês anterior. A segunda
-- metade do mês entra no relatório mensal do dia 1º (0371).
--
-- O texto do mensal e o do quinzenal saem da mesma função de período
-- (`meta_relatorio_periodo_texto`): mudar o formato é mexer em um lugar só.
-- =============================================================================

create or replace function public.meta_relatorio_periodo_texto(
  p_ini date, p_fim date, p_ant_ini date, p_ant_fim date, p_titulo text, p_rotulo_anterior text
)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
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
begin
  select array_agg(a.id), max(a.cpl_limite) into v_contas, v_limite
    from public.meta_ad_accounts a where a.enabled;
  if v_contas is null then
    return 'Nenhuma conta de anúncios ligada ao CRM.';
  end if;
  v_limite := coalesce(v_limite, 20);

  -- `meta_metricas` cobra reports.view_finance ou service_role; o webhook não tem JWT.
  v_claims := current_setting('request.jwt.claims', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  create temporary table if not exists pg_temp.rel372 on commit drop as
    select * from public.meta_metricas(p_ini, p_fim) where false;
  delete from pg_temp.rel372 where true;  -- pg_safeupdate recusa DELETE sem WHERE
  insert into pg_temp.rel372
    select * from public.meta_metricas(p_ini, p_fim) m where m.account_id = any (v_contas);

  select coalesce(sum(spend), 0),
         coalesce(sum(leads_form + lp_leads), 0)::int,
         coalesce(sum(spend) filter (where channel in ('formulario', 'landing_page')), 0),
         coalesce(sum(conversations), 0)::int,
         coalesce(sum(spend) filter (where channel = 'whatsapp'), 0)
    into a_gasto, a_cad, a_cad_gasto, a_conv, a_conv_gasto
    from public.meta_metricas(p_ant_ini, p_ant_fim) m where m.account_id = any (v_contas);

  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);

  select coalesce(sum(spend), 0),
         coalesce(sum(leads_form + lp_leads), 0)::int,
         coalesce(sum(spend) filter (where channel in ('formulario', 'landing_page')), 0),
         coalesce(sum(conversations), 0)::int,
         coalesce(sum(spend) filter (where channel = 'whatsapp'), 0)
    into v_gasto, v_cad, v_cad_gasto, v_conv, v_conv_gasto
    from pg_temp.rel372;

  select string_agg(format('* %s — %s %s a %s', name, resultados,
                           case when channel = 'whatsapp' then 'conversas' else 'leads' end,
                           public.meta_brl(custo_por_resultado)), E'\n')
    into v_melhores
    from (select * from pg_temp.rel372 where resultados > 0 and custo_por_resultado is not null
           order by custo_por_resultado, spend desc limit 5) x;

  select string_agg(format('* %s — %s', name, public.meta_brl(custo_por_resultado)), E'\n') into v_acima
    from (select * from pg_temp.rel372 where custo_por_resultado > v_limite
           order by custo_por_resultado desc limit 5) x;

  select string_agg(format('* %s — %s', name, public.meta_brl(spend)), E'\n') into v_sem
    from (select * from pg_temp.rel372 where spend > 0 and coalesce(resultados, 0) = 0
           order by spend desc limit 5) x;

  return left(concat_ws(E'\n\n',
    p_titulo,
    concat_ws(E'\n',
      format('💰 Investido: %s (%s: %s)', public.meta_brl(v_gasto), p_rotulo_anterior, public.meta_brl(a_gasto)),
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
revoke all on function public.meta_relatorio_periodo_texto(date, date, date, date, text, text) from public, anon, authenticated;
grant execute on function public.meta_relatorio_periodo_texto(date, date, date, date, text, text) to service_role;

-- O mensal (0371) passa a usar a função de período: mesmo texto, um só formato.
create or replace function public.meta_relatorio_mensal_whatsapp_texto(p_mes date default null)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_ini   date := date_trunc('month', coalesce(p_mes,
                    ((now() at time zone 'America/Sao_Paulo')::date - interval '1 month')::date))::date;
  v_meses text[] := array['janeiro','fevereiro','março','abril','maio','junho','julho',
                          'agosto','setembro','outubro','novembro','dezembro'];
  v_ant   date;
begin
  v_ant := (v_ini - interval '1 month')::date;
  return public.meta_relatorio_periodo_texto(
    v_ini, (v_ini + interval '1 month' - interval '1 day')::date,
    v_ant, (v_ini - interval '1 day')::date,
    format('🏢 Faceimob — Relatório de %s/%s', v_meses[extract(month from v_ini)::int], extract(year from v_ini)),
    v_meses[extract(month from v_ant)::int]);
end;
$$;
revoke all on function public.meta_relatorio_mensal_whatsapp_texto(date) from public, anon, authenticated;
grant execute on function public.meta_relatorio_mensal_whatsapp_texto(date) to service_role;

-- Dias 1 a 15 do mês de `p_dia` (padrão: o mês de hoje), contra os mesmos dias do mês anterior.
create or replace function public.meta_relatorio_quinzenal_whatsapp_texto(p_dia date default null)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_ini   date := date_trunc('month', coalesce(p_dia, (now() at time zone 'America/Sao_Paulo')::date))::date;
  v_meses text[] := array['janeiro','fevereiro','março','abril','maio','junho','julho',
                          'agosto','setembro','outubro','novembro','dezembro'];
  v_ant   date;
begin
  v_ant := (v_ini - interval '1 month')::date;
  return public.meta_relatorio_periodo_texto(
    v_ini, v_ini + 14, v_ant, v_ant + 14,
    format('🏢 Faceimob — Relatório da 1ª quinzena de %s/%s (1 a 15)',
           v_meses[extract(month from v_ini)::int], extract(year from v_ini)),
    format('1ª quinzena de %s', v_meses[extract(month from v_ant)::int]));
end;
$$;
revoke all on function public.meta_relatorio_quinzenal_whatsapp_texto(date) from public, anon, authenticated;
grant execute on function public.meta_relatorio_quinzenal_whatsapp_texto(date) to service_role;

-- O disparo do mensal (0371) passa a aceitar o tipo.
create or replace function public.dispatch_relatorio_meta_periodo(p_tipo text)
returns boolean
language plpgsql
security definer
set search_path = public, private, extensions, pg_temp
as $$
declare
  v_url text;
  v_key text;
begin
  if p_tipo not in ('mensal', 'quinzenal') then
    raise exception 'Tipo de relatório desconhecido: %', p_tipo using errcode = 'P0001';
  end if;
  select secret into v_url from private.integration_credentials
   where provider = 'supabase' and label = 'functions_url' and active;
  select secret into v_key from private.integration_credentials
   where provider = 'supabase' and label = 'service_role_key' and active;
  if v_url is null or v_key is null then
    raise warning 'dispatch_relatorio_meta_periodo: cadastre functions_url e service_role_key em Integrações.';
    return false;
  end if;
  perform net.http_post(
    url                  := rtrim(v_url, '/') || '/relatorio-meta-whatsapp',
    headers              := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
    body                 := jsonb_build_object('tipo', p_tipo),
    timeout_milliseconds := 60000
  );
  return true;
end;
$$;
revoke all on function public.dispatch_relatorio_meta_periodo(text) from public, anon, authenticated;
grant execute on function public.dispatch_relatorio_meta_periodo(text) to service_role;

do $do$
begin
  if to_regprocedure('cron.schedule(text,text,text)') is null then
    raise notice '[0372] cron.schedule ausente; nada agendado (ambiente de teste).';
    return;
  end if;
  -- Dia 16, 08:35 em Brasília (11:35 UTC).
  perform cron.schedule('faceimob-relatorio-meta-quinzenal', '35 11 16 * *',
                        $cmd$select public.dispatch_relatorio_meta_periodo('quinzenal');$cmd$);
end
$do$;
