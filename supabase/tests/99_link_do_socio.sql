-- =============================================================================
-- 0380 — o link do site vale para o sócio; papel sem link segue para a roleta.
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

select set_config('request.jwt.claims', '{"role":"service_role"}', true);

do $$
declare
  socio  uuid := '00000000-0000-0000-0000-000003800001';
  cca    uuid := '00000000-0000-0000-0000-000003800002';
  v_site uuid;
  v_lead public.leads;
begin
  insert into auth.users (id, email, raw_user_meta_data) values
    (socio, 'socio@s380.test', '{"full_name":"Socio Link 380"}'),
    (cca,   'cca@s380.test',   '{"full_name":"Cca Link 380"}');
  insert into public.user_roles (profile_id, role) values (socio, 'partner'), (cca, 'cca') on conflict do nothing;
  update public.profiles set status = 'active' where id in (socio, cca);
  -- Conta nova pode nascer com o papel de corretor: o controle fica só com CCA.
  delete from public.user_roles where profile_id = cca and role <> 'cca';

  insert into site.leads (name, phone, source, corretor)
  values ('Cliente Do Socio', '51990380001', 'contact_form',
          (select slug from public.profiles where id = socio))
  returning id into v_site;
  select * into v_lead from public.leads where external_id = 'site:' || v_site;
  perform pg_temp.ok(v_lead.assigned_to = socio and v_lead.status = 'assigned'
                     and v_lead.attend_deadline is null,
    'lead do link do sócio vai direto para ele, sem cronômetro');

  insert into site.leads (name, phone, source, corretor)
  values ('Cliente Do Cca', '51990380002', 'contact_form',
          (select slug from public.profiles where id = cca))
  returning id into v_site;
  select * into v_lead from public.leads where external_id = 'site:' || v_site;
  perform pg_temp.ok(v_lead.id is not null and v_lead.assigned_to is distinct from cca
                     and not (v_lead.raw_payload ? 'link_do_corretor'),
    'papel que não é corretor nem sócio não ganha link: vai para a roleta');
end;
$$;

rollback;
