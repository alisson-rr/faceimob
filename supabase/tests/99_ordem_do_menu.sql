-- 0373 — ordem do menu: todo logado lê, só o admin grava, só rota interna.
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
  adm uuid := '00000000-0000-0000-0000-000003730001';
  cor uuid := '00000000-0000-0000-0000-000003730002';
  v_ok boolean;
begin
  insert into auth.users (id, email, raw_user_meta_data) values
    (adm, 'adm@c373.test', '{"full_name":"Admin 373"}'),
    (cor, 'cor@c373.test', '{"full_name":"Corretor 373"}');
  insert into public.user_roles (profile_id, role) values (adm, 'admin'), (cor, 'broker') on conflict do nothing;

  perform set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  insert into public.menu_ordem (id, ordem) values (true, array['/leads', '/dashboard'])
    on conflict (id) do update set ordem = excluded.ordem;
  execute 'reset role';
  perform pg_temp.ok((select ordem from public.menu_ordem) = array['/leads', '/dashboard']
    and (select updated_by from public.menu_ordem) = adm, 'admin grava a ordem e fica carimbado');

  perform set_config('request.jwt.claims', json_build_object('sub', cor, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  perform pg_temp.ok((select ordem from public.menu_ordem) = array['/leads', '/dashboard'], 'corretor lê a ordem');
  update public.menu_ordem set ordem = array['/pipeline'];
  execute 'reset role';
  perform pg_temp.ok((select ordem from public.menu_ordem) = array['/leads', '/dashboard'], 'corretor não muda a ordem');

  perform set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated')::text, true);
  begin
    update public.menu_ordem set ordem = array['https://fora.test'];
    v_ok := false;
  exception when invalid_parameter_value then v_ok := true;
  end;
  perform pg_temp.ok(v_ok, 'rota externa é recusada');
end;
$$;

select pg_temp.ok((select relrowsecurity from pg_class where oid = 'public.menu_ordem'::regclass), 'menu_ordem com RLS ligada');
select pg_temp.ok(not has_table_privilege('anon', 'public.menu_ordem', 'select'), 'anônimo não lê');

rollback;
