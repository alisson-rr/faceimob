-- =============================================================================
-- 0379 · Link do corretor no site (09/12/2026)
--
-- Pedido: cada corretor tem um link do site para mandar aos clientes; o contato
-- que chegar por ele vai direto para esse corretor.
--   · O link é `faceimob.com.br/?corretor=<slug>`. O `slug` do perfil já nasce
--     sozinho e único a partir do nome (0002) e não muda depois: nada a gerar.
--   · O site guarda o código e o manda em `site.leads.corretor`. Sem ele (site
--     antigo em cache, envio na própria página do link), vale o `?corretor=` da
--     página de origem.
--   · Lead do link NÃO gira na roleta: nasce `assigned` com o corretor, sem
--     cronômetro (como o repasse, 0275) e sem contar como vez da fila
--     (`counts_for_queue = false`). Conta nos números como qualquer lead dele.
--   · Corretor fora do turno ou sem check-in: o lead espera por ele. Só volta à
--     roleta se o código não existir ou o perfil não for de corretor ativo.
--   · O aviso ao corretor diz que veio do link dele, não "um colega repassou".
-- Só acrescenta: coluna nova anulável e funções reescritas com o mesmo contrato.
-- =============================================================================

alter table site.leads add column if not exists corretor text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'leads_corretor_chk') then
    alter table site.leads add constraint leads_corretor_chk
      check (corretor is null or char_length(corretor) <= 80);
  end if;
end;
$$;

comment on column site.leads.corretor is
  'Código do link do corretor (slug do perfil no CRM) com que o cliente chegou ao site (0379).';

insert into public.lead_sources (code, label, channel) values
  ('site_link_corretor', 'Site · Link do corretor', 'organic')
on conflict (code) do nothing;

-- Corretor ativo dono do código; nulo se o código não bate com ninguém.
create or replace function public.corretor_do_link(p_codigo text)
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p.id
    from public.profiles p
   where p.slug = lower(btrim(p_codigo))
     and p.status = 'active'
     and exists (select 1 from public.user_roles ur where ur.profile_id = p.id and ur.role = 'broker')
   limit 1;
$$;

revoke all on function public.corretor_do_link(text) from public, anon, authenticated;

comment on function public.corretor_do_link(text) is
  'Resolve o código do link do site (slug do perfil) para o corretor ativo dono dele (0379).';

create or replace function site.leads_para_o_crm()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_source    uuid;
  v_titulo    text;
  v_codigo    text;
  v_slug      text;
  v_pasta     text;
  v_pagina    text;
  v_lead      uuid;
  v_notas     text[];
  v_arquivos  jsonb;
  v_link      text;
  v_corretor  uuid;
  v_hours     int;
