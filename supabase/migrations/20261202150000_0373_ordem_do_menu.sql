-- =============================================================================
-- 0373 · Ordem do menu lateral, definida pelo administrador (02/12/2026)
--
-- O admin arrasta os itens do menu e a ordem vale para todo o CRM, em qualquer
-- aparelho. Guarda só a ordem (as rotas, por `url`); quem vê cada item continua
-- sendo a matriz de permissões. Rota que não está na lista entra no fim, na
-- ordem do código, então item novo nunca some do menu.
-- =============================================================================

create table if not exists public.menu_ordem (
  id         boolean primary key default true check (id),
  ordem      text[] not null default '{}',
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id) on delete set null,
  constraint menu_ordem_tamanho check (cardinality(ordem) <= 100)
);

comment on table public.menu_ordem is
  'Linha única: a ordem das rotas do menu lateral (por url), definida pelo admin (0373).';

alter table public.menu_ordem enable row level security;

drop policy if exists menu_ordem_select on public.menu_ordem;
create policy menu_ordem_select on public.menu_ordem
  for select to authenticated using (true);

drop policy if exists menu_ordem_admin on public.menu_ordem;
create policy menu_ordem_admin on public.menu_ordem
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

revoke all on public.menu_ordem from anon;
grant select, insert, update on public.menu_ordem to authenticated;

create or replace function public.menu_ordem_carimbo()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  -- Só rotas internas: texto que começa com "/" e sem espaço.
  if exists (select 1 from unnest(new.ordem) u where u !~ '^/[A-Za-z0-9/_-]{0,80}$') then
    raise exception 'Rota inválida na ordem do menu.' using errcode = '22023';
  end if;
  return new;
end;
$$;

revoke all on function public.menu_ordem_carimbo() from public, anon, authenticated;

drop trigger if exists menu_ordem_carimbo on public.menu_ordem;
create trigger menu_ordem_carimbo before insert or update on public.menu_ordem
  for each row execute function public.menu_ordem_carimbo();
