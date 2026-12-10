-- =============================================================================
-- 0380 — o link do site (0379) vale também para o sócio.
-- Pedido de 10/12/2026: o sócio recebe o mesmo link personalizado e o contato
-- que chega por ele vai direto para ele, sem roleta e sem cronômetro.
-- =============================================================================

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
     and exists (select 1 from public.user_roles ur
                  where ur.profile_id = p.id and ur.role in ('broker', 'partner'))
   limit 1;
$$;

revoke all on function public.corretor_do_link(text) from public, anon, authenticated;

comment on function public.corretor_do_link(text) is
  'Resolve o código do link do site (slug do perfil) para o corretor ou sócio ativo dono dele (0379/0380).';