begin
  -- 0379: o código vem do site; sem ele, do `?corretor=` da página de origem.
  v_link := lower(coalesce(
    nullif(btrim(new.corretor), ''),
    substring(new.page_url from '[?&]corretor=([A-Za-z0-9-]{1,80})')
  ));
  if v_link is not null then
    v_corretor := public.corretor_do_link(v_link);
  end if;

  if v_corretor is not null then
    select id into v_source from public.lead_sources where code = 'site_link_corretor';
  else
    select id into v_source from public.lead_sources
     where code = 'site_' || coalesce(nullif(new.source, ''), 'whatsapp_button');
  end if;
  if v_source is null then
    select id into v_source from public.lead_sources where code = 'site';
  end if;

  if new.property_id is not null then
    select p.title, p.code, p.slug into v_titulo, v_codigo, v_slug
      from site.properties p where p.id = new.property_id;
  end if;

  -- A coleta grava a pasta em `credit_applications` logo antes deste lead.
  if new.source = 'credit_application' then
    select c.drive_folder_url, c.files into v_pasta, v_arquivos
      from site.credit_applications c
     where c.phone = new.phone
       and c.created_at > now() - interval '15 minutes'
     order by c.created_at desc
     limit 1;
  end if;

  -- Só link http(s) vira link clicável no CRM.
  v_pagina := case when new.page_url ~* '^https?://' then left(new.page_url, 500) end;

  v_notas := array_remove(array[
    case when v_corretor is not null then 'Chegou pelo link do corretor no site.' end,
    case when v_titulo is not null
         then format('Imóvel: %s%s', v_titulo, coalesce(' (' || v_codigo || ')', '')) end,
    case when v_pasta is not null then 'Pasta de documentos (Drive): ' || v_pasta end,
    case when jsonb_typeof(v_arquivos) = 'array'
          and exists (select 1 from jsonb_array_elements(v_arquivos) f where f ? 'storage_path')
         then 'Documentos do cliente: na aba Anexos deste lead.' end,
    nullif(left(trim(coalesce(new.message, '')), 1000), '')
  ], null);

  select s.no_response_hours into v_hours from public.automation_settings s where s.id;

  insert into public.leads (
    full_name, phone, phone_raw, email, status, funnel_stage,
    source_id, utm_source, landing_page, external_id, notes, raw_payload,
    assigned_to, assigned_at, attend_deadline, next_action_at, last_activity_at
  ) values (
    left(new.name, 200),
    new.phone,
    new.phone,
    nullif(new.email, ''),
    (case when v_corretor is not null then 'assigned' else 'queued' end)::public.lead_status,
    'new',
    v_source,
    'site',
    v_pagina,
    'site:' || new.id,
    nullif(array_to_string(v_notas, E'\n'), ''),
    jsonb_strip_nulls(jsonb_build_object(
      'site_lead_id', new.id,
      'canal', new.source,
      'pagina', v_pagina,
      'link_do_corretor', case when v_corretor is not null then v_link end,
      'imovel', case when v_titulo is not null then jsonb_build_object(
                  'titulo', v_titulo, 'codigo', v_codigo, 'slug', v_slug) end,
      'pasta_drive', v_pasta,
      'mensagem', new.message
    )),
    v_corretor,
    case when v_corretor is not null then now() end,
    null,
    case when v_corretor is not null then now() + make_interval(hours => coalesce(v_hours, 24)) end,
    now()  -- last_activity_at é obrigatório (padrão now() da 0005)
  )
  on conflict (external_id) where external_id is not null do nothing
  returning id into v_lead;

  -- 0218: os documentos da coleta viram anexos do lead. Só arquivo que o site
  -- gravou mesmo no bucket, sob `site/` — o caminho vindo da linha não basta.
  if v_lead is not null and jsonb_typeof(v_arquivos) = 'array' then
    insert into public.lead_attachments (lead_id, storage_path, original_name, stored_name, mime_type, size_bytes)
    select v_lead, o.name,
           left(coalesce(nullif(btrim(f ->> 'name'), ''), regexp_replace(o.name, '^.*/', '')), 200),
           regexp_replace(o.name, '^.*/', ''),
           left(f ->> 'mime', 120),
           case when (f ->> 'size') ~ '^[0-9]{1,12}$' then (f ->> 'size')::bigint end
      from jsonb_array_elements(v_arquivos) f
      join storage.objects o
        on o.bucket_id = 'lead-attachments'
       and o.name = f ->> 'storage_path'
       and o.name like 'site/%'
    on conflict (storage_path) do nothing;
  end if;

  if v_lead is not null and v_corretor is not null then
    -- Mesmo desenho do repasse (0275): a linha nasce respondida para não abrir
    -- cronômetro e não conta como vez da fila. O aviso sai do gatilho
    -- `notify_lead_assigned`, que reconhece o lead do link.
    insert into public.lead_assignments
      (lead_id, profile_id, group_id, sequence, deadline, responded_at, counts_for_queue)
    values (v_lead, v_corretor, null, 1, now(), now(), false);

    insert into public.lead_events (lead_id, actor_id, kind, to_value, detail)
    values (v_lead, null, 'assigned', v_corretor::text,
            jsonb_build_object('link_do_corretor', v_link, 'counts_for_queue', false,
                               'no_countdown', true,
                               'to_name', public.profile_display_name(v_corretor)));
  elsif v_lead is not null then
    begin
      perform public.assign_lead(v_lead);
    exception when others then
      -- Sem roleta agora, o lead fica `queued` e a varredura tenta de novo.
      raise warning 'site.leads_para_o_crm: roleta falhou para o lead %: %', v_lead, sqlerrm;
    end;
  end if;

  return null;
