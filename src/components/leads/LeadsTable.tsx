import { memo, startTransition, useEffect, useState } from "react";
import {
  ArrowRightCircle, HandMetal, Mail, Pencil, RefreshCcw, Timer, Trash2, UserPlus,
  XCircle,
} from "lucide-react";
import { WhatsAppIcon } from "@/components/ui/whatsapp-icon";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatusBadge } from "@/components/shared";
import { TemperaturaSelo } from "./Temperatura";
import { dateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  attendSecondsLeft, canClaim, formatCountdown, funnelStageLabel, funnelStageTone,
  isLeadOverdue, isLeadUnattended, leadStatusLabel, leadStatusTone, leadSourceTone,
  type LeadRecord,
} from "@/integrations/supabase/leads";
import { useNowTicker } from "./data";
import { sameLeadProps } from "./sameLeadProps";

export type LeadRowActions = {
  onOpen: (lead: LeadRecord) => void;
  onAttend: (lead: LeadRecord) => void;
  onEdit: (lead: LeadRecord) => void;
  onReassign: (lead: LeadRecord) => void;
  onConvert: (lead: LeadRecord) => void;
  onWhatsApp: (lead: LeadRecord) => void;
  onEmail: (lead: LeadRecord) => void;
  /** Encerrar como perdido/descartado com motivo — a saída da conta de atrasados. */
  onCloseLead: (lead: LeadRecord) => void;
  onDelete: (lead: LeadRecord) => void;
};

/**
 * O que ESTE usuário pode fazer com cada lead.
 *
 * Era uma lista fixa de papéis (`GESTOR_ROLES`) e nenhuma checagem nas outras
 * ações: o sócio recebia Editar e Converter em 62 leads que não são dele e o
 * banco recusava com 42501 depois do clique. `canWrite` espelha
 * `can_write_lead()`; `canReassign` e `canDelete` são os códigos que o banco
 * lê (`leads.reassign`, `leads.delete`), então pré-visualizar papel muda a tela.
 */
export type LeadPermissions = {
  canWrite: (lead: LeadRecord) => boolean;
  /** Gestor realoca o que enxerga; corretor repassa somente o lead dele. */
  canReassign: (lead: LeadRecord) => boolean;
  canDelete: boolean;
};

type AttendCountdownProps = {
  lead: Pick<LeadRecord, "status" | "attend_deadline">;
  /** Só o tempo, sem badge — para o botão "Atender". */
  bare?: boolean;
};

/**
 * Cronômetro da trava de atendimento, com o próprio relógio de 1 s.
 *
 * O relógio morava na página e descia como `now` para a lista inteira: bastava
 * 1 lead em trava para as 1.000 linhas re-renderizarem a cada segundo (6,2 s
 * bloqueados a cada 20 s, medido em produção). Aqui só esta folha assina o
 * tique. A guarda vem antes do hook: lead sem trava não monta relógio nenhum.
 */
export function AttendCountdown(props: AttendCountdownProps) {
  return attendSecondsLeft(props.lead) === null ? null : <AttendCountdownTick {...props} />;
}

function AttendCountdownTick({ lead, bare = false }: AttendCountdownProps) {
  const now = useNowTicker(true);
  const secondsLeft = attendSecondsLeft(lead, now);
  if (secondsLeft === null) return null;
  const tempo = <span className="tabular-nums">{formatCountdown(secondsLeft)}</span>;
  if (bare) return tempo;
  return (
    <StatusBadge tone={secondsLeft <= 60 ? "danger" : "neutral"} icon={Timer}>{tempo}</StatusBadge>
  );
}

/** Linhas por lote na montagem da lista (ver `LeadsTable`). */
const LOTE_DE_LINHAS = 100;

/**
 * Lista de leads.
 *
 * O nome do cliente é um `<button>` de verdade e abre o `LeadDetailModal` — era
 * o único caminho que faltava (só a notificação abria o detalhe). Linha inteira
 * clicável foi descartada de propósito: `<tr onClick>` não recebe foco nem
 * responde a Enter (X06), e a linha ainda carrega outros botões.
 */
