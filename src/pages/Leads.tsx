import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AlertTriangle, BarChart3, HandMetal, Inbox, Plus, Timer, Upload, Users, Zap } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { EmptyState, LoadingState, PageHeader, SectionCard } from "@/components/shared";
import { ListaDeLigacaoButton } from "@/components/leads/ListaDeLigacaoButton";
import { toast } from "@/components/ui/sonner";
import { num } from "@/lib/format";
import { describeError } from "@/lib/supabaseError";
import { useAuth, type AppRole } from "@/contexts/AuthContext";
import LeadDetailModal from "@/components/LeadDetailModal";
import { LeadsCheckinCard } from "@/components/checkin/LeadsCheckinCard";
import { FilaEmFormacao } from "@/components/checkin/FilaEmFormacao";
import LeadFunnel from "@/components/LeadFunnel";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  LeadDialogs, LeadFilters, LeadsIndicadores, LeadsTable, OverdueLeadsCard, RouletteHealthCard,
  SourcePerformanceCard,
  emptyLeadFilters, hasActiveFilter, leadMetrics, leadsDoCorretor, matchesFilters, noLeadDialogs, podeVerPorCorretor,
  useAssignableBrokers, useAutomationSettings, useDebounced, useDistributionGroups, useGroupQueues,
  useInvalidateLeads, useLeadSources,
  useLeads, useLeadsRealtime, useNowTicker, useWhatsappTemplates,
  type LeadDialogState, type LeadPermissions, type LeadRowActions,
} from "@/components/leads";
import { ResumoTemperaturaCard } from "@/components/leads/ResumoTemperaturaCard";
import {
  canWriteLead, distributeQueuedLead, getLeadById, isLeadOverdue, isLeadUnattended, LEADS_PAGE_SIZE, OPEN_LEAD_STATUSES,
  type LeadRecord,
} from "@/integrations/supabase/leads";

/**
 * Papéis que a policy `leads_insert` aceita. É a lista do banco, não uma
 * escolha da tela: quem não está aqui recebe 42501 ao gravar, então o botão de
 * "Novo lead" e o de importação não aparecem para ele. O SDR entra porque a
 * policy o aceita — é ele quem cadastra o lead que a IA qualificou.
 */
const LEAD_INSERT_ROLES: AppRole[] = ["admin", "director", "manager", "marketing", "sdr"];

/**
 * Leads — a lista da operação.
 *
 * A tela é composição: cada bloco vive em `@/components/leads` e carrega o que
 * precisa por `useQuery`. Aqui ficam só o estado de filtro, qual diálogo está
 * aberto e as ações que mexem na lista inteira.
 *
 * Quem pode o quê sai de `can()` (a matriz de `role_permissions`, a mesma que o
 * banco lê) e de `canWriteLead` — nunca de uma lista fixa de papéis dentro do
 * componente. Era `GESTOR_ROLES.includes(role)`: o sócio ganhava Editar e
 * Converter em leads que não são dele e descobria a recusa depois do clique, o
 * marketing aparecia na lista sem ter `menu.leads`, e desligar "Realocar leads"
 * na matriz não tirava o botão da tela.
 */
type AbaLeads = "dia" | "funil" | "lista" | "gestao";

