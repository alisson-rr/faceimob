import { useEffect, useState } from "react";
import { recargaEspalhada } from "@/lib/recargaEspalhada";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CalendarClock, Clock, ListChecks, LogIn, LogOut, ShieldCheck } from "lucide-react";
import { toast } from "@/components/ui/sonner";
import { Button } from "@/components/ui/button";
import { EmptyState, LoadingState, PageHeader, SectionCard, StatusBadge } from "@/components/shared";
import QueuePosition from "@/components/QueuePosition";
import LeadCounter from "@/components/LeadCounter";
import { CheckinExterno } from "@/components/checkin/CheckinExterno";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { describeError } from "@/lib/supabaseError";
import { checkinAction } from "@/lib/checkinAction";
import { dateTime, num } from "@/lib/format";
import {
  getCheckinEligibility, getCurrentShiftId, getLeadCounts,
  listTodayCheckins, listWorkShifts,
} from "@/integrations/supabase/checkin";

const hhmm = (time: string) => time.slice(0, 5);

/**
 * Hora do que ACONTECEU, a partir do timestamp gravado.
 *
 * O horário configurado do turno não serve para descrever um fechamento: o cron
 * roda a cada minuto (0013), então a saída é sempre depois do horário exibido —
 * e o horário do turno é editável, o que faria uma presença antiga alegar um
 * horário que nunca foi o dela. `dateTime` é o formatador único do projeto;
 * daqui só interessa o "HH:MM" do fim.
 */
const horaDe = (value: string) => dateTime(value).slice(-5);

/** O turno vira sozinho: sem releitura o botão fica travado até um F5. */
const SHIFT_POLL_MS = 60_000;

/**
 * O que a conta de atraso considera — e o que ela NÃO considera.
 *
 * `overdue_lead_count` (0005) só soma lead com `next_action_at` preenchido e já
 * vencido, nos status assigned/attending/in_progress. Lead parado, sem próxima
 * ação marcada, nunca entra na conta e nunca bloqueia ninguém. Sem esta frase o
 * corretor procura o atraso na lista inteira, não acha e conclui que a trava
 * está errada.
 */
const COMO_CONTA_O_ATRASO =
  "A conta é só de lead com próxima ação marcada e já vencida — lead parado, sem próxima ação, não entra nela.";

/**
 * Não há prazo de espera: `checkin_eligibility()` é avaliada a cada tentativa
 * (e a tela reconsulta a cada minuto). O texto dizia quantos leads regularizar
 * e deixava o corretor sem saber se ainda precisava esperar alguma coisa.
 */
const QUANDO_LIBERA =
  "Não há tempo de espera: assim que a contagem cair abaixo do limite, o check-in libera na próxima tentativa.";

const incentives = [
  "Boa! Agora é atacar cada lead como se fosse o próximo contrato assinado. 🚀",
  "Check-in confirmado! Velocidade no primeiro contato = mais vendas. ⚡",
  "Você está na fila! Atenda rápido, escute com atenção e conduza até a visita. 🏆",
  "Bora! Cada lead tratado hoje é um passo a mais rumo à sua meta. 💪",
];

/**
 * Check-in do corretor.
 *
 * O turno vigente e a elegibilidade vêm do banco (`current_shift()` e
 * `checkin_eligibility()`), não de cálculo no cliente: a função respeita o fuso
 * America/Sao_Paulo e bloqueia com `>= overdue_block_threshold`. No limite exato
 * a tela liberava o botão e o servidor recusava.
 *
 * Nada de `celebrate()` aqui: o `EngagementLayer` já comemora o INSERT em
 * `checkins` por realtime. Chamar direto tocaria o som duas vezes.
 */