export function LeadsTable({
  leads, now, profileId, permissions, actions, maxRounds = 5,
}: {
  leads: LeadRecord[];
  now: number;
  profileId: string | null;
  permissions: LeadPermissions;
  actions: LeadRowActions;
  /** `automation_settings.roulette_max_rounds` — o teto de voltas da roleta. */
  maxRounds?: number;
}) {
  // Montar as 1.000 linhas de uma vez era uma tarefa só de ~3 s em CPU 4x na
  // primeira abertura (React, estilo e layout de todas). O primeiro lote sai na
  // hora e o resto entra em lotes, cada um na sua tarefa; em poucos instantes a
  // lista está inteira e o Ctrl+F acha tudo. O limite só cresce: filtrar e
  // limpar o filtro não recomeça a conta.
  // ponytail: com `table-layout: auto` as colunas se ajustam a cada lote, e o
  // topo pode pular de lado enquanto a lista enche (medido: até 90 px quando o
  // conteúdo largo só vem depois da linha 100, 1 a 4 px com dados misturados;
  // ~1 s em CPU normal, ~2 s em CPU 4x). Fixar larguras tira o salto, mas muda o
  // visual final da tabela (até 108 px); fixar se o salto incomodar de verdade.
  const [limite, setLimite] = useState(LOTE_DE_LINHAS);
  const faltam = limite < leads.length;
  useEffect(() => {
    if (!faltam) return;
    const lote = setTimeout(() => startTransition(() => setLimite((atual) => atual + LOTE_DE_LINHAS)), 0);
    return () => clearTimeout(lote);
  }, [faltam, limite]);

  return (
    // `leads-table`: gancho da regra de pintura em `index.css`.
    <Table className="leads-table">
      <TableHeader>
        <TableRow>
          <TableHead className="min-w-[200px]">Cliente</TableHead>
          <TableHead className="hidden min-w-[150px] lg:table-cell">Etapa</TableHead>
          <TableHead className="hidden min-w-[130px] lg:table-cell">Origem</TableHead>
          <TableHead className="hidden min-w-[130px] lg:table-cell">Corretor</TableHead>
          <TableHead className="hidden min-w-[130px] lg:table-cell">Recebido</TableHead>
          <TableHead className="min-w-[110px] text-right">Ações</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {leads.slice(0, limite).map((lead) => (
          <LeadRow
            key={lead.id}
            lead={lead}
            claimable={canClaim(lead, profileId)}
            overdue={isLeadOverdue(lead, now)}
            writable={permissions.canWrite(lead)}
            unattended={isLeadUnattended(lead, maxRounds)}
            permissions={permissions}
            actions={actions}
          />
        ))}
      </TableBody>
    </Table>
  );
}

/**
 * Memoizada: a página re-renderiza a cada 30 s (atrasados) e a cada evento
 * realtime, e só a linha cujo lead mudou é refeita (`sameLeadProps`) — por isso
 * `actions` e `permissions` precisam chegar estáveis da página.
 */
