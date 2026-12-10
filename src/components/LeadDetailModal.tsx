import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { StatusBadge } from "@/components/shared";
import {
  CloseLeadDialog, NextActionDialog, ReassignLeadDialog, useAssignableBrokers,
  useAutomationSettings, useDistributionGroups, useLeadDetail, useNowTicker,
} from "@/components/leads";
import { useAuth } from "@/contexts/AuthContext";
import { limparRetornoPendente, marcarRetornoPendente, pedidoNaTela } from "@/lib/retornoPendente";
import { cardDoLead } from "@/lib/cardDoLeadAberto";
import TaskPanel from "@/components/TaskPanel";
import VisitPanel from "@/components/VisitPanel";
import { toast } from "@/components/ui/sonner";
import { formatDistanceToNow } from "date-fns";
import { ptBR } from "date-fns/locale";
import {
  AlertTriangle, ArrowRight, ArrowRightCircle, MoreHorizontal, CalendarClock, Clock, Download, HandMetal, Link2, Loader2, Mail,
  Paperclip, Pencil, Phone, RefreshCcw, Route, Save, Send, Timer, Upload, User, XCircle,
  UserPlus, Megaphone, ExternalLink, Users, ClipboardList,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { dateTime } from "@/lib/format";
import { describeError } from "@/lib/supabaseError";
import {
  addLeadComment, uploadLeadAttachment, signedAttachmentUrl,
  updateLead, moveLeadStage,
  ATTACHMENT_HINT, FUNNEL_STAGES, LEAD_ROADMAP, OPEN_LEAD_STATUSES, funnelStageLabel, funnelStageTone,
  leadStatusLabel, leadStatusTone,
  attendSecondsLeft, canWriteLead, formatCountdown, canClaim, isLeadUnattended, trackingFields,
  comPayload,
  type LeadRecord, type LeadAttachment,
  type LeadFunnelStage, type LeadPatch,
} from "@/integrations/supabase/leads";
import { toDateTimeInput } from "@/components/leads";
import { WhatsAppDialog } from "@/components/leads/OutreachDialogs";
import { VincularNegocioDialog } from "@/components/leads/VincularNegocioDialog";
import { RespostasDoSdrIa } from "@/components/leads/RespostasDoSdrIa";
import { AnuncioDialog } from "@/components/anuncios/AnuncioDialog";
import { WhatsAppIcon } from "@/components/ui/whatsapp-icon";
import { BotoesDeTemperatura, TemperaturaPopup, TemperaturaSelo } from "@/components/leads/Temperatura";
import { listarLeadsSemTemperatura } from "@/integrations/supabase/temperatura";

type EditableField = "full_name" | "phone" | "email" | "document";

/** Item da linha do tempo: log automático e comentário manual no mesmo lugar. */
type TimelineEntry = {
  id: string;
  at: string;
  author: string | null;
  text: string;
  manual: boolean;
};

const EDIT_FIELDS: { key: EditableField; label: string; type?: string }[] = [
  { key: "full_name", label: "Nome" },
  { key: "phone", label: "Telefone / WhatsApp" },
  { key: "email", label: "E-mail", type: "email" },
  { key: "document", label: "CPF / documento" },
];

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

export default function LeadDetailModal({
  lead, open, onOpenChange, actorName, onConvert, onStageChanged,
}: {
  lead: LeadRecord | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  actorName: string;
  onConvert: (l: LeadRecord) => void;
  onStageChanged?: () => void;
}) {
  const { user, roles, isAdmin, can } = useAuth();
  const profileId = user?.id || null;
  // Espelha `can_write_lead()`: Salvar, Comentar, Anexar e as 8 etapas do funil
  // apareciam para qualquer papel que enxergasse o lead, e o banco recusava com
  // 42501 depois do clique. Fica aqui, e não numa prop, porque o LeadFunnel usa
  // o mesmo modal e precisa da mesma regra.
  const writable = lead
    ? canWriteLead(lead, {
      profileId,
      isAdmin,
      managesTeam: can("leads.reassign"),
      canViewQueue: can("leads.view_queue"),
    })
    : false;

  // Os dois diálogos moram AQUI, e não na página: o mesmo modal é aberto pela
  // lista de Leads e pelo funil, e a próxima ação (que decide o bloqueio dos
  // 20) não pode existir num host e faltar no outro.
  const [askNextAction, setAskNextAction] = useState(false);
  // Card aberto segura a recarga da lista que vem do Realtime (cardDoLeadAberto).
  const cardNaTela = open && Boolean(lead);
  useEffect(() => {
    if (!cardNaTela) return;
    cardDoLead.abriu();
    return cardDoLead.fechou;
  }, [cardNaTela]);
  // Pedido na tela: o RetornoPendenteDialog global não abre outro por cima.
  useEffect(() => {
    if (!askNextAction) return;
    pedidoNaTela.entrou();
    return pedidoNaTela.saiu;
  }, [askNextAction]);
  // Mensagem pronta antes de abrir o WhatsApp (03/10/2026).
  const [whatsappAberto, setWhatsappAberto] = useState(false);
  // "Como está esse lead?" (0377): lead meu, há mais de 2 h em conversa ou
  // aguardando retorno, sem temperatura. Quem decide é o banco.
  const [perguntarTemperatura, setPerguntarTemperatura] = useState(false);
  const leadIdAberto = open ? lead?.id ?? null : null;
  const perguntaCabe = Boolean(lead && !lead.temperatura && lead.assigned_to === profileId
    && (lead.funnel_stage === "first_contact" || lead.funnel_stage === "no_response"));
  useEffect(() => {
    setPerguntarTemperatura(false);
    if (!leadIdAberto || !perguntaCabe) return;
    let vivo = true;
    listarLeadsSemTemperatura(leadIdAberto)
      .then((r) => { if (vivo && r.length > 0) setPerguntarTemperatura(true); })
      .catch(() => undefined);
    return () => { vivo = false; };
  }, [leadIdAberto, perguntaCabe]);
  const [anuncioAberto, setAnuncioAberto] = useState(false);
  const [pegarAberto, setPegarAberto] = useState(false);
  const [pegoAgora, setPegoAgora] = useState<string | null>(null);
  const [repassando, setRepassando] = useState(false);
  const [reativando, setReativando] = useState(false);
  const [vinculando, setVinculando] = useState(false);
  // Pelo id: abrir outro lead no mesmo modal volta a ficha travada.
  const [editandoId, setEditandoId] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  const [newComment, setNewComment] = useState("");
  const [sendingComment, setSendingComment] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const commentId = useId();
  // Menu "⋯" do Modelo A: Repassar, E-mail, Vincular e Encerrar ficam a um clique.
  const [maisAcoes, setMaisAcoes] = useState(false);
  const maisAcoesId = useId();

  const {
    events, comments, attachments, payload, isPending: detailPending, error: detailError, reload,
  } = useLeadDetail(lead?.id, open);
  // O grupo de distribuição não aparecia em lugar nenhum do detalhe: com leads
  // circulando 20 vezes, saber por qual fila ele passa deixou de ser cosmético.
  const groupsQuery = useDistributionGroups();
  const settingsQuery = useAutomationSettings();
  const podeRepassar = Boolean(lead && (OPEN_LEAD_STATUSES ?? []).includes(lead.status)
    && (can("leads.reassign")
      || ((roles ?? []).includes("broker") && lead.assigned_to === profileId)));
  // Reativar (03/11/2026): lead perdido/descartado volta direto a um corretor.
  // É da liderança, como a realocação: `reativar_lead` exige `leads.reassign`.
  const podeReativar = Boolean(lead && ["lost", "discarded"].includes(lead.status)
    && !lead.converted_deal_id && can("leads.reassign"));
  const brokersQuery = useAssignableBrokers(open && (podeRepassar || podeReativar));
  // Cronômetro da trava: tique de 1s só com o modal aberto num lead em trava.
  // Sem trava não há contagem, e o tique refazia o modal inteiro a cada segundo.
  const now = useNowTicker(open && !!lead && attendSecondsLeft(lead) !== null);

  // "O registro histórico deve permitir comentários manuais para manter um log
  // de toda a movimentação do lead" (ata 23/07): as duas fontes numa só linha.
  const timeline = useMemo<TimelineEntry[]>(() => {
    const fromEvents: TimelineEntry[] = events.map((event) => ({
      id: `event-${event.id}`,
      at: event.created_at,
      author: event.actor_name,
      text: event.description,
      manual: false,
    }));
    const fromComments: TimelineEntry[] = comments.map((comment) => ({
      id: `comment-${comment.id}`,
      at: comment.created_at,
      author: comment.author_name,
      text: comment.body,
      manual: true,
    }));
    return [...fromEvents, ...fromComments]
      .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
  }, [events, comments]);
  // Destaque "Cliente agendado" (26/11/2026): a IA da 3C (Ana) marcou a visita.
  // O combinado (dia, hora, loja) está no histórico da ligação.
  const agendadoPelaAna = useMemo(
    () => events.some((event) => event.kind === "visita_3c_pendente"
      || (event.kind === "voice_ai_call" && event.detail?.desfecho === "agendado")),
    [events],
  );
  const abaHistoricoId = `lead-aba-historico-${lead?.id ?? "novo"}`;

  if (!lead) return null;
  // A lista não traz o `raw_payload`: a ficha usa o lido à parte (`useLeadDetail`).
  const completo = payload !== undefined ? comPayload(lead, payload) : lead;

  const arrived = new Date(lead.created_at);
  const lastActivity = new Date(lead.last_activity_at || lead.created_at);
  const inactiveHours = (Date.now() - lastActivity.getTime()) / 3_600_000;
  const answers: Record<string, unknown> = completo.form_answers || {};
  const threeCAnswers = record(record(record(completo.raw_payload?.integracoes).tres_c).dados_adicionais);
  const digits = (lead.phone || "").replace(/\D/g, "");
  const waLink = digits
    ? `https://wa.me/${digits.startsWith("55") ? digits : `55${digits}`}?text=${encodeURIComponent(`Olá ${lead.name}, tudo bem?`)}`
    : "";
  const secondsLeft = attendSecondsLeft(lead, now);
  // Pegou por esta ficha: o botão some na hora, sem esperar a lista recarregar
  // (a cópia antiga do lead oferecia "Pegar lead" de novo — ação dupla).
  const claimable = canClaim(lead, profileId) && pegoAgora !== lead.id;
  const tracking = trackingFields(completo);
  const grupo = (groupsQuery.data ?? []).find((item) => item.id === lead.distribution_group_id);
  const semAtendimento = isLeadUnattended(lead, settingsQuery.data?.roulette_max_rounds ?? 0);
  const encerravel = !["converted", "lost", "discarded"].includes(lead.status)
    && !lead.converted_deal_id;
  const convertivel = writable && lead.status !== "converted" && !lead.converted_deal_id;
  const temMaisAcoes = podeRepassar || podeReativar || Boolean(lead.email) || convertivel
    || (writable && encerravel);

  // "Pegar lead" (05/10/2026): pergunta o retorno e trava o lead pelo diálogo.
  const attend = () => setPegarAberto(true);

  const moveTo = async (stage: LeadFunnelStage) => {
    const etapa = funnelStageLabel(stage);
    const mesmaEtapa = stage === lead.funnel_stage;
    try {
      await moveLeadStage(lead.id, stage);
      // Clicar na etapa atual também grava, mas não move nada: "movido" mentiria.
      if (mesmaEtapa) toast(`Lead já está em ${etapa}`, { duration: 2500 });
      else toast.success(`Lead movido para ${etapa}`, { duration: 2500 });
      onStageChanged?.();
    } catch (err) {
      toast.error("Não foi possível mover o lead", {
        description: describeError(err, "tente de novo"),
      });
    }
  };

  const primeiroContato = funnelStageLabel("first_contact");

  /**
   * Ligar, WhatsApp, comentar e anexar num lead Novo contam como primeiro
   * contato. Devolve se moveu, para quem chama juntar isso ao próprio aviso.
   *
   * Só para quem escreve no lead: WhatsApp e Ligar aparecem também em modo
   * leitura, e o banco recusaria a cada clique.
   */
  const touchFirstContact = async () => {
    if (!writable || lead.funnel_stage !== "new") return false;
    try {
      await moveLeadStage(lead.id, "first_contact");
      onStageChanged?.();
      return true;
    } catch (err) {
      // Avisa sem interromper o gesto (ligar, mandar WhatsApp, comentar).
      toast.error(`Não foi possível mover o lead para ${primeiroContato}`, {
        description: describeError(err, "o contato seguiu normalmente; mova a etapa pelos botões"),
      });
      return false;
    }
  };

  const contactClick = async () => {
    if (await touchFirstContact()) toast.success(`Lead movido para ${primeiroContato}`, { duration: 2500 });
    // A agenda vem depois da tentativa real de contato, nunca como primeira
    // saída ao assumir o lead.
    if (!writable) return;
    if (user?.id) marcarRetornoPendente(lead.id, user.id);
    setAskNextAction(true);
  };

  const submitComment = async () => {
    if (!newComment.trim()) return;
    setSendingComment(true);
    try {
      await addLeadComment(lead.id, newComment);
      setNewComment("");
      const moveu = await touchFirstContact();
      toast.success("Comentário enviado", moveu ? { description: `Lead movido para ${primeiroContato}` } : undefined);
      await reload();
    } catch (err) {
      toast.error("Não foi possível enviar o comentário", {
        description: describeError(err, "tente de novo"),
      });
    } finally {
      setSendingComment(false);
    }
  };

  const upload = async (file: File) => {
    setUploading(true);
    try {
      await uploadLeadAttachment(lead.id, file);
      const moveu = await touchFirstContact();
      toast.success("Anexo enviado", moveu ? { description: `Lead movido para ${primeiroContato}` } : undefined);
      await reload();
    } catch (err) {
      toast.error("Não foi possível enviar o anexo", {
        description: describeError(err, "tente de novo"),
      });
    } finally {
      setUploading(false);
    }
  };

  const download = async (attachment: LeadAttachment) => {
    try {
      window.open(await signedAttachmentUrl(attachment.storage_path), "_blank", "noopener");
    } catch (err) {
      toast.error("Não foi possível abrir o anexo", {
        description: describeError(err, "o link não foi gerado; tente de novo"),
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="glass-strong max-h-[92vh] max-w-3xl overflow-y-auto">
        {/* Modelo A (09/12/2026): nome grande, situação à direita e a ficha numa
            linha só logo abaixo. A campanha continua abrindo o anúncio. */}
        <DialogHeader className="space-y-1.5 text-left">
          <div className="flex flex-wrap items-start justify-between gap-2 pr-6">
            <DialogTitle className="min-w-0 break-words text-xl text-gold">{lead.name}</DialogTitle>
            <div className="flex flex-wrap items-center gap-1.5">
              <StatusBadge tone={leadStatusTone(lead.status)}>{leadStatusLabel(lead.status)}</StatusBadge>
              {/* Sem a barra de etapas (modo leitura) a etapa volta ao selo. */}
              {!writable && (
                <StatusBadge tone={funnelStageTone(lead.funnel_stage)}>{funnelStageLabel(lead.funnel_stage)}</StatusBadge>
              )}
              {/* Cronômetro neutro, igual ao funil e ao aviso de lead (lá o âmbar é
                  o botão "Atender"). No último minuto vira alerta vermelho. */}
              {secondsLeft !== null && (
                <StatusBadge tone={secondsLeft <= 60 ? "danger" : "neutral"} icon={Timer}>
                  <span className="tabular-nums">{formatCountdown(secondsLeft)}</span> para atender
                </StatusBadge>
              )}
            </div>
          </div>
          {/* `DialogDescription` de verdade: esta linha É a descrição do diálogo
              (de onde o lead veio, com quem está, quantas voltas deu). `asChild`
              porque `<div>` dentro de `<p>` é HTML inválido. */}
          <DialogDescription asChild>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {lead.campaign_name && (
                lead.ad_id ? (
                  <button
                    type="button" onClick={() => setAnuncioAberto(true)} title="Ver a arte e a copy do anúncio"
                    className="inline-flex min-w-0 items-center gap-1 rounded font-medium text-info hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Megaphone className="h-3.5 w-3.5 shrink-0" aria-hidden />
                    <span className="break-words">{lead.campaign_name}</span>
                    <ExternalLink className="h-3 w-3 shrink-0" aria-hidden /><span className="sr-only">ver anúncio</span>
                  </button>
                ) : (
                  <span className="inline-flex min-w-0 items-center gap-1 font-medium text-info">
                    <Megaphone className="h-3.5 w-3.5 shrink-0" aria-hidden /><span className="break-words">{lead.campaign_name}</span>
                  </span>
                )
              )}
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3.5 w-3.5" aria-hidden /> Chegou {formatDistanceToNow(arrived, { locale: ptBR, addSuffix: true })}
              </span>
              <span className="inline-flex items-center gap-1">
                <User className="h-3.5 w-3.5" aria-hidden /> {lead.broker_name || "Sem corretor"}
              </span>
              {lead.phone && (
                <span className="inline-flex items-center gap-1 tabular-nums"><Phone className="h-3.5 w-3.5" aria-hidden /> {lead.phone}</span>
              )}
              <span className="inline-flex items-center gap-1">
                <Users className="h-3.5 w-3.5" aria-hidden /> {grupo ? grupo.name : "Sem fila"} · {lead.source || "Origem —"}
              </span>
              {lead.form_name && (
                <span className="inline-flex items-center gap-1 break-all"><ClipboardList className="h-3.5 w-3.5 shrink-0" aria-hidden /> {lead.form_name}</span>
              )}
              {inactiveHours > 24 && (
                <span className="inline-flex items-center gap-1 font-medium text-destructive">
                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden /> Inativo há {inactiveHours.toFixed(0)}h
                </span>
              )}
              {lead.roulette_misses > 0 && (
                <span className={cn("inline-flex items-center gap-1 font-medium", semAtendimento ? "text-destructive" : "text-warning")}>
                  <RefreshCcw className="h-3.5 w-3.5" aria-hidden />
                  {semAtendimento
                    ? `Sem atendimento · ${lead.roulette_misses} voltas na roleta`
                    : `${lead.roulette_misses}ª volta na roleta`}
                </span>
              )}
            </div>
          </DialogDescription>
        </DialogHeader>

        {/* Abrir o lead não reserva (queixas de 03/10/2026: "cliquei no lead e
            perdi antes dos 10 minutos"). Só "Atender" para o cronômetro. */}
        {claimable && (
          <p role="status" className="flex items-start gap-2 rounded-2xl border border-warning/50 bg-warning/10 p-3 text-sm">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />
            {/* Repassado (sem cronômetro, 0275): já é do corretor e não volta à
                roleta — a frase da roleta assustava e dava a ideia contrária. */}
            {lead.attend_deadline ? (
              <span>
                <strong>Este lead ainda não é seu.</strong> Abrir o lead não reserva: clique em{" "}
                <strong>"Pegar lead"</strong>
                {secondsLeft !== null && <> em até <span className="tabular-nums font-semibold">{formatCountdown(secondsLeft)}</span></>}
                , senão ele volta para a roleta e vai para o próximo da fila.
              </span>
            ) : (
              <span>
                <strong>Lead repassado para você.</strong> Ele não volta para a roleta. Clique em{" "}
                <strong>"Pegar lead"</strong> quando for começar o atendimento.
              </span>
            )}
          </p>
        )}

        {agendadoPelaAna && (
          <button
            type="button"
            onClick={() => {
              const aba = document.getElementById(abaHistoricoId);
              aba?.click();
              aba?.scrollIntoView({ behavior: "smooth", block: "center" });
            }}
            className="relative flex w-full items-center gap-2 rounded-2xl border border-warning/60 bg-warning/15 p-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warning"
          >
            <span className="pointer-events-none absolute inset-0 rounded-2xl ring-2 ring-warning/70 motion-safe:animate-pulse" aria-hidden />
            <CalendarClock className="h-5 w-5 shrink-0 text-warning" aria-hidden />
            <span className="text-sm">
              <strong className="font-semibold text-warning">Cliente agendado pela Ana</strong>
              <span className="text-foreground"> — leia o histórico antes de falar com ele.</span>
            </span>
          </button>
        )}

        {/* Roadmap de conversão em barra (Modelo A) — os controles técnicos ficam nas abas abaixo. */}
        {writable ? (
          <LeadRoadmap current={lead.funnel_stage} onMove={moveTo} />
        ) : (
          <p className="rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            Você acompanha este lead em modo leitura: mover de etapa, editar, comentar, anexar e
            converter são do corretor responsável, do gestor da equipe dele e do administrador.
          </p>
        )}

        {writable && (
          <section className="flex flex-wrap items-center gap-2" aria-label="Temperatura do lead">
            <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Temperatura</span>
            <TemperaturaSelo temperatura={lead.temperatura} />
            <div className="ml-auto w-full sm:w-72">
              <BotoesDeTemperatura leadId={lead.id} atual={lead.temperatura} compacto onMarcado={() => onStageChanged?.()} />
            </div>
          </section>
        )}

        {/* Próxima ação comercial numa frase só, sem caixa. */}
        <p id="lead-next-step" className="flex items-start gap-1.5 text-sm text-muted-foreground">
          <Route className="mt-0.5 h-4 w-4 shrink-0 text-info" aria-hidden />
          <span>
            <span className="sr-only">Próximo passo: </span>
            {claimable
              ? "Assuma o lead e fale com ele agora."
              : lead.funnel_stage === "no_response"
                ? "Tente um novo contato por outro canal."
                : LEAD_ROADMAP.find((step) => step.key === lead.funnel_stage)?.guidance
                  ?? "Conduza o lead para o próximo passo da compra."}
          </span>
        </p>

        {/* Contato em destaque, Converter à direita e o resto no "⋯". */}
        <div className="flex flex-wrap items-center gap-2">
          {claimable && (
            <Button size="sm" variant="success" onClick={attend}>
              <HandMetal className="h-4 w-4" /> Pegar lead
              {secondsLeft !== null && <span className="tabular-nums">{formatCountdown(secondsLeft)}</span>}
            </Button>
          )}
          {!claimable && waLink && (
            <Button size="sm" variant="whatsapp" onClick={() => setWhatsappAberto(true)}>
              <WhatsAppIcon className="h-4 w-4 fill-[#052e16]" /> WhatsApp
            </Button>
          )}
          {!claimable && lead.phone && (
            <Button size="sm" variant="outline" className="w-9 px-0" asChild onClick={contactClick}>
              <a href={`tel:${lead.phone}`} aria-label="Ligar" title="Ligar"><Phone className="h-4 w-4" /></a>
            </Button>
          )}
          {temMaisAcoes && (
            <Button
              size="sm" variant="outline"
              aria-expanded={maisAcoes} aria-controls={maisAcoesId}
              onClick={() => setMaisAcoes((aberto) => !aberto)}
            >
              {/* Texto visível (10/12/2026): só os "⋯" os corretores não achavam
                  Repassar, Reativar, E-mail, Vincular e Encerrar. */}
              <MoreHorizontal className="h-4 w-4" aria-hidden /> Mais opções
            </Button>
          )}
          {/* `convert_lead_to_deal` exige dono, gestor do dono ou admin (0028):
              o mesmo `writable` da lista. Sem ele o sócio via o botão aceso,
              preenchia construtora e VGV e só então tomava 42501. */}
          {convertivel && (
            <Button size="sm" variant="success" className="ml-auto" onClick={() => onConvert(lead)}>
              <ArrowRightCircle className="h-4 w-4" /> Converter
            </Button>
          )}
        </div>

        {maisAcoes && temMaisAcoes && (
          <div id={maisAcoesId} className="flex flex-wrap gap-2 rounded-xl border border-border bg-muted/30 p-2">
            {podeRepassar && (
              <Button size="sm" variant="outline" onClick={() => setRepassando(true)}>
                <UserPlus className="h-4 w-4" /> Repassar lead
              </Button>
            )}
            {podeReativar && (
              <Button size="sm" variant="outline" onClick={() => setReativando(true)}>
                <UserPlus className="h-4 w-4" /> Reativar e entregar a um corretor
              </Button>
            )}
            {lead.email && (
              <Button size="sm" variant="outline" asChild>
                <a href={`mailto:${lead.email}`}><Mail className="h-4 w-4" /> E-mail</a>
              </Button>
            )}
            {/* Esqueceu de converter e criou o negócio à mão: liga pelo CPF, sem cadastro duplo. */}
            {convertivel && (
              <Button size="sm" variant="outline" onClick={() => setVinculando(true)}>
                <Link2 className="h-4 w-4" /> Vincular a negócio existente
              </Button>
            )}
            {/* Encerrar com motivo: a saída que faltava. Sem ela o único jeito de
                tirar o lead da conta dos atrasados era reagendar para sempre. */}
            {writable && encerravel && (
              <Button size="sm" variant="destructive" onClick={() => setClosing(true)}>
                <XCircle className="h-4 w-4" /> Encerrar
              </Button>
            )}
          </div>
        )}

        {/* O formulário (as respostas do cliente) é a primeira coisa que o corretor
            precisa ler. Lead sem resposta (cadastro manual) abre em Dados. */}
        <Tabs defaultValue={Object.keys(answers).length > 0 ? "form" : "info"} className="mt-2">
          {/* 7 abas: `grid-cols-6` escondia a última e o `h-10` do TabsList
              cortava o rótulo. Em tela estreita quebra em duas linhas. */}
          <TabsList className="grid h-auto w-full grid-cols-4 sm:grid-cols-7">
            <TabsTrigger value="form" className="text-xs">Formulário</TabsTrigger>
            <TabsTrigger value="info" className="text-xs">Dados</TabsTrigger>
            <TabsTrigger value="comments" className="text-xs">Comentar</TabsTrigger>
            <TabsTrigger value="attachments" className="text-xs">Anexos</TabsTrigger>
            <TabsTrigger id={abaHistoricoId} value="history" className="text-xs">Histórico</TabsTrigger>
            <TabsTrigger value="agenda" className="text-xs">Agenda</TabsTrigger>
            <TabsTrigger value="tracking" className="text-xs">Rastreio</TabsTrigger>
          </TabsList>

          <TabsContent value="info" className="space-y-3">
            <div className="space-y-2 text-sm">
              <Row k="Origem" v={lead.source} />
              <LinkRow k="Página de origem" href={lead.landing_page} />
              <LinkRow
                k="Pasta de documentos"
                href={typeof completo.tracking.pasta_drive === "string" ? completo.tracking.pasta_drive : null}
              />
              <Row k="Corretor" v={lead.broker_name} />
              <Row k="Atribuído em" v={lead.assigned_at ? dateTime(lead.assigned_at) : null} />
              <Row k="Primeiro contato" v={lead.first_contact_at ? dateTime(lead.first_contact_at) : null} />
              <Row k="Próxima ação" v={lead.next_action_at ? dateTime(lead.next_action_at) : null} />
              <Row k="Qualificado pela IA" v={lead.sdr_qualified_at ? dateTime(lead.sdr_qualified_at) : null} />
              <Row k="Notas" v={lead.notes} />
            </div>
            {/* `key` por versão do lead: o registro muda por baixo (roleta,
                realtime) e o formulário precisa refletir o que está no banco,
                sem um efeito copiando prop para estado. */}
            {/* `key` só pelo id: a chave antiga levava `updated_at` junto e o
                formulário se remontava a cada mudança do lead vinda do realtime
                da roleta — o corretor perdia no meio da frase o que estava
                digitando. Quem confere o que está no banco são as linhas acima,
                que continuam derivadas do registro. */}
            {/* Dados travados até o lápis (02/10/2026): campos abertos de cara
                eram editados sem querer por quem só queria ler. */}
            {writable && (editandoId === lead.id ? (
              <EditFields
                key={lead.id}
                lead={lead}
                onCancel={() => setEditandoId(null)}
                onSaved={() => {
                  setEditandoId(null);
                  onStageChanged?.();
                  onOpenChange(false);
                }}
              />
            ) : (
              <div className="border-t border-border pt-3">
                <Button size="sm" variant="outline" onClick={() => setEditandoId(lead.id)}>
                  <Pencil className="h-4 w-4" aria-hidden /> Editar dados
                </Button>
              </div>
            ))}
          </TabsContent>

          <TabsContent value="form" className="space-y-3">
            <RespostasDoSdrIa leadId={lead.id} />
            {Object.keys(threeCAnswers).length > 0 && <div className="space-y-2">
              <p className="text-xs font-medium">Informações coletadas pela 3C</p>
              {Object.entries(threeCAnswers).map(([key, value]) => <Row key={`3c-${key}`} k={key}
                v={value !== null && typeof value === "object" ? JSON.stringify(value) : String(value ?? "—")} />)}
            </div>}
            {Object.keys(answers).length === 0 ? (
              <p className="text-sm text-muted-foreground">Sem respostas de formulário.</p>
            ) : (
              <div className="space-y-2">
                {lead.form_name && <p className="text-xs text-muted-foreground">Formulário: <span className="font-medium">{lead.form_name}</span></p>}
                {Object.entries(answers).map(([key, value]) => <Row key={key} k={key} v={String(value)} />)}
              </div>
            )}
          </TabsContent>

          <TabsContent value="comments" className="space-y-3">
            <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
              {comments.map((comment) => (
                <div key={comment.id} className="rounded-xl border border-border bg-muted/40 p-2">
                  <p className="text-xs text-muted-foreground">
                    {comment.author_name} · {dateTime(comment.created_at)}
                  </p>
                  <p className="mt-0.5 whitespace-pre-wrap text-sm">{comment.body}</p>
                </div>
              ))}
              {comments.length === 0 && (
                <DetailFallback
                  pending={detailPending} error={detailError} onRetry={() => void reload()}
                  loading="Carregando os comentários…"
                  failed="não foi possível carregar os comentários deste lead"
                >
                  <p className="text-sm text-muted-foreground">Nenhum comentário ainda.</p>
                </DetailFallback>
              )}
            </div>
            {writable ? (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor={commentId}>Novo comentário</Label>
                  <div className="flex gap-2">
                    <Textarea
                      id={commentId} rows={2} value={newComment}
                      onChange={(event) => setNewComment(event.target.value)}
                      placeholder={`Comentar como ${actorName}…`}
                    />
                    <Button
                      size="icon" className="self-end" aria-label="Enviar comentário"
                      onClick={submitComment} disabled={!newComment.trim() || sendingComment}
                    >
                      <Send className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">
                  O comentário entra no histórico do lead junto com o log automático.
                </p>
              </>
            ) : (
              <p className="text-xs text-muted-foreground">
                Comentar é do corretor responsável, do gestor da equipe dele e do administrador.
              </p>
            )}
          </TabsContent>

          {/* `forceMount` + escondida: o rascunho da Agenda e dos Anexos fica
              ao trocar de aba para consultar (pedido de 06/10/2026). */}
          <TabsContent value="attachments" forceMount className="space-y-3 data-[state=inactive]:hidden">
            <input ref={fileRef} type="file" className="hidden" onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void upload(file);
              event.target.value = "";
            }} />
            {writable && (
              <div className="space-y-1.5">
                <Button variant="outline" onClick={() => fileRef.current?.click()} disabled={uploading}>
                  <Upload className="h-4 w-4" /> {uploading ? "Enviando…" : "Anexar arquivo"}
                </Button>
                {/* O teto é do bucket (0056) e de `rejectAttachment`: dizê-lo
                    antes evita o upload que o Storage recusa em inglês. */}
                <p className="text-xs text-muted-foreground">{ATTACHMENT_HINT}</p>
              </div>
            )}
            <div className="space-y-2">
              {attachments.map((attachment) => (
                <div key={attachment.id} className="flex items-center justify-between gap-2 rounded-xl border border-border bg-muted/40 p-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Paperclip className="h-4 w-4 shrink-0" aria-hidden />
                    <span className="truncate text-sm">{attachment.original_name}</span>
                  </div>
                  <Button
                    size="icon" variant="ghost" className="h-8 w-8 shrink-0"
                    aria-label={`Baixar ${attachment.original_name}`} onClick={() => download(attachment)}
                  >
                    <Download className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              {attachments.length === 0 && (
                <DetailFallback
                  pending={detailPending} error={detailError} onRetry={() => void reload()}
                  loading="Carregando os anexos…"
                  failed="não foi possível carregar os anexos deste lead"
                >
                  <p className="text-sm text-muted-foreground">
                    Sem anexos. O negócio pode ser criado assim; os documentos
                    obrigatórios são cobrados no envio ao gerente.
                  </p>
                </DetailFallback>
              )}
            </div>
          </TabsContent>

          <TabsContent value="history">
            <div className="max-h-96 space-y-2 overflow-y-auto">
              {timeline.map((entry) => (
                <div
                  key={entry.id}
                  className={cn(
                    "flex items-start gap-3 rounded-xl border p-2",
                    entry.manual ? "border-primary/30 bg-primary/5" : "border-border",
                  )}
                >
                  <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", entry.manual ? "bg-primary" : "bg-muted-foreground/50")} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs text-muted-foreground">
                      {dateTime(entry.at)}
                      {entry.author ? ` · ${entry.author}` : ""}
                      {entry.manual ? " · comentário" : ""}
                    </p>
                    <p className="whitespace-pre-wrap text-sm">{entry.text}</p>
                  </div>
                </div>
              ))}
              {/* "Sem histórico" só quando o banco respondeu: falha de rede,
                  recusa da RLS e consulta ainda correndo diziam a mesma frase de
                  um lead recém-criado. Num lead com linha do tempo longa o
                  corretor lia "Sem histórico" antes de ela aparecer. */}
              {timeline.length === 0 && (
                <DetailFallback
                  pending={detailPending} error={detailError} onRetry={() => void reload()}
                  loading="Carregando o histórico…"
                  failed="não foi possível carregar o histórico deste lead"
                >
                  <p className="text-sm text-muted-foreground">Sem histórico.</p>
                </DetailFallback>
              )}
            </div>
          </TabsContent>

          <TabsContent value="agenda" forceMount className="space-y-4 data-[state=inactive]:hidden">
            <TaskPanel refType="lead" refId={lead.id} defaultAssignee={lead.assigned_to ?? null} />
            <div className="border-t border-border pt-3">
              <VisitPanel leadId={lead.id} brokerId={lead.assigned_to ?? null} />
            </div>
          </TabsContent>

          <TabsContent value="tracking" className="space-y-2 text-sm">
            {tracking.length === 0 ? (
              <p className="text-sm text-muted-foreground">Sem dados de rastreio.</p>
            ) : (
              tracking.map((field) => <Row key={field.label} k={field.label} v={field.value} />)
            )}
          </TabsContent>
        </Tabs>
      </DialogContent>

      {askNextAction && (
        <NextActionDialog
          lead={lead}
          onClose={() => { limparRetornoPendente(); setAskNextAction(false); }}
          onSaved={() => { setPegoAgora(lead.id); onStageChanged?.(); }}
        />
      )}

      {closing && (
        <CloseLeadDialog
          lead={lead}
          onClose={() => setClosing(false)}
          onClosed={() => { onStageChanged?.(); onOpenChange(false); }}
        />
      )}

      {vinculando && (
        <VincularNegocioDialog
          lead={lead}
          onClose={() => setVinculando(false)}
          onVinculado={() => { onStageChanged?.(); onOpenChange(false); }}
        />
      )}

      {repassando && (
        <ReassignLeadDialog
          lead={lead}
          brokers={brokersQuery.data ?? []}
          onClose={() => setRepassando(false)}
        />
      )}

      {reativando && (
        <ReassignLeadDialog
          reativar
          lead={lead}
          brokers={brokersQuery.data ?? []}
          onClose={() => setReativando(false)}
        />
      )}

      {pegarAberto && (
        <NextActionDialog
          pegar
          lead={lead}
          onClose={() => setPegarAberto(false)}
          onSaved={() => onStageChanged?.()}
        />
      )}

      {whatsappAberto && (
        <WhatsAppDialog lead={lead} onClose={() => setWhatsappAberto(false)} onSent={() => void contactClick()} />
      )}
      {anuncioAberto && lead.ad_id && (
        <AnuncioDialog adId={lead.ad_id} titulo={lead.campaign_name} onClose={() => setAnuncioAberto(false)} />
      )}
      <TemperaturaPopup
        lead={perguntarTemperatura && open ? { id: lead.id, nome: lead.name } : null}
        onResolvido={() => { setPerguntarTemperatura(false); onStageChanged?.(); }}
      />
    </Dialog>
  );
}

/**
 * Caminho enxuto até a conversão. O lead enxerga nomes humanos; valores do
 * enum e controles de cadastro continuam escondidos na camada de dados.
 */
function LeadRoadmap({
  current, onMove,
}: {
  current: LeadFunnelStage;
  onMove: (stage: LeadFunnelStage) => Promise<void>;
}) {
  const currentIndex = LEAD_ROADMAP.findIndex((step) => step.key === current);
  const awaitingReply = current === "no_response";
  const labelOf = (key: LeadFunnelStage) => FUNNEL_STAGES.find((item) => item.key === key)?.label ?? key;
  // Aguardando retorno não tem posição na barra: o corretor toca na etapa em
  // que a conversa voltou, em vez de o "Avançar" chutar uma.
  const next = currentIndex >= 0 ? LEAD_ROADMAP[currentIndex + 1] : undefined;

  return (
    <section className="space-y-2" aria-labelledby="lead-roadmap-title">
      <h3 id="lead-roadmap-title" className="sr-only">Caminho até a conversão</h3>

      {/* Modelo A (09/12/2026): as 7 caixas com texto viraram 7 segmentos.
          Cada segmento continua sendo um botão que leva àquela etapa. */}
      <ol className="flex gap-1">
        {LEAD_ROADMAP.map((step, index) => {
          const active = step.key === current;
          const done = currentIndex >= 0 && index < currentIndex;
          const label = labelOf(step.key);
          return (
            <li key={step.key} className="flex-1">
              <button
                type="button"
                onClick={() => void onMove(step.key)}
                aria-current={active ? "step" : undefined}
                title={`${index + 1}. ${label}`}
                className="group flex h-6 w-full items-center rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className={cn(
                  "h-2 w-full rounded-full transition-colors",
                  done || active ? "bg-success" : "bg-muted group-hover:bg-primary/40",
                )} />
                <span className="sr-only">{index + 1}. {label}</span>
              </button>
            </li>
          );
        })}
      </ol>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold" aria-live="polite">
          {awaitingReply ? (
            <span className="inline-flex items-center gap-1.5 text-warning">
              <AlertTriangle className="h-4 w-4" aria-hidden /> Aguardando retorno
            </span>
          ) : currentIndex >= 0 ? (
            <>
              <span className="tabular-nums text-muted-foreground">{currentIndex + 1}/{LEAD_ROADMAP.length}</span>
              {" · "}{labelOf(current)}
            </>
          ) : labelOf(current)}
        </p>
        <div className="flex items-center gap-1.5">
          {!awaitingReply && (
            <Button
              size="sm" variant="ghost"
              className="h-8 text-xs text-warning hover:text-warning"
              title="Não conseguiu falar? Marque sem perder o caminho comercial."
              onClick={() => void onMove("no_response")}
            >
              Aguardando retorno
            </Button>
          )}
          {next && (
            <Button size="sm" variant="outline" className="h-8" onClick={() => void onMove(next.key)}>
              Avançar <ArrowRight className="h-4 w-4" aria-hidden />
              <span className="sr-only">para {labelOf(next.key)}</span>
            </Button>
          )}
        </div>
      </div>
      {awaitingReply && (
        <p className="text-xs text-muted-foreground">Quando o cliente responder, toque na etapa em que a conversa está.</p>
      )}
    </section>
  );
}

/**
 * Carregando → erro → vazio, nesta ordem, nas três listas do detalhe.
 *
 * As três chegam vazias enquanto o banco responde, e a tela afirmava o contrário
 * do que sabia: "Sem histórico.", "Nenhum comentário ainda." e "Sem anexos"
 * apareciam antes de qualquer resposta. Só a frase de vazio é o fim da linha.
 */
function DetailFallback({
  pending, error, onRetry, loading, failed, children,
}: {
  pending: boolean;
  error: unknown;
  onRetry: () => void;
  loading: string;
  failed: string;
  children: ReactNode;
}) {
  if (pending) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {loading}
      </p>
    );
  }
  if (error) {
    return (
      <p className="flex flex-wrap items-center gap-2 text-sm text-destructive">
        <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
        {describeError(error, failed)}
        <Button variant="outline" size="sm" className="h-7" onClick={onRetry}>
          Tentar de novo
        </Button>
      </p>
    );
  }
  return <>{children}</>;
}

/**
 * Edição direta dos dados do lead. Cada campo tem `<label htmlFor>` ligado a um
 * `id` de `useId` — o `<Label>` solto de antes não apontava para nada e o leitor
 * de tela anunciava quatro campos sem nome (X04).
 */
function EditFields({ lead, onSaved, onCancel }: { lead: LeadRecord; onSaved?: () => void; onCancel?: () => void }) {
  const fieldId = useId();
  const [values, setValues] = useState<Record<EditableField, string>>(() => ({
    full_name: lead.full_name ?? "",
    phone: lead.phone ?? "",
    email: lead.email ?? "",
    document: lead.document ?? "",
  }));
  // A próxima ação sai do mesmo formulário: até aqui só uma tarefa com data na
  // aba Agenda a preenchia, e é ela que faz o lead atrasar e travar o check-in
  // do corretor em 20 atrasados. Sem campo direto, quem não criava tarefa nunca
  // era barrado — o bloqueio era opcional na prática.
  const [nextAction, setNextAction] = useState(() =>
    lead.next_action_at ? toDateTimeInput(new Date(lead.next_action_at)) : "",
  );
  // Enquanto o corretor não mexe no campo, ele é ESPELHO do banco — e o Salvar
  // não manda `next_action_at` nenhum. A aba Agenda vive no mesmo modal e o
  // gatilho `tasks_sync_lead_deadline` reescreve `leads.next_action_at` com o
  // `min(due_at)` das tarefas abertas: sem isto, abrir Dados → criar tarefa na
  // Agenda → voltar e corrigir o telefone mandava de volta a data velha e
  // desfazia a tarefa em silêncio, com um toast dizendo "Dados salvos". É a
  // data que decide `overdue_lead_count` e o bloqueio dos 20.
  const [nextActionTouched, setNextActionTouched] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (nextActionTouched) return;
    setNextAction(lead.next_action_at ? toDateTimeInput(new Date(lead.next_action_at)) : "");
  }, [lead.next_action_at, nextActionTouched]);

  // `leads_keep_next_action` (0074) recusa limpar o prazo de um lead em
  // atendimento: é essa data que sustenta o bloqueio dos 20 atrasados. A tela
  // não pode oferecer o que o banco recusa — então o campo vira obrigatório
  // enquanto o lead estiver em operação, e o Salvar diz por quê.
  const emOperacao = ["assigned", "attending", "in_progress"].includes(lead.status);
  const exigePrazo = emOperacao && Boolean(lead.next_action_at);
  // Só é "apagou o prazo" quando o corretor apagou de fato. Campo espelhando um
  // banco que acabou de ganhar a data (logo depois de "Atender") não é erro dele
  // e não pode travar o Salvar.
  const semPrazo = exigePrazo && nextActionTouched && !nextAction;

  const save = async () => {
    if (semPrazo) return;
    setSaving(true);
    try {
      const quando = nextAction ? new Date(nextAction) : null;
      const valida = quando && !Number.isNaN(quando.getTime());
      const patch: LeadPatch = {
        full_name: values.full_name.trim() || undefined,
        phone: values.phone.trim() || null,
        email: values.email.trim() || null,
        document: values.document.trim() || null,
      };
      // Campo intocado não entra no PATCH: o valor de verdade é o do banco, que
      // a Agenda pode ter mudado desde que o formulário montou. Tocado e vazio
      // num lead que ainda pode ficar sem prazo continua limpando; num lead em
      // operação o campo nunca chega vazio até aqui.
      if (nextActionTouched) {
        if (valida) patch.next_action_at = (quando as Date).toISOString();
        else if (!exigePrazo) patch.next_action_at = null;
      }
      await updateLead(lead.id, patch);
      toast.success("Lead atualizado");
      onSaved?.();
    } catch (err) {
      toast.error("Não foi possível salvar o lead", {
        description: describeError(err, "tente de novo"),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3 border-t border-border pt-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {EDIT_FIELDS.map((field) => (
          <div key={field.key} className="space-y-1.5">
            <Label htmlFor={`${fieldId}-${field.key}`}>{field.label}</Label>
            <Input
              id={`${fieldId}-${field.key}`}
              type={field.type || "text"}
              value={values[field.key]}
              onChange={(event) => setValues((prev) => ({ ...prev, [field.key]: event.target.value }))}
            />
          </div>
        ))}
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor={`${fieldId}-next-action`}>Próxima ação</Label>
          <Input
            id={`${fieldId}-next-action`}
            type="datetime-local"
            value={nextAction}
            onChange={(event) => { setNextActionTouched(true); setNextAction(event.target.value); }}
            aria-describedby={`${fieldId}-next-action-hint`}
            aria-invalid={semPrazo || undefined}
            required={exigePrazo}
          />
          <p
            id={`${fieldId}-next-action-hint`}
            className={semPrazo ? "text-xs text-destructive" : "text-xs text-muted-foreground"}
          >
            {semPrazo
              ? "Lead em atendimento não fica sem próxima ação. Marque uma data ou use “Encerrar”, com motivo, para tirá-lo da operação."
              : nextAction
                ? "Passou da hora, o lead conta como atrasado — 20 atrasados travam seu check-in."
                : "Sem próxima ação este lead nunca aparece como atrasado, e ninguém é cobrado por ele."}
          </p>
        </div>
      </div>
      <div className="flex gap-2">
        <Button size="sm" onClick={save} disabled={saving || semPrazo}>
          <Save className="h-4 w-4" /> {saving ? "Salvando…" : "Salvar"}
        </Button>
        {onCancel && (
          <Button size="sm" variant="outline" onClick={onCancel} disabled={saving}>Cancelar</Button>
        )}
      </div>
    </div>
  );
}

/** Link só para http(s): o endereço vem do site, e `javascript:` não pode virar clique. */
function LinkRow({ k, href }: { k: string; href?: string | null }) {
  if (!href || !/^https?:\/\//i.test(href)) return null;
  return (
    <div className="flex flex-col gap-0.5 text-sm sm:flex-row sm:gap-2">
      <span className="text-muted-foreground sm:min-w-[150px]">{k}:</span>
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="min-w-0 flex-1 break-all text-primary underline-offset-2 hover:underline"
      >
        {href}
      </a>
    </div>
  );
}

function Row({ k, v }: { k: string; v?: string | null }) {
  if (!v) return null;
  return (
    <div className="flex flex-col gap-0.5 text-sm sm:flex-row sm:gap-2">
      <span className="capitalize text-muted-foreground sm:min-w-[150px]">{k.replace(/_/g, " ")}:</span>
      <span className="min-w-0 flex-1 break-words">{v}</span>
    </div>
  );
}
