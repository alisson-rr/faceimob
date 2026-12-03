-- =============================================================================
-- 0375 · Devolve à gestão os leads de repasse parados de um corretor
--
-- Pedido do administrador em 03/12/2026: os leads antigos repassados em lote a
-- um corretor em 18/11/2026 e que ele nunca contatou saem dele e ficam SEM
-- corretor, para a gestão repassar à mão. Não vão para a roleta: o status fica
-- `in_progress` (e não `queued`), que `assign_queued_leads()` não drena. Na tela
-- de Leads aparecem no filtro Corretor → "Sem corretor (na fila)".
--
-- Só entra lead que, na hora do deploy, ainda está com o corretor, com status
-- `assigned`, sem primeiro contato e que chegou a ele por repasse manual
-- (`lead_events.kind = 'reassigned'`). Lead já trabalhado fica com ele.
-- Idempotente: rodar de novo não acha mais nada. O `leads_log_changes` registra
-- a troca de status; o evento `released` abaixo registra a saída do corretor.
-- =============================================================================

do $$
declare
  v_corretor constant uuid := 'da6df9f1-07cb-4ee0-8644-bb0f1899e757';
  v_total int;
begin
  create temporary table alvo on commit drop as
  select l.id
    from public.leads l
   where l.assigned_to = v_corretor
     and l.status = 'assigned'
     and l.first_contact_at is null
     and exists (
       select 1 from public.lead_events e
        where e.lead_id = l.id
          and e.kind = 'reassigned'
          and e.to_value = v_corretor::text
     );

  update public.lead_assignments a
     set released_at = now(), release_reason = 'manual'
   where a.lead_id in (select id from alvo)
     and a.released_at is null;

  insert into public.lead_events (lead_id, actor_id, kind, from_value, detail)
  select id, null, 'released', v_corretor::text,
         jsonb_build_object('reason', 'manual', 'motivo', 'repasse parado devolvido à gestão (0375)')
    from alvo;

  update public.leads l
     set status          = 'in_progress',
         assigned_to     = null,
         assigned_at     = null,
         attend_deadline = null
   where l.id in (select id from alvo);

  get diagnostics v_total = row_count;
  raise notice '0375: % lead(s) devolvido(s) à gestão, sem corretor.', v_total;
end
$$;
