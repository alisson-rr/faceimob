-- =============================================================================
-- 0377 · Temperatura do lead (09/12/2026)
--
-- O corretor conversa pelo WhatsApp pessoal e não avança o funil, então o CRM
-- não sabe quais leads são bons. A pergunta "Como está esse lead?" (Frio, Morno,
-- Quente ou "Ainda não falei") resolve com um clique e move o funil sozinha:
--   · Quente → "Interesse confirmado" (hot); Morno → "Interesse inicial" (warm);
--     Frio fica onde está. Nunca volta um lead que já está mais adiante.
--   · "Ainda não falei" adia a pergunta por 24 horas.
--
-- Qualidade para a Meta: três eventos novos na fila da 0288 — "LeadQuente",
-- "Visita" (card chega em Visita combinada) e "Aprovado" (CCA aprova) —, um por
-- lead, com o mesmo casamento do LeadConfirmado (0322: leadgen_id do formulário
-- ou ctwa_clid do clique-para-WhatsApp). Ficam DESLIGADOS: `meta_crm_reservar`
-- só os entrega quando a edge pede (`p_incluir_qualidade`), e a edge só pede com
-- o segredo META_CAPI_QUALIDADE = 'ligado'. Até lá esperam na fila, intactos.
--
-- Só acrescenta: quatro colunas novas, nulas por padrão; nada apagado.
-- =============================================================================

alter table public.leads
  add column if not exists temperatura text
    check (temperatura is null or temperatura in ('frio', 'morno', 'quente')),
  add column if not exists temperatura_por uuid references public.profiles(id) on delete set null,
  add column if not exists temperatura_em timestamptz,
  add column if not exists temperatura_adiada_ate timestamptz;

comment on column public.leads.temperatura is
  'Frio, morno ou quente, marcado pelo corretor (0377). Nulo = ainda sem resposta.';
comment on column public.leads.temperatura_adiada_ate is
  '"Ainda não falei" (0377): a pergunta da temperatura volta depois desta hora.';

create index if not exists leads_sem_temperatura_idx
  on public.leads (assigned_to)
  where temperatura is null and status in ('attending', 'in_progress');

-- -----------------------------------------------------------------------------
-- Só as RPCs desta migration gravam a temperatura. Sem a trava, um UPDATE direto
-- pela API pularia o histórico e a regra de não voltar o funil, e poderia
-- forjar quem marcou.
-- -----------------------------------------------------------------------------
create or replace function public.leads_trava_temperatura()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if (new.temperatura, new.temperatura_por, new.temperatura_em, new.temperatura_adiada_ate)
       is distinct from (old.temperatura, old.temperatura_por, old.temperatura_em, old.temperatura_adiada_ate)
     and coalesce(current_setting('faceimob.temperatura_rpc', true), '') <> 'on'
     and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'A temperatura do lead só muda pelos botões Frio, Morno e Quente.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists leads_trava_temperatura on public.leads;
create trigger leads_trava_temperatura
  before update on public.leads
  for each row execute function public.leads_trava_temperatura();
revoke all on function public.leads_trava_temperatura() from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- Ordem do caminho comercial. "Aguardando retorno" é desvio de atenção, não
-- avanço: vale o mesmo que "Conversa iniciada".
-- -----------------------------------------------------------------------------
create or replace function public.lead_etapa_ordem(p_etapa text)
returns int
language sql
immutable
set search_path = public, pg_temp
as $$
  select case p_etapa
    when 'new' then 0
    when 'first_contact' then 1
    when 'no_response' then 1
    when 'warm' then 2
    when 'hot' then 3
    when 'scheduled_visit' then 4
    when 'qualified' then 5
    when 'gathering_docs' then 6
    else 0
  end;
$$;
revoke all on function public.lead_etapa_ordem(text) from public, anon, authenticated;

