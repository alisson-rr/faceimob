-- =============================================================================
-- 0382 · APROVADO POTENCIAL volta pela Esteira Ágil (11/12/2026)
--
-- Pedido do cliente: "Aprovado Potencial" ainda não é crédito aprovado de fato.
-- O corretor (e o gerente/diretor do negócio, como em todo envio) manda o
-- dossiê pela Esteira Ágil para a aprovação real, e a análise p/ virar negócio
-- fica fechada enquanto o Status 2 for APROVADO POTENCIAL — o negócio não está
-- pronto. O caso na CCA está como `approved`, que até aqui abria o 2º envio.
--
-- A Ágil já passava no banco (o caso aprovado não está "em análise"); a mudança
-- é a trava do 2º envio. O envio direto da CCA (0358) já recusava este status.
-- =============================================================================

create or replace function public.submit_deal_for_manager_review(
  p_deal_id uuid,
  p_message text,
  p_esteira text default 'agil'
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_deal     public.deals;
  v_previous text;
  v_missing  text;
  v_message  text := btrim(coalesce(p_message, ''));
  v_esteira  text := coalesce(p_esteira, 'agil');
  v_texto    text;
begin
  if auth.uid() is null then
    raise exception 'Não autenticado.' using errcode = '28000';
  end if;

  if v_esteira not in ('agil', 'virar') then
    raise exception 'Esteira de envio desconhecida: use "agil" ou "virar".' using errcode = 'P0001';
  end if;

  if v_message = '' then
    raise exception 'Escreva a mensagem do envio: ela fica registrada no negócio e avisa a equipe.'
      using errcode = 'P0001';
  end if;

  if length(v_message) > 4000 then
    raise exception 'Mensagem longa demais (máx. 4000 caracteres).' using errcode = 'P0001';
  end if;

  select * into v_deal from public.deals where id = p_deal_id for update;
  if not found then
    raise exception 'Negócio não encontrado.' using errcode = 'P0002';
  end if;

  -- 0164: corretor, gerente ou diretor do negócio (era só o corretor).
  if not public.is_admin()
     and not exists (
       select 1 from public.deal_participants dp
       where dp.deal_id = p_deal_id
         and dp.profile_id = auth.uid()
         and dp.role in ('broker', 'manager', 'director')
     )
     -- 0273: gerente e diretor que editam o negócio pela hierarquia enviam na falta do corretor.
     and not (public.has_any_role('manager', 'director') and public.can_edit_deal(p_deal_id))
  then
    raise exception 'Somente corretor, gerente ou diretor do negócio pode enviar para análise.'
      using errcode = '42501';
  end if;

  if v_deal.document_review_status = 'pending' then
    raise exception 'A documentação já aguarda conferência do gerente.'
      using errcode = 'P0001';
  end if;

  -- 0278: INCOMPLETO é sempre recomeço pela Esteira Ágil. Qualquer caso que o
  -- negócio ainda carregue (aberto, aprovado ou reprovado de uma volta anterior)
  -- é encerrado aqui, e o 2º envio fica fechado: ele só vale com crédito aprovado
  -- DESTA volta. Antes, o caso aprovado antigo sobrevivia e prendia o negócio no
  -- "virar negócio".
  if public.deal_status_bare(v_deal.status_detail) = 'INCOMPLETO' then
    if v_esteira = 'virar' then
      raise exception 'Em INCOMPLETO o reenvio vai pela Esteira Ágil.' using errcode = 'P0001';
    end if;
    if exists (select 1 from public.cca_cases c
                where c.deal_id = p_deal_id and c.status <> 'cancelled') then
      update public.cca_cases
         set status = 'cancelled', decided_at = now(),
             decision_notes = left('Reenviado pela Esteira Ágil a partir de INCOMPLETO: ' || v_message, 2000)
       where deal_id = p_deal_id
         and status <> 'cancelled';
      insert into public.deal_history (deal_id, actor_id, kind, to_value)
      values (p_deal_id, auth.uid(), 'comment',
              'Caso anterior na CCA encerrado: negócio reenviado a partir de INCOMPLETO.');
    end if;
  end if;

  if v_esteira = 'virar' then
    -- 0382: APROVADO POTENCIAL ainda não é aprovado de fato: segue pela Ágil.
    if public.status2_chave(v_deal.status_detail) = 'APROVADO POTENCIAL' then
      raise exception 'Em APROVADO POTENCIAL o envio é pela Esteira Ágil: a análise p/ virar negócio só vale com o crédito aprovado de fato.'
        using errcode = 'P0001';
    end if;
    if not exists (
      select 1 from public.cca_cases c
      where c.deal_id = p_deal_id
        and (c.status = 'approved'
             or (c.status = 'pending_documents' and v_deal.review_esteira = 'virar'))
    ) and public.deal_status_bare(v_deal.status_detail) <> 'PENDENTE P/ VIRAR NEGÓCIO' then
      raise exception 'A análise p/ virar negócio é o 2º envio: só vale para negócio com crédito aprovado na CCA.'
        using errcode = 'P0001';
    end if;
  -- 0228: aprovado pelo gerente só barra o reenvio enquanto a CCA ainda está
  -- analisando. Devolvido em pendência (ou sem caso aberto), o corretor anexa
  -- e reenvia — antes recebia "já foi aprovada" e o negócio travava.
  -- 0294: Status 2 em pendência (PENDENTE…) é devolução para correção, mesmo
  -- que o caso tenha ficado numa coluna de análise: o comercial reenvia.
  elsif v_deal.document_review_status = 'approved'
        and public.deal_status_bare(v_deal.status_detail) not like 'PENDENTE%'
        and public.deal_status_bare(v_deal.status_detail) <> 'BACEN'
        and public.status2_chave(v_deal.status_detail) <> 'APROVADO POTENCIAL'
        and exists (select 1 from public.cca_cases c
                     where c.deal_id = p_deal_id
                       and c.status in ('under_review', 'sent_to_agency', 'sent_to_developer')) then
    raise exception 'O negócio está em análise na CCA: aguarde a decisão ou a devolução em pendência para reenviar.'
      using errcode = 'P0001';
  end if;

  -- 0374: administrador e sócio enviam sem gerente vinculado.
  if not public.is_admin() and not exists (
    select 1 from public.deal_participants dp
    where dp.deal_id = p_deal_id and dp.role = 'manager'
  ) then
    raise exception 'Vincule ao menos um gerente ao negócio antes de enviar.'
      using errcode = 'P0001';
  end if;

  if v_deal.developer_id is null then
    raise exception 'Defina a construtora na aba Detalhes antes de enviar ao gerente.'
      using errcode = 'P0001';
  end if;

  select string_agg(dt.label, ', ' order by dt.sort_order) into v_missing
  from public.document_types dt
  where dt.active and dt.required_for_conversion
    and not exists (
      select 1 from public.deal_documents dd
      where dd.deal_id = p_deal_id
        and dd.document_type_id = dt.id
        and dd.superseded_at is null
    );

  if v_missing is not null then
    raise exception 'Faltam documentos obrigatórios: %', v_missing using errcode = 'P0001';
  end if;

  v_previous := v_deal.document_review_status;
  v_texto := case v_esteira
               when 'virar' then 'ENVIO ANÁLISE P/ VIRAR NEGÓCIO: '
               else 'ENVIO ESTEIRA ÁGIL: '
             end || v_message;

  update public.deals
  set document_review_status = 'pending',
      document_review_requested_at = now(),
      document_review_requested_by = auth.uid(),
      document_reviewed_at = null,
      document_reviewed_by = null,
      document_review_reason = null,
      review_esteira = v_esteira
  where id = p_deal_id;

  insert into public.deal_history
    (deal_id, actor_id, kind, from_value, to_value)
  values
    (p_deal_id, auth.uid(), 'document_review_requested', v_previous, 'pending');

  insert into public.deal_history (deal_id, actor_id, kind, to_value)
  values (p_deal_id, auth.uid(), 'comment', v_texto);

  insert into public.deal_history (deal_id, actor_id, kind, detail)
  values (p_deal_id, auth.uid(), 'esteira_sent', jsonb_build_object('esteira', v_esteira));

  -- 0374: administrador e sócio não passam pela conferência do gerente: o
  -- envio já sai aprovado e segue para a CCA, pelo mesmo caminho da aprovação.
  if public.is_admin() then
    return jsonb_build_object('status', 'approved', 'esteira', v_esteira, 'direto', true,
      'review', public.review_deal_documents(p_deal_id, true, null));
  end if;

  insert into public.notifications (profile_id, kind, title, body, link, channel)
  select distinct dp.profile_id,
         'document_review_requested',
         'Documentos para conferir: ' || v_deal.code,
         left(v_texto, 2000),
         '/pipeline',
         'in_app'::notification_channel
  from public.deal_participants dp
  where dp.deal_id = p_deal_id and dp.role = 'manager';

  return jsonb_build_object('status', 'pending', 'esteira', v_esteira);
end;
$$;