const LeadRow = memo(function LeadRow({
  lead, claimable, overdue, writable, unattended, permissions, actions,
}: {
  lead: LeadRecord;
  claimable: boolean;
  overdue: boolean;
  writable: boolean;
  /** Saiu da roleta por falta de atendimento: espera na bandeja do gestor. */
  unattended: boolean;
  permissions: LeadPermissions;
  actions: LeadRowActions;
}) {
  const convertible = lead.status !== "converted" && !lead.converted_deal_id;
  const encerravel = !["converted", "lost", "discarded"].includes(lead.status)
    && !lead.converted_deal_id;

  return (
    <TableRow className={cn(claimable && "bg-primary/5", overdue && "bg-destructive/5")}>
      <TableCell className="align-top">
        <button
          type="button"
          onClick={() => actions.onOpen(lead)}
          className="rounded-md text-left font-semibold text-foreground underline-offset-4 transition-colors hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          {lead.name}
        </button>
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          <StatusBadge tone={leadStatusTone(lead.status)}>{leadStatusLabel(lead.status)}</StatusBadge>
          {/* Abaixo de `lg` as quatro colunas seguintes somem para o corretor
              alcançar "Atender" sem rolar a tabela de lado — o que elas dizem
              volta aqui, junto do nome. */}
          <StatusBadge tone={funnelStageTone(lead.funnel_stage)} className="lg:hidden">
            {funnelStageLabel(lead.funnel_stage)}
          </StatusBadge>
          {/* Cronômetro neutro, igual ao funil e ao aviso de lead (lá o âmbar é
              o botão "Atender"). No último minuto vira alerta vermelho. */}
          <AttendCountdown lead={lead} />
          <TemperaturaSelo temperatura={lead.temperatura} />
          {overdue && <StatusBadge tone="danger">Atrasado</StatusBadge>}
          {/* Um lead na 19ª volta era indistinguível de um lead novo: as duas
              linhas diziam só "Na fila". A volta é o que separa "acabou de
              chegar" de "ninguém atendeu cinco vezes". */}
          {lead.roulette_misses > 0 && (
            <StatusBadge tone={unattended ? "danger" : "warning"} icon={RefreshCcw}>
              {unattended
                ? `Sem atendimento · ${lead.roulette_misses} voltas`
                : `${lead.roulette_misses}ª volta na roleta`}
            </StatusBadge>
          )}
          {!lead.phone && lead.whatsapp_user_id && (
            <StatusBadge tone="warning">sem telefone · atender pelo chat do CRM</StatusBadge>
          )}
        </div>
        <p className="mt-1 text-xs text-muted-foreground lg:hidden">
          {lead.source || "Sem origem"} · {lead.broker_name || "sem corretor"} · {dateTime(lead.created_at)}
        </p>
        <div className="mt-1.5 flex flex-wrap items-center gap-1">
          {/* Antes de pegar, o lead não é do corretor (05/10/2026: "não sabemos se
              o lead passa a ser meu ao clicar em WhatsApp"): só "Pegar lead". */}
          {lead.phone && !claimable && (
            <Button
              variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs text-success hover:text-success"
              onClick={() => actions.onWhatsApp(lead)}
            >
              <WhatsAppIcon className="h-3.5 w-3.5" /> WhatsApp
            </Button>
          )}
          {lead.email && !claimable && (
            <Button
              variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs"
              onClick={() => actions.onEmail(lead)}
            >
              <Mail className="h-3.5 w-3.5" /> E-mail
            </Button>
          )}
        </div>
      </TableCell>

      <TableCell className="hidden align-top lg:table-cell">
        <StatusBadge tone={funnelStageTone(lead.funnel_stage)}>{funnelStageLabel(lead.funnel_stage)}</StatusBadge>
      </TableCell>

      <TableCell className="hidden align-top lg:table-cell">
        <StatusBadge tone={leadSourceTone(lead.source)}>{lead.source || "Sem origem"}</StatusBadge>
        {lead.campaign_name && (
          <p className="mt-1 max-w-[160px] truncate text-xs text-muted-foreground">{lead.campaign_name}</p>
        )}
      </TableCell>

      <TableCell className="hidden align-top text-sm text-muted-foreground lg:table-cell">{lead.broker_name || "—"}</TableCell>

      <TableCell className="hidden align-top text-sm tabular-nums text-muted-foreground lg:table-cell">{dateTime(lead.created_at)}</TableCell>

      <TableCell className="align-top">
        <div className="flex flex-wrap items-center justify-end gap-1">
          {claimable && (
            <Button size="sm" variant="success" className="h-8 gap-1" onClick={() => actions.onAttend(lead)}>
              <HandMetal className="h-3.5 w-3.5" /> Pegar lead
            </Button>
          )}
          {writable && (
            <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Editar ${lead.name}`} onClick={() => actions.onEdit(lead)}>
              <Pencil className="h-4 w-4" />
            </Button>
          )}
          {permissions.canReassign(lead) && (
            <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Repassar ${lead.name} para outro corretor`} onClick={() => actions.onReassign(lead)}>
              <UserPlus className="h-4 w-4" />
            </Button>
          )}
          {convertible && writable && (
            <Button
              variant="ghost" size="icon" className="h-8 w-8 text-success hover:text-success"
              aria-label={`Converter ${lead.name} em negócio`} onClick={() => actions.onConvert(lead)}
            >
              <ArrowRightCircle className="h-4 w-4" />
            </Button>
          )}
          {encerravel && writable && (
            <Button
              variant="ghost" size="icon" className="h-8 w-8 text-destructive/80 hover:text-destructive"
              aria-label={`Encerrar ${lead.name} (perdido ou descartado)`} title="Encerrar: perdido ou descartado" onClick={() => actions.onCloseLead(lead)}
            >
              <XCircle className="h-4 w-4" />
            </Button>
          )}
          {permissions.canDelete && (
            <Button
              variant="ghost" size="icon" className="h-8 w-8 text-destructive hover:text-destructive"
              aria-label={`Excluir ${lead.name}`} onClick={() => actions.onDelete(lead)}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
        </div>
      </TableCell>
    </TableRow>
  );
}, sameLeadProps);