/** Desde quando o lead está na etapa atual: a última troca registrada para ela. */
create or replace function public.lead_na_etapa_desde(p_lead_id uuid)
returns timestamptz
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select max(e.created_at) from public.lead_events e
      where e.lead_id = l.id and e.kind = 'stage_changed' and e.to_value = l.funnel_stage::text),
    l.first_contact_at, l.assigned_at, l.created_at)
  from public.leads l where l.id = p_lead_id;
$$;
revoke all on function public.lead_na_etapa_desde(uuid) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- Fila da Meta: os três eventos de qualidade.
-- -----------------------------------------------------------------------------
alter table public.meta_crm_events drop constraint if exists meta_crm_events_event_name_check;
alter table public.meta_crm_events add constraint meta_crm_events_event_name_check
  check (event_name in ('Lead atendido', 'Visita agendada', 'Enviado para análise',
                        'Crédito aprovado', 'Virou negócio', 'LeadConfirmado',
                        'LeadQuente', 'Visita', 'Aprovado'));

create or replace function public.meta_crm_enfileirar_qualidade(p_lead_id uuid, p_evento text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_lead_id is null or p_evento not in ('LeadQuente', 'Visita', 'Aprovado') then return; end if;
  -- Mesmo casamento do LeadConfirmado (0322): formulário da Meta ou clique do WhatsApp.
  insert into public.meta_crm_events (lead_id, event_name)
  select l.id, p_evento
    from public.leads l
   where l.id = p_lead_id
     and (l.external_id ~ '^[0-9]{6,}$'
          or nullif(l.raw_payload #>> '{whatsapp_anuncio,ctwaClid}', '') is not null)
  on conflict (lead_id, event_name) do nothing;
end;
$$;
revoke all on function public.meta_crm_enfileirar_qualidade(uuid, text) from public, anon, authenticated;

-- "Visita": o card chega em Visita combinada (ou pula direto para depois dela).
create or replace function public.meta_crm_visita_combinada()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.meta_crm_enfileirar_qualidade(new.id, 'Visita');
  return null;
end;
$$;
revoke all on function public.meta_crm_visita_combinada() from public, anon, authenticated;

drop trigger if exists meta_crm_visita_combinada on public.leads;
create trigger meta_crm_visita_combinada
  after update of funnel_stage on public.leads
  for each row
  when (new.funnel_stage::text in ('scheduled_visit', 'qualified', 'gathering_docs')
        and old.funnel_stage::text not in ('scheduled_visit', 'qualified', 'gathering_docs'))
  execute function public.meta_crm_visita_combinada();

-- "Aprovado": o caso da CCA é aprovado. Gatilho próprio para não reescrever o
-- `meta_crm_caso_cca` da 0288, que segue mandando o "Crédito aprovado".
create or replace function public.meta_crm_aprovado()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.status = 'approved' and (tg_op = 'INSERT' or old.status is distinct from 'approved') then
    perform public.meta_crm_enfileirar_qualidade(public.meta_crm_lead_do_negocio(new.deal_id), 'Aprovado');
  end if;
  return null;
end;
$$;
revoke all on function public.meta_crm_aprovado() from public, anon, authenticated;

drop trigger if exists meta_crm_aprovado on public.cca_cases;
create trigger meta_crm_aprovado
  after insert or update of status on public.cca_cases
  for each row execute function public.meta_crm_aprovado();

-- Reserva: devolve também o lead (o event_id dos eventos de qualidade é
-- lead + nome) e só entrega os de qualidade quando a edge pede.
drop function if exists public.meta_crm_reservar(int);
create function public.meta_crm_reservar(p_limite int default 200, p_incluir_qualidade boolean default false)
returns table (id uuid, event_name text, event_time timestamptz, leadgen_id text, phone text,
               email text, ctwa_clid text, lead_id uuid)
language sql
security definer
set search_path = public, pg_temp
as $$
  with alvo as (
    select e.id from public.meta_crm_events e
     where (e.status = 'pending' or (e.status = 'failed' and e.attempts < 5))
       and (p_incluir_qualidade or e.event_name not in ('LeadQuente', 'Visita', 'Aprovado'))
     order by e.created_at
     limit least(greatest(coalesce(p_limite, 200), 1), 500)
     for update skip locked
  ), reservado as (
    update public.meta_crm_events e
       set attempts = e.attempts + 1
      from alvo
     where e.id = alvo.id
    returning e.id, e.event_name, e.event_time, e.lead_id
  )
  select r.id, r.event_name, r.event_time, l.external_id, l.phone, l.email::text,
         nullif(l.raw_payload #>> '{whatsapp_anuncio,ctwaClid}', ''), r.lead_id
    from reservado r
    join public.leads l on l.id = r.lead_id;
$$;
revoke all on function public.meta_crm_reservar(int, boolean) from public, anon, authenticated;
grant execute on function public.meta_crm_reservar(int, boolean) to service_role;

-- Histórico do lead: quando cada evento saiu para a Meta.
create or replace function public.meta_crm_registra_envio()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.lead_events (lead_id, actor_id, kind, to_value, detail)
  values (new.lead_id, null, 'meta_evento_enviado', new.event_name,
          jsonb_build_object('enviado_em', coalesce(new.sent_at, now())));
  return null;
end;
$$;
revoke all on function public.meta_crm_registra_envio() from public, anon, authenticated;

drop trigger if exists meta_crm_registra_envio on public.meta_crm_events;
create trigger meta_crm_registra_envio
  after update of status on public.meta_crm_events
  for each row
  when (new.status = 'sent' and old.status is distinct from 'sent')
  execute function public.meta_crm_registra_envio();

-- -----------------------------------------------------------------------------
-- Marcar a temperatura (Frio, Morno, Quente).
-- -----------------------------------------------------------------------------
create or replace function public.marcar_temperatura_lead(p_lead_id uuid, p_temperatura text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_lead   public.leads;
  v_alvo   text;
  v_etapa  text;
begin
  if auth.uid() is null then
    raise exception 'Não autenticado.' using errcode = '28000';
  end if;
  if p_temperatura is null or p_temperatura not in ('frio', 'morno', 'quente') then
    raise exception 'Escolha Frio, Morno ou Quente.' using errcode = 'P0001';
  end if;

  select * into v_lead from public.leads where id = p_lead_id for update;
  if not found then
    raise exception 'Lead não encontrado.' using errcode = 'P0002';
  end if;
  if not (public.is_admin()
          or (v_lead.assigned_to is not null
              and v_lead.assigned_to in (select public.auth_visible_profiles()))) then
    raise exception 'Este lead não é seu.' using errcode = '42501';
  end if;

  v_etapa := v_lead.funnel_stage::text;
  v_alvo := case p_temperatura when 'quente' then 'hot' when 'morno' then 'warm' end;
  -- Só move lead em operação e nunca para trás.
  if v_alvo is null
     or v_lead.status not in ('assigned', 'attending', 'in_progress')
     or public.lead_etapa_ordem(v_etapa) >= public.lead_etapa_ordem(v_alvo) then
    v_alvo := null;
  end if;

  perform set_config('faceimob.temperatura_rpc', 'on', true);
  update public.leads
     set temperatura            = p_temperatura,
         temperatura_por        = auth.uid(),
         temperatura_em         = now(),
         temperatura_adiada_ate = null,
         funnel_stage           = coalesce(v_alvo::lead_funnel_stage, funnel_stage),
         last_activity_at       = now()
   where id = p_lead_id;
  perform set_config('faceimob.temperatura_rpc', '', true);

  insert into public.lead_events (lead_id, actor_id, kind, from_value, to_value, detail)
  values (p_lead_id, auth.uid(), 'temperatura', v_lead.temperatura, p_temperatura,
          jsonb_build_object('etapa_antes', v_etapa, 'etapa_depois', coalesce(v_alvo, v_etapa)));

  if p_temperatura = 'quente' then
    perform public.meta_crm_enfileirar_qualidade(p_lead_id, 'LeadQuente');
  end if;

  return jsonb_build_object('temperatura', p_temperatura,
                            'funnel_stage', coalesce(v_alvo, v_etapa),
                            'moveu', v_alvo is not null);
end;
$$;
revoke all on function public.marcar_temperatura_lead(uuid, text) from public, anon;
grant execute on function public.marcar_temperatura_lead(uuid, text) to authenticated;

-- "Ainda não falei": a pergunta volta em 24 horas.
create or replace function public.adiar_temperatura_lead(p_lead_id uuid)
returns timestamptz
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ate timestamptz := now() + interval '24 hours';
  v_dono uuid;
begin
  if auth.uid() is null then
    raise exception 'Não autenticado.' using errcode = '28000';
  end if;
  select assigned_to into v_dono from public.leads where id = p_lead_id;
  if not found then
    raise exception 'Lead não encontrado.' using errcode = 'P0002';
  end if;
  if v_dono is distinct from auth.uid() and not public.is_admin() then
    raise exception 'Este lead não é seu.' using errcode = '42501';
  end if;

  perform set_config('faceimob.temperatura_rpc', 'on', true);
  update public.leads set temperatura_adiada_ate = v_ate where id = p_lead_id;
  perform set_config('faceimob.temperatura_rpc', '', true);

  insert into public.lead_events (lead_id, actor_id, kind, to_value, detail)
  values (p_lead_id, auth.uid(), 'temperatura_adiada', null, jsonb_build_object('ate', v_ate));
  return v_ate;
end;
$$;
revoke all on function public.adiar_temperatura_lead(uuid) from public, anon;
grant execute on function public.adiar_temperatura_lead(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- Quais leads do corretor pedem a pergunta agora: dele, em atendimento, há mais
-- de 2 h em "Conversa iniciada" ou "Aguardando retorno", sem temperatura e sem
-- adiamento em vigor. Com `p_lead_id`, responde só por aquele lead.
-- -----------------------------------------------------------------------------
create or replace function public.leads_sem_temperatura(p_lead_id uuid default null)
returns table (id uuid, full_name text, funnel_stage text, na_etapa_desde timestamptz)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select l.id, l.full_name, l.funnel_stage::text, d.desde
    from public.leads l
    cross join lateral (select public.lead_na_etapa_desde(l.id) as desde) d
   where l.assigned_to = auth.uid()
     and (p_lead_id is null or l.id = p_lead_id)
     and l.status in ('attending', 'in_progress')
     and l.funnel_stage::text in ('first_contact', 'no_response')
     and l.temperatura is null
     and (l.temperatura_adiada_ate is null or l.temperatura_adiada_ate <= now())
     and d.desde <= now() - interval '2 hours'
   order by d.desde
   limit 50;
$$;
revoke all on function public.leads_sem_temperatura(uuid) from public, anon;
grant execute on function public.leads_sem_temperatura(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- Para o gerente: por corretor, quantos leads seguem sem temperatura há mais de
-- 24 h (mesma pergunta do popup, com a régua de 24 h e sem contar adiamento).
-- -----------------------------------------------------------------------------
create or replace function public.resumo_temperatura_por_corretor()
returns table (corretor_id uuid, corretor text, sem_temperatura_24h int,
               quentes int, mornos int, frios int)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p.id,
         coalesce(nullif(p.display_name, ''), p.full_name),
         count(*) filter (where l.temperatura is null
                            and l.funnel_stage::text in ('first_contact', 'no_response')
                            and public.lead_na_etapa_desde(l.id) <= now() - interval '24 hours')::int,
         count(*) filter (where l.temperatura = 'quente')::int,
         count(*) filter (where l.temperatura = 'morno')::int,
         count(*) filter (where l.temperatura = 'frio')::int
    from public.leads l
    join public.profiles p on p.id = l.assigned_to
   where l.status in ('attending', 'in_progress')
     and (public.is_admin() or public.has_any_role('manager', 'director'))
     and l.assigned_to in (select public.auth_visible_profiles())
   group by p.id, p.display_name, p.full_name
   order by 3 desc, 2;
$$;
revoke all on function public.resumo_temperatura_por_corretor() from public, anon;
grant execute on function public.resumo_temperatura_por_corretor() to authenticated;