export default function Leads() {
  const { user, roles, previewRole, isAdmin, can, profile } = useAuth();
  const profileId = user?.id || null;

  // Pré-visualizar papel precisa mudar esta tela como muda o menu: sem isto o
  // admin em preview "broker" continuava com os três botões de gestor.
  const effectiveRoles = useMemo<AppRole[]>(
    () => (previewRole ? [previewRole] : roles),
    [previewRole, roles],
  );
  const canInsertLead = isAdmin || effectiveRoles.some((role) => LEAD_INSERT_ROLES.includes(role));
  // 0345: o corretor sem papel de gestão cadastra lead para si (fora da roleta).
  const criaLeadProprio = !canInsertLead && effectiveRoles.includes("broker");
  const canManageReassign = can("leads.reassign");
  const canPassOwnLead = effectiveRoles.includes("broker");
  const canReassign = canManageReassign || canPassOwnLead;
  const canViewQueue = can("leads.view_queue");
  const canDelete = can("leads.delete");
  // O filtro por corretor é da gestão inteira, não de quem realoca: o gerente
  // sem `leads.reassign` ficava sem ver um corretor por vez (02/10/2026).
  const verPorCorretor = podeVerPorCorretor(effectiveRoles, isAdmin);

  const [filters, setFilters] = useState(emptyLeadFilters);
  // A busca vai ao BANCO: a lista trunca em `LEADS_PAGE_SIZE` e filtrar no
  // cliente deixava o lead antigo inalcançável por qualquer termo. O atraso
  // evita uma consulta por tecla.
  const buscaNoBanco = useDebounced(filters.search);

  const leadsQuery = useLeads(buscaNoBanco);
  // Duas leituras de propósito. `leadsQuery` é o RECORTE da busca e alimenta só
  // a tabela; os cards acima dela (régua de KPIs, atrasados, saúde da roleta,
  // "sem atendimento") são o panorama e não podem mudar porque alguém digitou
  // três letras no campo que fica dentro do card de baixo — o corretor com 20
  // atrasados via "Tudo em dia · nada aqui bloqueia o seu check-in" ao buscar um
  // termo sem correspondência. Sem busca, `useLeads("")` é a MESMA entrada de
  // cache de `leadsQuery`: custo zero no caso comum.
  const baseQuery = useLeads("");
  const sourcesQuery = useLeadSources();
  const brokersQuery = useAssignableBrokers(canReassign || verPorCorretor);
  const groupsQuery = useDistributionGroups();
  const settingsQuery = useAutomationSettings();
  const templatesQuery = useWhatsappTemplates();
  const queuesQuery = useGroupQueues(canViewQueue);
  const invalidateLeads = useInvalidateLeads();
  useLeadsRealtime();

  const leads = useMemo(() => leadsQuery.data ?? [], [leadsQuery.data]);
  /** Panorama: a base inteira, sem o recorte da busca. */
  const base = useMemo(() => baseQuery.data ?? [], [baseQuery.data]);
  const sources = useMemo(() => sourcesQuery.data ?? [], [sourcesQuery.data]);

  // Relógio lento: métricas e "atrasado" andam de 30 em 30 s. O cronômetro da
  // trava tem o próprio tique de 1 s dentro da linha (`AttendCountdown`): com o
  // relógio aqui, 1 lead em trava refazia as 1.000 linhas a cada segundo.
  const now = useNowTicker(false);

  const [showSources, setShowSources] = useState(false);
  const [detailLeadId, setDetailLeadId] = useState<string | null>(null);
  // Lead aberto por link que não está nas listas (passou do teto de `LEADS_PAGE_SIZE`).
  const [leadDoLink, setLeadDoLink] = useState<LeadRecord | null>(null);
  const [dialogs, setDialogs] = useState<LeadDialogState>(noLeadDialogs);
  const openDialog = useCallback(
    (patch: Partial<LeadDialogState>) => setDialogs((prev) => ({ ...prev, ...patch })),
    [],
  );

  const [searchParams, setSearchParams] = useSearchParams();
  const focusLeadId = searchParams.get("lead");
  // Aba na URL; sem ela, o funil (kanban em evidência, pedido de 17/11/2026).
  const pedida = searchParams.get("aba");
  const aba: AbaLeads = pedida === "dia" || pedida === "funil" || pedida === "lista" || (pedida === "gestao" && canViewQueue)
    ? pedida
    : "funil";
  const trocarAba = (nova: AbaLeads) =>
    setSearchParams((atual) => {
      const proximo = new URLSearchParams(atual);
      proximo.set("aba", nova);
      return proximo;
    }, { replace: true });

  // Falha nas cargas auxiliares deixava filtros e selects vazios em silêncio.
  // Um aviso discreto avisa sem bloquear a lista, que é o que importa aqui.
  const auxErrors = [
    sourcesQuery.error ? "origens" : null,
    (canReassign || verPorCorretor) && brokersQuery.error ? "corretores" : null,
    groupsQuery.error ? "grupos de distribuição" : null,
    templatesQuery.error ? "templates de WhatsApp" : null,
  ].filter((item): item is string => Boolean(item));

  const filtered = useMemo(() => leads.filter((lead) => matchesFilters(lead, filters)), [leads, filters]);

  // A busca no banco chega depois do atraso da digitação, e `placeholderData`
  // segura a lista do termo ANTERIOR nesse meio tempo: sem esta espera a tela
  // dizia "0 de 74 leads · Nenhum lead com esses filtros" — um veredito sobre
  // uma consulta que ainda não respondeu — e oferecia "Limpar filtros" como
  // saída, justo no caso em que a busca no banco existe para servir (o lead
  // fora das linhas já carregadas).
  const buscaEmVoo = Boolean(filters.search.trim())
    && (filters.search.trim() !== buscaNoBanco.trim() || leadsQuery.isFetching);
  // Região viva no lugar de toast: o resultado da busca só existia como número
  // no cabeçalho e como tabela trocada, nada disso anunciado. Frase vazia sem
  // busca ativa, para o tique de 1s e o realtime não virarem tagarelice.
  const anuncioBusca = !filters.search.trim() || buscaEmVoo
    ? ""
    : filtered.length === 0
      ? "Nenhum lead encontrado para esta busca"
      : filtered.length === 1
        ? "1 lead encontrado"
        : `${num(filtered.length)} leads encontrados`;
  // Gerente e diretor olham um corretor por vez (02/10/2026): o mesmo filtro da
  // lista recorta os indicadores, para os números falarem do mesmo corretor.
  const doCorretor = useMemo(() => leadsDoCorretor(base, filters.broker), [base, filters.broker]);
  // Para o corretor: o que está esperando o "Atender" dele, no topo da tela.
  const paraAtender = useMemo(
    () => (canManageReassign ? [] : base.filter((lead) => lead.assigned_to === profileId && lead.status === "assigned")),
    [base, canManageReassign, profileId],
  );
  const metrics = useMemo(() => leadMetrics(doCorretor, now, profileId), [doCorretor, now, profileId]);
  const overdueLeads = useMemo(() => doCorretor.filter((lead) => isLeadOverdue(lead, now)), [doCorretor, now]);
  const queuedLeads = useMemo(() => base.filter((lead) => lead.status === "queued"), [base]);
  const maxRounds = settingsQuery.data?.roulette_max_rounds ?? 0;
  // A bandeja é do gestor, mas o número precisa aparecer no cabeçalho: um lead
  // fora da roleta não volta sozinho, e ninguém abre um card por hábito.
  const semAtendimento = useMemo(
    () => base.filter((lead) => isLeadUnattended(lead, maxRounds)).length,
    [base, maxRounds],
  );

  const permissions = useMemo<LeadPermissions>(() => ({
    canWrite: (lead) => canWriteLead(lead, {
      profileId, isAdmin, managesTeam: canManageReassign, canViewQueue,
    }),
    canReassign: (lead) => OPEN_LEAD_STATUSES.includes(lead.status)
      && (canManageReassign || (canPassOwnLead && lead.assigned_to === profileId)),
    canDelete,
  }), [profileId, isAdmin, canManageReassign, canPassOwnLead, canViewQueue, canDelete]);

  // A notificação de lead atribuído aponta para o lead: `notify_lead_assigned`
  // grava `/leads/<id>` (rota inexistente) e o sino normaliza para
  // `/leads?lead=<id>`. O parâmetro é instrução de navegação, não estado da
  // tela: consumir na hora evita reabrir o modal que o corretor fechou a cada
  // recarga do realtime, e deixa a mesma notificação funcionar de novo depois.
  useEffect(() => {
    if (!focusLeadId || leadsQuery.isPending) return;
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("lead");
      return next;
    }, { replace: true });
    if (base.some((lead) => lead.id === focusLeadId) || leads.some((lead) => lead.id === focusLeadId)) {
      setDetailLeadId(focusLeadId);
      return;
    }
    // Fora das listas não quer dizer fora do alcance (04/11/2026): a lista para
    // em `LEADS_PAGE_SIZE`, e a gerente com equipe grande não abria o lead da
    // visita da 3C. Busca o próprio lead; a RLS decide se ela o vê.
    void getLeadById(focusLeadId).then((lead) => {
      if (lead) {
        setLeadDoLink(lead);
        setDetailLeadId(lead.id);
      } else {
        toast("Você não tem acesso a este lead", {
          description: "Ele está com um corretor fora da sua equipe, voltou para a fila ou foi encerrado antes do recomeço de outubro.",
        });
      }
    }, () => toast("Não foi possível abrir o lead", { description: "Tente de novo em instantes." }));
  }, [focusLeadId, leadsQuery.isPending, leads, base, setSearchParams]);

  /**
   * Aviso de lead que saiu da mão do corretor com a tela aberta.
   *
   * O cronômetro chegava a 00:00 e a linha mudava sozinha quando o cron passava
   * — sem nada dizer que o lead tinha voltado para a fila. Quem estava em outra
   * aba do sistema perdia o lead em silêncio.
   *
   * O mapa começa vazio: numa primeira carga ninguém é avisado de nada. "Sair
   * da minha mão" é deixar de estar comigo (`assigned_to`), não mudar de
   * status: atender move para `attending` e o lead continua sendo meu.
   */
  //
  // Roda sobre `base`, e não sobre o recorte da busca: digitar um termo encolhe
  // `leads` e cada lead meu que sai do recorte pareceria ter saído da minha mão
  // — um toast vermelho por lead, sem nada ter acontecido no banco.
  const meusNaTrava = useRef(new Map<string, string>());
  useEffect(() => {
    if (!profileId) return;
    const atuais = new Map(
      base
        .filter((lead) => lead.status === "assigned" && lead.assigned_to === profileId)
        .map((lead) => [lead.id, lead.name] as const),
    );
    const saiu: string[] = [];
    for (const [id, nome] of meusNaTrava.current) {
      if (atuais.has(id)) continue;
      const agora = base.find((lead) => lead.id === id);
      if (agora && agora.assigned_to === profileId) continue;
      saiu.push(nome);
    }
    meusNaTrava.current = atuais;
    if (saiu.length === 0) return;
    // Um aviso só: o cron solta vários leads na mesma passada, e um toast por
    // lead empilhava a tela.
    const nomes = saiu.length <= 3
      ? saiu.join(", ")
      : `${saiu.slice(0, 3).join(", ")} e mais ${num(saiu.length - 3)}`;
    toast.error(saiu.length === 1 ? "Lead fora da sua mão" : `${num(saiu.length)} leads fora da sua mão`, {
      description: `${nomes}: o prazo de atendimento venceu ou houve realocação.`,
    });
  }, [base, profileId]);

  // Deriva da lista para o modal acompanhar o realtime em vez de congelar uma
  // cópia. As duas listas, porque o modal abre pela tabela (recorte da busca) e
  // pelos cards de panorama: procurar só numa delas deixava o clique no card de
  // atrasados sem efeito enquanto houvesse busca ativa.
  const detailLead = useMemo(
    () => leads.find((lead) => lead.id === detailLeadId)
      ?? base.find((lead) => lead.id === detailLeadId)
      ?? (leadDoLink?.id === detailLeadId ? leadDoLink : null),
    [leads, base, detailLeadId, leadDoLink],
  );

  // "Pegar lead" (05/10/2026): pergunta antes quando vai retornar o contato;
  // ao confirmar, `claim_lead` trava o lead com o corretor, evolui para
  // "conversa iniciada" e cria a atividade. Depois abre o card com as ações.
  const attend = async (lead: LeadRecord) => {
    openDialog({ pegar: lead });
  };
  const pegou = async (lead: LeadRecord) => {
    await invalidateLeads();
    // Lead aberto pelo link é uma cópia guardada: sem reler, a ficha seguia
    // "aguardando" e oferecia "Pegar lead" de novo.
    if (leadDoLink?.id === lead.id) setLeadDoLink(await getLeadById(lead.id).catch(() => leadDoLink));
    setDetailLeadId(lead.id);
  };

  /**
   * "Distribuir" um lead parado na fila.
   *
   * A RPC não escolhe corretor — empurra para a roleta e devolve quem era o
   * primeiro da fila. É por isso que o retorno é conferido: fingir sucesso com
   * o lead ainda parado é o defeito que este botão existe para acabar.
   *
   * As causas de recusa vêm do banco com o próprio texto (`P0001`, repassado
   * por `describeError`): distribuição pausada em Admin, lead sem grupo, lead
   * que já saiu da fila. A tela dizia uma frase só — "ninguém com check-in
   * aberto" — e mandava o gestor procurar ponto quando a roleta estava pausada.
   * Depois da 0056, `null` significa uma coisa só: a fila está vazia agora.
   */
  const [distributingId, setDistributingId] = useState<string | null>(null);
  const distribute = async (lead: LeadRecord) => {
    setDistributingId(lead.id);
    try {
      const alvo = await distributeQueuedLead(lead.id);
      if (alvo) {
        toast.success("Lead distribuído", { description: `${lead.name} foi para o primeiro da fila.` });
      } else {
        // Resposta válida do banco, não falha: aviso sem o som de erro.
        toast.warning("Ninguém para receber agora", {
          description: "A fila do grupo está vazia: ninguém com check-in aberto dentro do horário de distribuição, ou todos bloqueados por leads atrasados. O lead continua esperando.",
        });
      }
    } catch (err) {
      toast.error("Não foi possível distribuir o lead", {
        description: describeError(err, "o lead pode já ter saído da fila"),
      });
    } finally {
      setDistributingId(null);
    }
    await invalidateLeads();
    void queuesQuery.refetch();
  };

  // A linha da tabela é memoizada: `actions` precisa manter a identidade entre
  // renders, senão as 1.000 linhas são refeitas a cada tique e evento realtime.
  // `attend` é recriada a cada render (usa `invalidateLeads`), então entra por ref.
  const attendRef = useRef(attend);
  useEffect(() => { attendRef.current = attend; });
  const actions = useMemo<LeadRowActions>(() => ({
    onOpen: (lead) => setDetailLeadId(lead.id),
    onAttend: (lead) => { void attendRef.current(lead); },
    onEdit: (lead) => openDialog({ form: { open: true, lead } }),
    onReassign: (lead) => openDialog({ reassign: lead }),
    onConvert: (lead) => openDialog({ convert: lead }),
    onWhatsApp: (lead) => openDialog({ whatsapp: lead }),
    onEmail: (lead) => openDialog({ email: lead }),
    onCloseLead: (lead) => openDialog({ close: lead }),
    onDelete: (lead) => openDialog({ remove: lead }),
  }), [openDialog]);

  // A lista busca no máximo `LEADS_PAGE_SIZE` linhas. Bateu no teto, há mais
  // leads no banco do que na tela — e filtrar aqui filtraria só o que veio. Vale
  // para as duas leituras: o panorama continua truncado mesmo quando a busca
  // devolve poucas linhas, e é aí que o aviso é mais útil.
  const truncated = base.length >= LEADS_PAGE_SIZE || leads.length >= LEADS_PAGE_SIZE;

  return (
    // Visual colorido (02/12/2026): painéis, colunas do funil e controles com relevo.
    <div className="visual-colorido space-y-5">
      <p aria-live="polite" className="sr-only">{anuncioBusca}</p>
      <PageHeader
        title="Leads"
        eyebrow="Operação"
        icon={Zap}
        description={
          leadsQuery.isPending
            ? "A roleta distribui os leads entre quem está com check-in aberto."
            : buscaEmVoo
              ? "Procurando no banco…"
              : `${num(filtered.length)} de ${num(metrics.total)} leads · a roleta distribui entre quem está com check-in aberto.`
              + (canViewQueue && semAtendimento > 0
                ? ` ${num(semAtendimento)} sem atendimento depois de ${num(maxRounds)} voltas.`
                : "")
        }
        actions={
          <>
            <ListaDeLigacaoButton />
            <Button variant="outline" size="sm" asChild>
              <Link to="/leads/roleta"><Timer className="h-4 w-4" aria-hidden /> Roleta por corretor</Link>
            </Button>
            <Button variant="outline" size="sm" onClick={() => setShowSources((open) => !open)}>
              <BarChart3 className="h-4 w-4" /> {showSources ? "Ocultar origens" : "Origens"}
            </Button>
            {criaLeadProprio && (
              <Button size="sm" onClick={() => openDialog({ form: { open: true, lead: null } })}>
                <Plus className="h-4 w-4" /> Novo lead
              </Button>
            )}
            {canInsertLead && (
              <>
                <Button variant="outline" size="sm" onClick={() => openDialog({ import: true })}>
                  <Upload className="h-4 w-4" /> Importar planilha
                </Button>
                <Button size="sm" onClick={() => openDialog({ form: { open: true, lead: null } })}>
                  <Plus className="h-4 w-4" /> Novo lead
                </Button>
              </>
            )}
          </>
        }
      />

      {auxErrors.length > 0 && (
        <p className="flex items-start gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-warning">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span>Parte dos filtros não carregou ({auxErrors.join(", ")}). A lista de leads continua correta.</span>
        </p>
      )}

      {/* Tela única de leads (17/11/2026): o que era Leads, Pipeline → Leads e o
          aviso do check-in agora vive aqui, em abas. A aba fica na URL
          (`?aba=dia|funil|lista|gestao`) para o Pipeline e o Check-in abrirem
          direto na certa. */}
      <Tabs value={aba} onValueChange={(v) => trocarAba(v as AbaLeads)} className="space-y-5">
        <TabsList>
          <TabsTrigger value="funil">Funil</TabsTrigger>
          <TabsTrigger value="dia">Meu dia</TabsTrigger>
          <TabsTrigger value="lista">Lista</TabsTrigger>
          {canViewQueue && <TabsTrigger value="gestao">Gestão</TabsTrigger>}
        </TabsList>

        <TabsContent value="funil" className="mt-0">
          <LeadFunnel actorName={profile?.name || "Você"} onConvert={(lead) => openDialog({ convert: lead })} />
        </TabsContent>

        {aba !== "funil" && (
          <>
          {leadsQuery.error || baseQuery.error ? (
            <EmptyState
              icon={AlertTriangle}
              tone="danger"
              title="Não consegui carregar os leads"
              description={describeError(leadsQuery.error ?? baseQuery.error, "a lista não respondeu; verifique a conexão e tente de novo")}
              action={
                <Button onClick={() => { void leadsQuery.refetch(); void baseQuery.refetch(); }}>
                  Tentar de novo
                </Button>
              }
            />
          ) : leadsQuery.isPending || baseQuery.isPending ? (
            <>
              <LoadingState variant="kpi" rows={5} label="Carregando indicadores de leads…" />
              <LoadingState variant="table" rows={6} label="Carregando a lista de leads…" />
            </>
          ) : (
            <>
              <TabsContent value="dia" className="mt-0 space-y-5">
                <LeadsCheckinCard />
                <FilaEmFormacao />
              {!canManageReassign && (
                <SectionCard
                  recolhivel
                  title={`Para atender agora (${num(paraAtender.length)})`}
                  description={paraAtender.length > 0
                    ? "Leads que caíram para você. Clique em Pegar lead antes de o prazo acabar."
                    : "Nenhum lead esperando você agora. Mantenha o check-in ativo para receber."}
                  icon={HandMetal}
                  flush={paraAtender.length > 0}
                >
                  {paraAtender.length > 0 && (
                    <ul className="divide-y divide-border">
                      {paraAtender.map((lead) => (
                        <li key={lead.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                          <button type="button" className="min-w-0 text-left" onClick={() => actions.onOpen(lead)}>
                            <p className="truncate font-semibold">{lead.name}</p>
                            <p className="truncate text-xs text-muted-foreground">{lead.campaign_name || lead.phone || "Sem campanha"}</p>
                          </button>
                          <Button size="sm" variant="success" className="gap-1" onClick={() => actions.onAttend(lead)}>
                            <HandMetal className="h-4 w-4" aria-hidden /> Pegar lead
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </SectionCard>
              )}

              <OverdueLeadsCard
                leads={overdueLeads}
                threshold={settingsQuery.data?.overdue_block_threshold ?? 20}
                profileId={profileId}
                onOpen={(lead) => setDetailLeadId(lead.id)}
                onReschedule={(lead) => openDialog({ nextAction: lead })}
                onCloseLead={(lead) => openDialog({ close: lead })}
              />

              {verPorCorretor && <ResumoTemperaturaCard />}

              </TabsContent>

              <TabsContent value="lista" className="mt-0 space-y-5">
              <LeadsIndicadores
                broker={filters.broker}
                onBroker={(broker) => setFilters((f) => ({ ...f, broker }))}
                brokers={verPorCorretor ? brokersQuery.data ?? [] : []}
                canViewQueue={canViewQueue}
              />

              {showSources && <SourcePerformanceCard leads={base} />}

              <SectionCard
                recolhivel
                title={`Lista de leads (${num(filtered.length)})`}
                description="Clique no nome do cliente para abrir o histórico completo."
                icon={Users}
                flush={filtered.length > 0}
                footer={
                  truncated
                    ? `A tela mostra ${num(LEADS_PAGE_SIZE)} leads por vez. Há leads mais antigos fora desta lista — a busca por nome, telefone, e-mail ou campanha (3 letras ou mais) consulta o banco inteiro, não só o que está na tela.`
                    : undefined
                }
              >
                <div className={filtered.length > 0 ? "border-b border-border p-4 sm:p-5" : "pb-4"}>
                  <LeadFilters
                    filters={filters}
                    onChange={setFilters}
                    sources={sources}
                    brokers={canManageReassign || verPorCorretor ? brokersQuery.data ?? [] : []}
                    groups={canViewQueue ? groupsQuery.data ?? [] : []}
                  />
                </div>
                {filtered.length === 0 && buscaEmVoo ? (
                  <div className="p-4">
                    <LoadingState variant="table" rows={3} label="Procurando no banco…" />
                  </div>
                ) : filtered.length === 0 ? (
                  <EmptyState
                    icon={Inbox}
                    title={hasActiveFilter(filters) ? "Nenhum lead com esses filtros" : "Nenhum lead ainda"}
                    description={
                      hasActiveFilter(filters)
                        ? "Tente outro termo de busca ou volte para todos os status e origens."
                        : "Assim que a Leadfy ou o Meta Ads entregarem um lead, ele aparece aqui e entra na roleta."
                    }
                    action={
                      hasActiveFilter(filters)
                        ? <Button variant="outline" onClick={() => setFilters(emptyLeadFilters)}>Limpar filtros</Button>
                        : canInsertLead
                          ? <Button onClick={() => openDialog({ form: { open: true, lead: null } })}>Novo lead</Button>
                          : undefined
                    }
                  />
                ) : (
                  <LeadsTable
                    leads={filtered}
                    now={now}
                    profileId={profileId}
                    permissions={permissions}
                    actions={actions}
                    maxRounds={maxRounds}
                  />
                )}
              </SectionCard>
              </TabsContent>

              {canViewQueue && (
                <TabsContent value="gestao" className="mt-0 space-y-5">
              {canViewQueue && (
                <RouletteHealthCard
                  queues={queuesQuery.data ?? []}
                  queuedLeads={queuedLeads}
                  isPending={queuesQuery.isPending}
                  error={queuesQuery.error}
                  onRetry={() => void queuesQuery.refetch()}
                  onOpenLead={(lead) => setDetailLeadId(lead.id)}
                  onDistribute={distribute}
                  distributingId={distributingId}
                  paused={settingsQuery.data?.leads_paused ?? false}
                  maxRounds={maxRounds}
                />
              )}

                </TabsContent>
              )}
            </>
          )}
          </>
        )}
      </Tabs>

      <LeadDialogs
        state={dialogs}
        onClose={openDialog}
        sources={sources}
        brokers={brokersQuery.data ?? []}
        templates={templatesQuery.data ?? []}
        actorName={profile?.name}
        onPegou={(lead) => { void pegou(lead); }}
        novoLeadProprio={criaLeadProprio}
      />

      {/* Detalhe do lead — pela lista e pela notificação (`?lead=<id>`). */}
      <LeadDetailModal
        lead={detailLead}
        open={!!detailLead}
        onOpenChange={(open) => { if (!open) setDetailLeadId(null); }}
        actorName={profile?.name || "Você"}
        onConvert={(lead) => { setDetailLeadId(null); openDialog({ convert: lead }); }}
        onStageChanged={() => {
          void invalidateLeads();
          if (leadDoLink && leadDoLink.id === detailLeadId) {
            void getLeadById(leadDoLink.id).then((atual) => { if (atual) setLeadDoLink(atual); }, () => undefined);
          }
        }}
      />
    </div>
  );
}