export default function Checkin() {
  const { user, isAdmin, roles } = useAuth();
  const userId = user?.id ?? null;
  // Check-in externo (0162): diretor e admin, a mesma regra da RPC.
  const fazCheckinExterno = isAdmin || roles.includes("director");
  const queryClient = useQueryClient();
  // QUAL ação está em voo, não "alguma". Com um booleano só, clicar em "Fazer
  // check-in" desabilitava o "Check-out" junto — e vice-versa —, o que fazia o
  // corretor achar que o outro botão tinha sumido no meio da gravação.
  const [pendingAction, setPendingAction] = useState<"checkin" | "checkout" | null>(null);
  const [incentive, setIncentive] = useState("");

  const shifts = useQuery({ queryKey: ["checkin", "shifts"], queryFn: listWorkShifts, retry: false });
  const today = useQuery({
    queryKey: ["checkin", "today", userId],
    queryFn: () => listTodayCheckins(userId as string),
    retry: false,
    enabled: Boolean(userId),
  });
  const currentShift = useQuery({
    queryKey: ["checkin", "current-shift"],
    queryFn: getCurrentShiftId,
    retry: false,
    refetchInterval: SHIFT_POLL_MS,
  });
  const eligibility = useQuery({
    queryKey: ["checkin", "eligibility"],
    queryFn: getCheckinEligibility,
    retry: false,
    refetchInterval: SHIFT_POLL_MS,
  });
  const counts = useQuery({
    queryKey: ["checkin", "counts", userId],
    queryFn: () => getLeadCounts(userId as string),
    enabled: Boolean(userId),
  });

  /**
   * F12 — a tela precisa acompanhar o banco sem F5.
   *
   * `lead_assignments` porque o lead cai pela roleta sem nenhuma ação aqui; e
   * `checkins` porque a presença muda por fora (check-out automático no fim do
   * turno, outra aba, outro dispositivo). Sem o segundo, o corretor continuava
   * vendo "Fazer check-in" depois de já ter batido ponto em outro lugar.
   */
  useEffect(() => {
    if (!userId) return;
    const invalidate = recargaEspalhada(() => { void queryClient.invalidateQueries({ queryKey: ["checkin"] }); }, 800, 1_200);
    const channel = supabase
      .channel(`checkin-${userId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "lead_assignments", filter: `profile_id=eq.${userId}` }, invalidate)
      .on("postgres_changes", { event: "*", schema: "public", table: "checkins", filter: `profile_id=eq.${userId}` }, invalidate)
      // Atualizar o próprio lead (próximo contato, status) é o que tira o atraso:
      // sem ouvir `leads`, o bloqueio só sumia com F5 (corretora, 25/11/2026).
      .on("postgres_changes", { event: "*", schema: "public", table: "leads", filter: `assigned_to=eq.${userId}` }, invalidate)
      .subscribe();
    return () => { invalidate.cancelar(); void supabase.removeChannel(channel); };
  }, [userId, queryClient]);

  const shiftList = shifts.data ?? [];
  const activeShift = shiftList.find((shift) => shift.id === currentShift.data) ?? null;
  const activeCheckin = activeShift
    ? (today.data ?? []).find((record) => record.shift_id === activeShift.id && !record.checked_out_at)
    : undefined;
  const blocked = eligibility.data ? !eligibility.data.allowed : true;

  // `counts` fica de FORA: é número informativo, tem o próprio estado no card
  // "Leads recebidos" e é a consulta mais frágil da tela (4 idas ao banco).
  // Incluí-la trocava o cartão do turno inteiro — botões de ponto e fila — por
  // um estado de erro, e o corretor ficava sem conseguir bater ponto.
  const loadError = shifts.error ?? today.error ?? currentShift.error ?? eligibility.error;
  // `today` decide se o botão é "Fazer check-in" ou "Check-out" e faz DUAS idas
  // ao banco (`current_work_date` e só então `checkins`), contra uma das outras.
  // Sem ela na comporta, quem já bateu ponto via o botão de check-in habilitado
  // e a fila dizendo "é preciso estar em check-in" até a segunda resposta chegar.
  const isLoading =
    shifts.isPending || currentShift.isPending || eligibility.isPending
    || (Boolean(userId) && today.isPending);

  const action = async (act: "checkin" | "checkout") => {
    const falha = act === "checkin" ? "Não foi possível fazer o check-in" : "Não foi possível fazer o check-out";
    if (act === "checkin" && blocked) {
      toast.error(falha, { description: eligibility.data?.reason || "Check-in bloqueado." });
      return;
    }
    setPendingAction(act);
    setIncentive("");
    try {
      await checkinAction(act);
      if (act === "checkin") {
        // Sem toast de sucesso: o `EngagementLayer` já avisa o check-in pelo realtime.
        setIncentive(incentives[Math.floor(Math.random() * incentives.length)]);
      } else {
        toast.success("Check-out realizado");
      }
    } catch (err) {
      // Tudo que chega aqui já é texto nosso em pt-BR (function ou RPC).
      toast.error(falha, { description: err instanceof Error ? err.message : "Tente de novo em instantes." });
    } finally {
      setPendingAction(null);
      void queryClient.invalidateQueries({ queryKey: ["checkin"] });
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <PageHeader
        title="Check-in de corretor"
        eyebrow="Roleta"
        icon={Clock}
        description="Bata o ponto dentro da janela para entrar na fila de distribuição de leads."
        actions={
          // Neutro: verde aqui e dourado no cartão diziam o mesmo estado com duas
          // cores, e `live` repetiria o selo "Turno ativo" do cartão. O dourado
          // fica no cartão e no botão de check-in; aqui o texto diz o estado.
          <StatusBadge tone="neutral">
            {activeShift ? activeShift.label : "Fora do expediente"}
          </StatusBadge>
        }
      />

      {incentive && <p role="status" className="rounded-xl border border-primary/20 bg-primary/10 p-4 text-sm">Check-in confirmado! {incentive}</p>}

      {loadError ? (
        <EmptyState
          icon={AlertTriangle}
          tone="danger"
          title="Não consegui carregar o check-in"
          description={describeError(loadError, "o servidor não respondeu; verifique a conexão e tente de novo")}
          action={
            <Button onClick={() => void queryClient.invalidateQueries({ queryKey: ["checkin"] })}>
              Tentar de novo
            </Button>
          }
        />
      ) : isLoading ? (
        <LoadingState variant="block" label="Carregando o turno e a elegibilidade…" />
      ) : (
        <SectionCard title="Janela atual" icon={Clock} contentClassName="space-y-4">
          <p className="text-sm text-muted-foreground">
            {activeShift ? (
              <>
                Check-in {hhmm(activeShift.checkin_start)} · distribuição a partir de{" "}
                {hhmm(activeShift.distribution_start)} · check-out {hhmm(activeShift.checkout_time)}
              </>
            ) : (
              <>
                Nenhuma janela ativa agora.
                {shiftList.length > 0 && ` Volte em: ${shiftList.map((shift) => hhmm(shift.checkin_start)).join(", ")}.`}
              </>
            )}
          </p>

          {eligibility.data && !eligibility.data.allowed && (
            <div className="rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              <p className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                <span>
                  {eligibility.data.reason}
                  {eligibility.data.overdue_count > 0 && (
                    <> Você tem <b>{num(eligibility.data.overdue_count)}</b> lead(s) atrasado(s); o limite é {num(eligibility.data.threshold)}.</>
                  )}
                </span>
              </p>
              {/* Mostrar o bloqueio sem levar a lugar nenhum deixa o corretor
                  parado: quem trava por atraso precisa do caminho para
                  regularizar, não só do motivo. */}
              {eligibility.data.overdue_count > 0 && (
                <>
                  <p className="mt-1 text-xs text-destructive/90">
                    {COMO_CONTA_O_ATRASO} {QUANDO_LIBERA}
                  </p>
                  <Button asChild size="sm" variant="outline" className="mt-2">
                    <Link to="/leads?aba=dia"><ListChecks className="h-4 w-4" /> Regularizar meus leads</Link>
                  </Button>
                  <p className="mt-1 text-xs text-destructive/90">
                    O painel “Leads atrasados” abre no topo da tela de Leads, com o botão de reagendar em cada linha.
                  </p>
                </>
              )}
            </div>
          )}

          {eligibility.data?.allowed && eligibility.data.overdue_count > 0 && (
            <div className="rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-warning">
              <p className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                <span>
                  Você tem <b>{num(eligibility.data.overdue_count)}</b> lead(s) atrasado(s).
                  O check-in trava em {num(eligibility.data.threshold)}.
                </span>
              </p>
              <p className="mt-1 text-xs text-warning/90">{COMO_CONTA_O_ATRASO}</p>
              <Button asChild size="sm" variant="outline" className="mt-2">
                <Link to="/leads?aba=dia"><ListChecks className="h-4 w-4" /> Regularizar meus leads</Link>
              </Button>
              <p className="mt-1 text-xs text-warning/90">
                O painel “Leads atrasados” abre no topo da tela de Leads, com o botão de reagendar em cada linha.
              </p>
            </div>
          )}

          {/* 10/12/2026: o check-in é o foco — botão verde grande e centralizado,
              com um pulso leve; feito o check-in, vira "ATIVO" em amarelo. O
              check-out fica embaixo, menor, em vermelho. */}
          <div className="flex flex-col items-center gap-3 py-2 text-center">
            {activeCheckin ? (
              <div className="flex flex-col items-center gap-1" role="status">
                <span className="flex items-center gap-3 rounded-full border-2 border-gold bg-gold/10 px-10 py-3 font-display text-3xl font-extrabold tracking-widest text-gold">
                  <span className="relative flex h-3 w-3" aria-hidden>
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-gold opacity-75 motion-reduce:animate-none" />
                    <span className="relative inline-flex h-3 w-3 rounded-full bg-gold" />
                  </span>
                  ATIVO
                </span>
                <span className="text-sm text-muted-foreground">
                  {counts.data ? `${num(counts.data.today)} lead(s) hoje` : "Check-in ativo"}
                </span>
              </div>
            ) : (
              <Button
                variant="success"
                className="h-16 rounded-full px-12 text-lg font-bold motion-safe:animate-[pulse-leve_2.4s_ease-in-out_infinite] disabled:animate-none"
                disabled={pendingAction === "checkin" || !activeShift || blocked}
                aria-busy={pendingAction === "checkin"}
                onClick={() => action("checkin")}
              >
                <LogIn className="h-6 w-6" /> Fazer check-in
              </Button>
            )}
            <Button
              variant="destructive"
              size="sm"
              className="rounded-full px-5"
              disabled={pendingAction === "checkout" || !activeCheckin}
              aria-busy={pendingAction === "checkout"}
              onClick={() => action("checkout")}
            >
              <LogOut className="h-4 w-4" /> Check-out
            </Button>
          </div>

          {/* Leads recebidos logo abaixo do check-in (10/12/2026). */}
          <div className="mx-auto w-full max-w-2xl">
            <p className="mb-2 flex items-center justify-center gap-2 text-eyebrow">
              <ShieldCheck className="h-4 w-4" aria-hidden /> Leads recebidos
            </p>
            <LeadCounter counts={counts.data ?? null} />
            <p className="mt-1 text-center text-xs text-muted-foreground">
              Atribuições da roleta, incluindo as que já saíram da sua mão
            </p>
            {/* O contador falha sozinho, sem derrubar o cartão do turno. */}
            {counts.error && (
              <p className="mt-2 text-center text-xs text-warning">
                Não consegui atualizar o contador.{" "}
                {describeError(counts.error, "O servidor não respondeu; tente de novo em instantes.")}{" "}
                O check-in acima não depende deste número.
              </p>
            )}
          </div>

          <div className="border-t border-border pt-4">
            <QueuePosition
              checkedIn={Boolean(activeCheckin)}
              opensAt={activeShift ? hhmm(activeShift.distribution_start) : null}
              blocked={blocked}
            />
          </div>
        </SectionCard>
      )}

      {fazCheckinExterno && <CheckinExterno selfId={userId} />}


      {/* Este cartão fica FORA da comporta de cima porque `shifts` é a única
          consulta de que ele depende — mas por isso mesmo precisa dos três
          estados aqui dentro: com `shiftList = shifts.data ?? []`, o primeiro
          paint e a falha de `listWorkShifts` davam os dois a mesma frase
          ("Nenhuma janela de trabalho cadastrada."), a segunda logo abaixo do
          EmptyState de erro. Vazio por erro não pode ser contado como vazio de
          verdade: o corretor conclui que o admin não cadastrou turno nenhum. */}
      <SectionCard title="Janelas de trabalho" icon={CalendarClock}>
        {shifts.isPending ? (
          <LoadingState variant="list" rows={3} label="Carregando as janelas de trabalho…" />
        ) : shifts.error ? (
          <p className="text-sm text-warning">
            Não consegui carregar as janelas de trabalho.{" "}
            {describeError(shifts.error, "O servidor não respondeu; tente de novo em instantes.")}{" "}
            A lista está vazia por falha de leitura, não porque não há turno cadastrado.
          </p>
        ) : (
          // Turnos centralizados (10/12/2026).
          <div className="flex flex-wrap justify-center gap-3">
            {shiftList.map((shift) => {
              const record = (today.data ?? []).find((item) => item.shift_id === shift.id);
              const activeNow = shift.id === currentShift.data;
              return (
                <div
                  key={shift.id}
                  className={`relative w-full rounded-xl border p-4 text-center sm:w-72 ${activeNow ? "gold-hairline border-gold" : "border-border"}`}
                >
                  <div className="mb-2 flex flex-col items-center gap-1.5">
                    <span className="font-semibold">{shift.label}</span>
                    <span className="flex flex-wrap items-center justify-center gap-1.5">
                      {activeNow && <StatusBadge tone="live">Turno ativo</StatusBadge>}
                      {record && (
                        <StatusBadge tone={record.checked_out_at ? "neutral" : "success"}>
                          {/* `auto_checkout` distingue quem encerrou: o corretor ou o
                              cron do fim do turno. Sem isso a presença fechada pelo
                              job parecia um check-out que ele não fez. "Check-in
                              ativo", e não só "Ativo": ao lado do selo "Turno
                              ativo" os dois "ativos" pareciam a mesma coisa. */}
                          {record.checked_out_at
                            ? (record.auto_checkout ? "Encerrado pelo sistema" : "Encerrado")
                            : "Check-in ativo"}
                        </StatusBadge>
                      )}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {hhmm(shift.checkin_start)} → {hhmm(shift.checkout_time)}<br />
                    Distribui a partir de {hhmm(shift.distribution_start)}
                  </p>
                  {record?.checked_out_at && record.auto_checkout && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      Fechado automaticamente às {horaDe(record.checked_out_at)}, no fim da janela.
                    </p>
                  )}
                  {/* `checkins.leads_received` só conta o que a roleta entregou neste
                      turno; o total do corretor está no card "Leads recebidos". */}
                  {record && (
                    <p className="mt-2 text-xs">
                      Pela roleta neste turno: <b className="tabular-nums">{num(record.leads_received)}</b>
                    </p>
                  )}
                </div>
              );
            })}
            {shiftList.length === 0 && (
              <p className="text-sm text-muted-foreground">Nenhuma janela de trabalho cadastrada.</p>
            )}
          </div>
        )}
      </SectionCard>

    </div>
  );
}
