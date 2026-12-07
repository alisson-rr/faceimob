-- =============================================================================
-- 0376 · INCOMPLETO libera o anexo (07/12/2026)
--
-- Negócio tirado da Esteira Ágil para INCOMPLETO ficava com o dossiê "aprovado"
-- pelo gerente e o caso ainda aberto numa coluna de análise: o reenvio pela Ágil
-- valia (0278), mas anexar não — a trava só soltava PENDENTE e BACEN (0370).
-- INCOMPLETO passa a valer como dossiê com o comercial. Conferência pendente com
-- o gerente continua travada.
-- =============================================================================

create or replace function public.dossie_com_o_comercial(p_deal_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce((
    select coalesce(d.document_review_status, 'draft') in ('draft', 'returned')
        or public.deal_status_bare(d.status_detail) like 'PENDENTE%'
        or public.deal_status_bare(d.status_detail) = 'BACEN'
        or (d.document_review_status = 'approved'
            and (public.deal_status_bare(d.status_detail) = 'INCOMPLETO'
                 or not exists (select 1 from public.cca_cases c
                                 where c.deal_id = d.id
                                   and c.status in ('under_review', 'sent_to_agency', 'sent_to_developer'))))
      from public.deals d where d.id = p_deal_id), false);
$$;

comment on function public.dossie_com_o_comercial(uuid) is
  'O dossiê está com o comercial (anexar e reenviar): rascunho, devolvido, Status 2 em pendência (0294), BACEN (0370), INCOMPLETO já conferido (0376), ou aprovado sem caso em análise na CCA (0229).';