exception when others then
  raise warning 'site.leads_para_o_crm: lead do site % não entrou no CRM: %', new.id, sqlerrm;
  return null;
end;
$$;
revoke all on function site.leads_para_o_crm() from public, anon, authenticated;

comment on function site.leads_para_o_crm() is
  'Lead do site vira lead do CRM, com origem amigável, página de origem, pasta do Drive (se houver) e os documentos da coleta como anexos (0173, 0218). Com o link do corretor vai direto a ele, sem roleta nem cronômetro (0379).';

-- Aviso do lead atribuído: igual à 0280, com o caso do link do corretor antes
-- do repasse (os dois nascem respondidos e fora da fila).
create or replace function public.notify_lead_assigned()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_lead    public.leads;
  v_notify  boolean;
begin
  select notify_on_assign into v_notify from public.automation_settings where id;
  if not coalesce(v_notify, true) then
    return null;
  end if;

  select * into v_lead from public.leads where id = new.lead_id;

  -- 0379: lead que chegou pelo link do corretor no site.
  if not new.counts_for_queue and new.responded_at is not null
     and coalesce(v_lead.raw_payload ? 'link_do_corretor', false)
     and v_lead.assigned_to = new.profile_id then
    insert into public.notifications (profile_id, kind, title, body, link, channel)
    select new.profile_id, 'lead_assigned',
           'Lead do seu link: ' || coalesce(v_lead.full_name, 'sem nome'),
           'Chegou pelo seu link do site e é só seu: não passa pela roleta e não tem cronômetro.',
           '/leads?lead=' || new.lead_id::text, canal::public.notification_channel
      from unnest(array['in_app', 'whatsapp']) as canais(canal);
    return null;
  end if;

  -- 0275: repasse manual nasce respondido apenas para não abrir cronômetro.
  -- counts_for_queue=false sozinho também ocorre na afinidade: não basta.
  if not new.counts_for_queue and new.responded_at is not null then
    insert into public.notifications (profile_id, kind, title, body, link, channel)
    select new.profile_id, 'lead_reassigned',
           'Lead repassado: ' || coalesce(v_lead.full_name, 'sem nome'),
           coalesce(public.profile_display_name(auth.uid()), 'Um colega')
             || ' repassou este lead para você. Aguardando seu atendimento, sem cronômetro.'
             || coalesce(' Campanha: ' || nullif(btrim(coalesce(v_lead.campaign_name, v_lead.utm_campaign, '')), ''), ''),
           '/leads?lead=' || new.lead_id::text, canal::public.notification_channel
      from unnest(array['in_app', 'whatsapp']) as canais(canal);
    return null;
  end if;
  insert into public.notifications (profile_id, kind, title, body, link, channel)
  values (
    new.profile_id,
    'lead_assigned',
    'Novo lead: ' || coalesce(v_lead.full_name, 'sem nome'),
    -- 0222: a campanha do lead antes do prazo.
    coalesce(nullif(btrim(coalesce(v_lead.campaign_name, v_lead.utm_campaign, '')), '') || ' · ', '')
      || format('Você tem até %s para iniciar o atendimento.',
                to_char(new.deadline at time zone 'America/Sao_Paulo', 'HH24:MI')),
    '/leads?lead=' || new.lead_id::text,
    'in_app'
  );

  insert into public.notifications (profile_id, kind, title, body, link, channel)
  values (
    new.profile_id,
    'lead_assigned',
    'Novo lead atribuído',
    format('%s acabou de cair para você. Atenda em até %s minutos.',
           coalesce(v_lead.full_name, 'Um lead'),
           greatest(1, round(extract(epoch from (new.deadline - now())) / 60))),
    '/leads?lead=' || new.lead_id::text,
    'whatsapp'
  );

  return null;
end;
$$;
