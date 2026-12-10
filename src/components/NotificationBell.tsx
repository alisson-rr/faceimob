import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Bell, BellRing, Loader2, RotateCcw, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { avisarQueda } from "@/components/ui/avisos";
import { avisarLeadNaFila } from "@/components/engagement/AvisoLeadNaFila";
import { KINDS_DE_DOCUMENTO, avisarDocumento, rotuloDoBotao } from "@/components/engagement/AvisoDocumento";
import { toast } from "@/components/ui/sonner";
import { textoDeDesfechoRuim } from "@/lib/dealStatus";
import { dateTime, num } from "@/lib/format";
import { describeError } from "@/lib/supabaseError";
import { resolveLink } from "@/lib/notificationLink";
import { getPushStatus, notifyLocally, type PushStatus } from "@/lib/push";
import {
  countMyUnreadNotifications,
  deleteNotification,
  listMyNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  type NotificationRecord,
} from "@/integrations/supabase/notifications";

/** Tamanho da página do sino. "Carregar mais" soma outra. */
const PAGE = 30;

/**
 * Janela de coalescência do realtime.
 *
 * Cada evento recarregava a lista inteira. Com 159 avisos represados e o cron
 * de despacho pausado, despausar sem limpar a fila disparava uma recarga por
 * INSERT — o cabeçalho ficava em "Carregando..." até a fila acabar. Aqui a
 * primeira mudança agenda UMA recarga e as que chegarem dentro da janela
 * entram de carona.
 */
const RECARGA_MS = 600;

/** Avisos operacionais que também precisam aparecer enquanto a pessoa está
 * trabalhando no app — além de persistirem no sino e no push. */
const POPUP_KINDS = new Set([
  "cca_pending",
  "cca_status_changed",
  "deal_status_changed",
  "document_review_requested",
  "document_review_approved",
  "document_review_returned",
]);

/**
 * Sino de notificações.
 *
 * O popup de lead novo (`NewLeadNotifier`) só existe enquanto a aba está aberta.
 * `notifications` é a parte que sobrevive: `notify_lead_assigned` já gravava lá
 * e nada lia, então o que acontecia com o corretor fora do sistema se perdia.
 *
 * "Nada por aqui" é afirmação, não desculpa: enquanto o `catch` era vazio,
 * falha de rede e recusa de RLS viravam caixa de entrada limpa — a tela dizia
 * ao corretor que não havia aviso nenhum justamente quando não conseguia saber.
 * Por isso o erro tem estado próprio, mensagem de `describeError` e um botão de
 * tentar de novo.
 *
 * O contador do badge NÃO sai da lista carregada: ele é uma consulta de
 * contagem própria. A lista tem teto (`limit`), a caixa de entrada não —
 * contar sobre a página fazia 106 não lidas aparecerem como "30".
 */
