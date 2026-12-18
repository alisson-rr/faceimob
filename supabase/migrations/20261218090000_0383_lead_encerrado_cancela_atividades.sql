-- =============================================================================
-- 0383 · Lead encerrado cancela as atividades abertas dele (18/12/2026)
--
-- Caso real: o corretor Felipe Silva via 155 atividades atrasadas na Agenda, e
-- 152 eram de leads que ele mesmo já tinha encerrado (117 descartados, 35
-- perdidos). Encerrar o lead (`close_lead`) não mexia em `tasks`, então a
-- atividade ficava aberta e vencida para sempre, poluindo a Agenda.
--
-- 1. Gatilho: quando o lead passa a perdido ou descartado, as atividades
--    ABERTAS dele viram `cancelled`. Não apaga nada: o histórico fica. Lead
--    reativado depois (0316) não ressuscita a atividade antiga — o corretor
--    marca uma nova.
-- 2. Limpeza do que já existe, com a mesma regra.
--
-- `tasks_sync_lead_deadline` roda em cada atividade alterada, mas só grava em
-- `leads` quando sobra atividade aberta com data — aqui não sobra nenhuma.
-- =============================================================================

create or replace function public.leads_encerrado_cancela_atividades()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  update public.tasks
     set status = 'cancelled', updated_at = now()
   where ref_type = 'lead'
     and ref_id = new.id
     and status = 'open';
  return null;
end;
$$;
revoke all on function public.leads_encerrado_cancela_atividades() from public, anon, authenticated;

comment on function public.leads_encerrado_cancela_atividades() is
  'Lead que passa a perdido ou descartado cancela as atividades abertas dele (0383).';

drop trigger if exists leads_encerrado_cancela_atividades on public.leads;
create trigger leads_encerrado_cancela_atividades
  after update of status on public.leads
  for each row
  when (new.status in ('lost', 'discarded') and old.status is distinct from new.status
        and old.status not in ('lost', 'discarded'))
  execute function public.leads_encerrado_cancela_atividades();

-- Limpeza: atividades abertas de leads já encerrados.
update public.tasks t
   set status = 'cancelled', updated_at = now()
  from public.leads l
 where t.ref_type = 'lead'
   and t.ref_id = l.id
   and t.status = 'open'
   and l.status in ('lost', 'discarded');
