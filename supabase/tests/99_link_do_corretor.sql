-- =============================================================================
-- 0379 — link do corretor no site: o lead vai direto ao corretor do link.
-- =============================================================================
\set ON_ERROR_STOP on
begin;

create or replace function pg_temp.ok(cond boolean, label text)
returns void language plpgsql as $$
begin
  if not coalesce(cond, false) then raise exception 'FALHOU: %', label; end if;
  raise notice '  ok  %', label;
end;
$$;

-- Os testes rodam na mesma sessão: sem isto, o papel deixado por um teste
-- anterior barra a troca de status do perfil (trava da 0287).
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

do $$
declare
  cor     uuid := '00000000-0000-0000-0000-000003790001';
  saiu    uuid := '00000000-0000-0000-0000-000003790002';
  v_slug  text;
  v_saiu  text;
  v_lead  public.leads;
  v_site  uuid;
  v_n     int;
begin
  insert into auth.users (id, email, raw_user_meta_data) values
    (cor,  'cor@c379.test',  '{"full_name":"Corretor Link 379"}'),
    (saiu, 'saiu@c379.test', '{"full_name":"Corretor Saiu 379"}');
  insert into public.user_roles (profile_id, role) values (cor, 'broker'), (saiu, 'broker') on conflict do nothing;
  update public.profiles set status = 'active' where id = cor;
  update public.profiles set status = 'suspended' where id = saiu;
  select slug into v_slug from public.profiles where id = cor;
  select slug into v_saiu from public.profiles where id = saiu;

  perform pg_temp.ok(v_slug is not null and v_slug <> '', 'todo corretor já tem o código do link (slug)');

  -- 1. Código vindo do site.
  insert into site.leads (name, phone, source, page_url, corretor)
  values ('Cliente Link A', '51990379001', 'contact_form', 'https://faceimob.com.br/imoveis', upper(v_slug)) returning id into v_site;
  select * into v_lead from public.leads where external_id = 'site:' || v_site;
  perform pg_temp.ok(v_lead.assigned_to = cor and v_lead.status = 'assigned',
    format('lead do link vai direto ao corretor (código em maiúsculas também vale) [lead=%s status=%s dono=%s slug=%s ativo=%s]',
           v_lead.id, v_lead.status, v_lead.assigned_to, v_slug, public.corretor_do_link(v_slug)));
  perform pg_temp.ok(v_lead.attend_deadline is null, 'lead do link não tem cronômetro');
  perform pg_temp.ok(v_lead.next_action_at > now(), 'lead do link nasce com próxima ação, como o repasse');
  perform pg_temp.ok(
    (select count(*) from public.lead_assignments a where a.lead_id = v_lead.id
       and a.profile_id = cor and not a.counts_for_queue) = 1
    and not exists (select 1 from public.lead_assignments a where a.lead_id = v_lead.id and a.counts_for_queue),
    'lead do link não conta como vez da roleta');
  perform pg_temp.ok(
    (select l.code from public.lead_sources l where l.id = v_lead.source_id) = 'site_link_corretor',
    'origem: Site · Link do corretor');
  perform pg_temp.ok(v_lead.raw_payload ->> 'canal' = 'contact_form', 'o canal do site fica registrado');
  select count(*) into v_n from public.notifications n
   where n.profile_id = cor and n.title like 'Lead do seu link:%';
  perform pg_temp.ok(v_n = 2, 'o corretor é avisado no CRM e no WhatsApp que veio do link dele');
  perform pg_temp.ok(not exists (
    select 1 from public.notifications n where n.profile_id = cor and n.kind = 'lead_reassigned'),
    'o aviso não diz que um colega repassou');

  -- 2. Sem a coluna, vale o ?corretor= da página de origem.
  insert into site.leads (name, phone, source, page_url)
  values ('Cliente Link B', '51990379002', 'whatsapp_button', 'https://faceimob.com.br/?corretor=' || v_slug) returning id into v_site;
  select * into v_lead from public.leads where external_id = 'site:' || v_site;
  perform pg_temp.ok(v_lead.assigned_to = cor and v_lead.status = 'assigned',
    'sem o campo, o ?corretor= da página leva ao corretor');

  -- 3. Código que não existe: segue o caminho de sempre (roleta).
  insert into site.leads (name, phone, source, corretor)
  values ('Cliente Sem Dono', '51990379003', 'contact_form', 'ninguem-com-esse-nome-379') returning id into v_site;
  select * into v_lead from public.leads where external_id = 'site:' || v_site;
  perform pg_temp.ok(v_lead.id is not null and not (v_lead.raw_payload ? 'link_do_corretor')
    and v_lead.assigned_to is distinct from cor,
    'código desconhecido não trava o lead: vai para a roleta');

  -- 4. Corretor que saiu (perfil não ativo): o lead não fica preso com ele.
  insert into site.leads (name, phone, source, corretor)
  values ('Cliente Do Que Saiu', '51990379004', 'contact_form', v_saiu) returning id into v_site;
  select * into v_lead from public.leads where external_id = 'site:' || v_site;
  perform pg_temp.ok(v_lead.id is not null and v_lead.assigned_to is distinct from saiu,
    'link de corretor inativo cai na roleta');

  -- 5. Lead comum do site continua na roleta.
  insert into site.leads (name, phone, source) values ('Cliente Comum', '51990379005', 'contact_form') returning id into v_site;
  select * into v_lead from public.leads where external_id = 'site:' || v_site;
  perform pg_temp.ok(v_lead.id is not null and not (v_lead.raw_payload ? 'link_do_corretor'),
    'lead do site sem link segue como antes');
end;
$$;

rollback;