export default function NotificationBell() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [items, setItems] = useState<NotificationRecord[]>([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [busy, setBusy] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const load = useCallback(async () => {
    if (!user?.id) return;
    setLoading(true);
    try {
      // A contagem vem junto da lista de propósito: se as duas chamadas
      // ficassem em momentos diferentes, o badge e o painel discordariam.
      const [lista, naoLidas] = await Promise.all([
        listMyNotifications(limit, onlyUnread),
        countMyUnreadNotifications(),
      ]);
      setItems(lista);
      setUnread(naoLidas);
      setError(null);
    } catch (err) {
      // Sino é acessório: não pode quebrar o cabeçalho — mas também não pode
      // mentir que a caixa está vazia.
      setError(describeError(err, "Não foi possível carregar seus avisos."));
    } finally {
      setLoading(false);
    }
  }, [user?.id, limit, onlyUnread]);

  useEffect(() => { void load(); }, [load]);

  // O realtime lê a versão mais recente de `load` por referência: sem isto o
  // canal era derrubado e reassinado a cada "Carregar mais" e a cada troca de
  // filtro, e um INSERT no meio da troca se perdia.
  const loadRef = useRef(load);
  useEffect(() => { loadRef.current = load; }, [load]);
  // Mesmo motivo: o canal não pode ser refeito a cada troca de rota.
  const navigateRef = useRef(navigate);
  useEffect(() => { navigateRef.current = navigate; }, [navigate]);

  useEffect(() => {
    if (!user?.id) return;
    const profileId = user.id;
    let recarga: ReturnType<typeof setTimeout> | null = null;
    const agendar = () => {
      if (recarga) return;
      recarga = setTimeout(() => {
        recarga = null;
        void loadRef.current();
      }, RECARGA_MS);
    };
    const channel = supabase
      .channel(`notifications-${user.id}`)
      .on(
        "postgres_changes",
        // `*` e não `INSERT`: marcar lida em outro aparelho é um UPDATE, e
        // apagar é um DELETE. Só com INSERT, esta aba continuava mostrando o
        // badge de um aviso que já tinha sido lido em outro lugar.
        { event: "*", schema: "public", table: "notifications", filter: `profile_id=eq.${user.id}` },
        (payload) => {
          agendar();
          // Onde não há push (Electron, navegador sem PushManager), aviso novo
          // com a janela oculta vira notificação do sistema. `notifyLocally`
          // não faz nada onde há push — ali quem avisa é o sw.js.
          if (payload.eventType !== "INSERT") return;
          // 0176: lead que chegou ganha popup na tela para o admin, com atalho
          // para a ficha. O sino e o push seguem como sempre.
          const nova = payload.new as { kind?: unknown; title?: unknown; body?: unknown; link?: unknown };
          if (nova.kind === "lead_new_admin" && typeof nova.title === "string") {
            const link = typeof nova.link === "string" ? nova.link : "/leads";
            // 10/12/2026: mesma cara animada do popup do corretor (PR 320).
            avisarLeadNaFila(nova.title, typeof nova.body === "string" ? nova.body : undefined,
              () => navigateRef.current(resolveLink(link)));
          }
          if (typeof nova.kind === "string" && POPUP_KINDS.has(nova.kind) && typeof nova.title === "string") {
            const link = typeof nova.link === "string" ? nova.link : "/pipeline";
            // Negócio que caiu (OFF, distrato, queda, reprovado) sai em vermelho.
            const corpo = typeof nova.body === "string" ? nova.body : "";
            // 10/12/2026: documentação enviada ganha cartão próprio (verde-água),
            // diferente do aprovado e do lead para ninguém confundir.
            if (KINDS_DE_DOCUMENTO.has(nova.kind)) {
              avisarDocumento(nova.title, corpo || undefined, () => navigateRef.current(resolveLink(link)), rotuloDoBotao(nova.kind));
            } else if (textoDeDesfechoRuim(`${nova.title} ${corpo}`)) {
              avisarQueda(nova.title, corpo || undefined);
            } else toast(nova.title, {
              description: typeof nova.body === "string" ? nova.body : undefined,
              duration: 10_000,
              action: { label: "Abrir", onClick: () => navigateRef.current(resolveLink(link)) },
            });
          }
          notifyLocally(profileId, payload.new, (path) => navigateRef.current(path)).catch((err) => {
            console.warn("Aviso do sistema não exibido:", err);
          });
        },
      )
      .subscribe();
    return () => {
      if (recarga) clearTimeout(recarga);
      void supabase.removeChannel(channel);
    };
  }, [user?.id]);

  // Mensagens do sw.js: push que chegou com o app na tela (recarrega já, sem
  // esperar o realtime) e clique na notificação do sistema — troca de rota pelo
  // React Router, sem recarregar a página e perder formulário aberto.
  useEffect(() => {
    if (!user?.id || !("serviceWorker" in navigator)) return;
    const sw = navigator.serviceWorker;
    const onMessage = ({ data }: MessageEvent<unknown>) => {
      if (typeof data !== "object" || data === null || !("type" in data)) return;
      if (data.type === "faceimob:push") void loadRef.current();
      if (data.type === "faceimob:navigate" && "link" in data && typeof data.link === "string") {
        navigateRef.current(resolveLink(data.link));
      }
    };
    sw.addEventListener("message", onMessage);
    return () => sw.removeEventListener("message", onMessage);
  }, [user?.id]);

  // Atalho para quem ainda não ligou os avisos neste aparelho. Lido ao abrir o
  // painel: permissão e assinatura mudam fora do React (Configurações, navegador).
  const [avisos, setAvisos] = useState<PushStatus | null>(null);
  useEffect(() => {
    if (!open) return;
    let vivo = true;
    getPushStatus().then(
      (status) => { if (vivo) setAvisos(status); },
      // Acessório: sem estado lido, o atalho só não aparece.
      () => undefined,
    );
    return () => { vivo = false; };
  }, [open]);
  const convidarAvisos = avisos === "off" || avisos === "local_off" || avisos === "ios_install";

  // Esc fecha e devolve o foco ao sino — o painel é sobreposto e sem isso quem
  // navega por teclado fica preso atrás dele.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      triggerRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const openItem = async (item: NotificationRecord) => {
    if (!item.read_at) {
      try {
        await markNotificationRead(item.id);
        setItems((prev) => prev.map((i) => (i.id === item.id ? { ...i, read_at: new Date().toISOString() } : i)));
        setUnread((n) => Math.max(0, n - 1));
      } catch (err) {
        // Continua navegando: o destino é o que a pessoa pediu. O que não pode
        // é pintar como lido o que o banco recusou.
        toast.error("Não foi possível marcar o aviso como lido", {
          description: describeError(err, "O aviso continua não lido. Tente de novo."),
        });
      }
    }
    if (item.link) {
      setOpen(false);
      navigate(resolveLink(item.link));
    }
  };

  const removeItem = async (item: NotificationRecord) => {
    try {
      await deleteNotification(item.id);
      setItems((prev) => prev.filter((i) => i.id !== item.id));
      if (!item.read_at) setUnread((n) => Math.max(0, n - 1));
      toast.success("Aviso apagado", { duration: 2500 });
    } catch (err) {
      toast.error("Não foi possível apagar o aviso", {
        description: describeError(err, "O aviso continua na lista. Tente de novo."),
      });
    }
  };

  const readAll = async () => {
    if (!user?.id) return;
    setBusy(true);
    try {
      const atualizadas = await markAllNotificationsRead(user.id);
      if (atualizadas === 0 && unread > 0) {
        throw new Error("nenhuma notificação foi marcada");
      }
      await load();
      toast.success(atualizadas === 1 ? "1 aviso marcado como lido" : `${num(atualizadas)} avisos marcados como lidos`);
    } catch (err) {
      toast.error("Não foi possível marcar os avisos como lidos", {
        description: describeError(err, "Os avisos continuam não lidos. Tente de novo."),
      });
    } finally {
      setBusy(false);
    }
  };

  const trocarFiltro = () => {
    setOnlyUnread((v) => !v);
    setLimit(PAGE);
  };

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={unread > 0 ? `Notificações (${num(unread)} não lidas)` : "Notificações"}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="relative p-1.5 rounded-md hover:bg-primary/10 transition-colors"
      >
        <Bell className="h-4 w-4 text-muted-foreground" />
        {unread > 0 && (
          // O número real fica no `aria-label`; no desenho, três dígitos
          // empurrariam o avatar para fora a 375 px.
          <Badge size="sm" className="absolute -top-1 -right-1 h-4 min-w-4 px-1 tabular-nums" aria-hidden>
            {unread > 99 ? "99+" : unread}
          </Badge>
        )}
      </button>

      {open && (
        <>
          {/* Fecha ao clicar fora. Era um <button> de tela inteira e entrava na
              ordem de tabulação: um Tab a partir do sino caía num controle
              invisível chamado "Fechar notificações". Para teclado o caminho é
              Esc, tratado acima. */}
          <div
            aria-hidden
            className="fixed inset-0 z-40 cursor-default"
            onClick={() => setOpen(false)}
          />
          {/* `max-w`: o painel e ancorado em `right-0` num container cuja borda
              direita fica a 318 px numa tela de 375 — as 320 px do `w-80` saiam
              2 px pela esquerda. `100vw-4rem` da 311 px e cabe; a 1280 px o
              limite e 1216 e nao tem efeito nenhum. */}
          <div
            role="dialog"
            aria-label="Notificações"
            className="absolute right-0 mt-2 w-80 max-w-[calc(100vw-4rem)] z-50 rounded-lg border border-border/60 bg-popover shadow-lg overflow-hidden"
          >
            <div className="flex items-center justify-between gap-1 px-3 py-2 border-b border-border/40">
              {/* `truncate`: a 375 px o painel tem 311 px e o título divide a
                  linha com dois botões — sem isto o "Marcar todas" saía pela
                  direita. */}
              <span className="min-w-0 truncate text-xs font-semibold">
                Notificações{unread > 0 ? ` · ${num(unread)} não lidas` : ""}
              </span>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 text-xs"
                  aria-pressed={onlyUnread}
                  onClick={trocarFiltro}
                >
                  {onlyUnread ? "Ver todas" : "Só não lidas"}
                </Button>
                {unread > 0 && (
                  <Button variant="ghost" size="sm" className="h-6 text-xs" onClick={readAll} disabled={busy}>
                    {busy ? "Marcando..." : "Marcar todas"}
                  </Button>
                )}
              </div>
            </div>
            <div className="max-h-80 overflow-y-auto">
              {/* Spinner só enquanto NÃO há o que mostrar. O realtime agenda uma
                  recarga a cada aviso que chega, e "Carregando..." no lugar da
                  lista fazia os itens sumirem e voltarem sob o cursor, com a
                  rolagem de volta ao topo — em fila movimentada, é clique no
                  aviso errado. Com lista na tela, a recarga troca o conteúdo sem
                  desmontar nada. */}
              {loading && items.length === 0 ? (
                <div className="flex items-center gap-2 p-4 text-xs text-muted-foreground">
                  <Loader2 className="h-3 w-3 animate-spin" /> Carregando...
                </div>
              ) : error ? (
                <div className="space-y-2 p-4 text-center">
                  <p className="text-xs text-destructive">{error}</p>
                  <p className="text-xs text-muted-foreground">
                    Não dá para saber se há avisos novos enquanto isto não carregar.
                  </p>
                  <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => void load()}>
                    <RotateCcw className="h-3 w-3" aria-hidden /> Tentar de novo
                  </Button>
                </div>
              ) : items.length === 0 ? (
                <p className="p-4 text-xs text-muted-foreground text-center">
                  {onlyUnread ? "Nenhum aviso não lido." : "Nada por aqui."}
                </p>
              ) : (
                <>
                  {items.map((i) => (
                    // Container, e não um <button> só: o botão de apagar não
                    // pode ficar DENTRO do botão que abre o aviso.
                    <div
                      key={i.id}
                      className={`flex items-start gap-1 border-b border-border/20 hover:bg-primary/5 transition-colors ${
                        i.read_at ? "opacity-60" : ""
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => openItem(i)}
                        className="min-w-0 flex-1 px-3 py-2 text-left"
                      >
                        {/* Lido × não lido era só `opacity-60`, que não chega ao
                            leitor de tela: os dois estados se anunciavam com o
                            mesmo nome e o aviso recém-chegado não se distinguia
                            dos já lidos. Fora do <p> do título de propósito — ali
                            dentro, o texto entraria no `truncate`. */}
                        {!i.read_at && <span className="sr-only">Não lida. </span>}
                        <p className="text-xs font-medium truncate">{i.title}</p>
                        {i.body && <p className="text-xs text-muted-foreground line-clamp-3 whitespace-pre-line">{i.body}</p>}
                        <p className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                          {dateTime(i.created_at)}
                          {/* Pedido de 06/10/2026: dizer que o aviso leva ao card. */}
                          {i.link && (
                            <span className="font-semibold text-primary" aria-hidden>Abrir card →</span>
                          )}
                        </p>
                      </button>
                      <button
                        type="button"
                        onClick={() => void removeItem(i)}
                        aria-label={`Apagar aviso: ${i.title}`}
                        className="mr-1 mt-2 shrink-0 rounded p-1.5 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden />
                      </button>
                    </div>
                  ))}
                  {/* Com 159 avisos não lidos no banco, o limite fixo escondia
                      tudo o que ficou para trás sem dizer que havia mais. */}
                  {items.length >= limit && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 w-full rounded-none text-xs"
                      onClick={() => setLimit((v) => v + PAGE)}
                    >
                      Carregar mais
                    </Button>
                  )}
                </>
              )}
            </div>
            {convidarAvisos && (
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  navigate("/settings#avisos");
                }}
                className="flex w-full items-center gap-1.5 border-t border-border/40 px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:bg-primary/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <BellRing className="h-3 w-3 shrink-0" aria-hidden /> Receber avisos no celular/computador
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
