import { ArrowDown, ArrowRight, ArrowUp, Check, ChevronLeft, Globe, ListOrdered, LogOut, Moon, Search, Sun } from "lucide-react";
import "@fontsource/montserrat/latin-700.css";
import "@fontsource/montserrat/latin-800.css";
import "@fontsource/urbanist/latin-600.css";
import "@fontsource/urbanist/latin-700.css";
import "@fontsource/urbanist/latin-800.css";
import { permissionForPath } from "@/lib/routePermissions";
import { NavLink } from "@/components/NavLink";
import { useLocation, useNavigate } from "react-router-dom";
import {
  Sidebar, SidebarContent, SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar,
} from "@/components/ui/sidebar";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { roleLabels } from "@/lib/roleLabels";
import { Logo } from "@/components/shared/Logo";
import { useTheme } from "@/hooks/useTheme";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/contexts/AuthContext";
import { SITE_PUBLICO } from "@/integrations/supabase/central";
import { NAV_GROUPS, NAV_ITEMS, type NavItem } from "@/components/layout/navigation";
import { moverNaLista, ordenarPelaLista, useOrdemDoMenu, useSalvarOrdemDoMenu } from "@/components/layout/ordemDoMenu";
import { toast } from "@/hooks/use-toast";
import { describeError } from "@/lib/supabaseError";
import { useGroupQueues } from "@/components/leads/data";

/** Duração da animação do painel — `duration-500` em `@/components/ui/sidebar`. */
const ANIMACAO_DO_PAINEL_MS = 500;

/**
 * Item com `memo`: trocar de rota muda o `active` de dois itens, e sem isto os
 * 23 re-renderizavam com a árvore de Tooltip do Radix (76% do custo do layout
 * por navegação). Depende de `NAV_ITEMS` ser constante de módulo.
 */
const ItemDoMenu = memo(function ItemDoMenu({ item, active, collapsed, onEscolher, onMover, primeiro, ultimo }: {
  item: NavItem; active: boolean; collapsed: boolean; onEscolher: () => void;
  /** Modo "Organizar menu" (0373): setas para subir e descer o item. */
  onMover?: (url: string, sentido: -1 | 1) => void;
  primeiro?: boolean;
  ultimo?: boolean;
}) {
  if (onMover) {
    return (
      <SidebarMenuItem className="flex items-center gap-1 rounded-xl border border-dashed border-sidebar-border px-2 py-1.5">
        <item.icon className="h-4 w-4 shrink-0 text-sidebar-foreground/70" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-sm">{item.title}</span>
        <button type="button" disabled={primeiro} onClick={() => onMover(item.url, -1)} aria-label={`Subir ${item.title}`}
          className="rounded-md p-1.5 hover:bg-sidebar-accent disabled:opacity-30">
          <ArrowUp className="h-3.5 w-3.5" aria-hidden />
        </button>
        <button type="button" disabled={ultimo} onClick={() => onMover(item.url, 1)} aria-label={`Descer ${item.title}`}
          className="rounded-md p-1.5 hover:bg-sidebar-accent disabled:opacity-30">
          <ArrowDown className="h-3.5 w-3.5" aria-hidden />
        </button>
      </SidebarMenuItem>
    );
  }
  return (
    <SidebarMenuItem data-item-vidro>
      {/* Item ativo (12/09/2026): pílula escura com borda fina e ícone
          em âmbar, sem brilho — era pílula azul cheia com halo azul.
          A borda é `inset` em `box-shadow` para não mexer 1 px no
          layout e somar com o anel de foco em vez de trocá-lo.
          `sidebar-highlight` e não `gold`: no claro a barra é azul e o
          `gold` de lá (feito para texto sobre branco) dava 1,4:1. */}
      <SidebarMenuButton
        asChild
        isActive={active}
        tooltip={item.title}
        className="item-vidro"
      >
        <NavLink to={item.url} end onClick={onEscolher}>
          <item.icon className="h-4 w-4" />
          {/* Recolhida, a barra esconde o rotulo — mas ele nao pode sair do
              DOM: o icone nao carrega texto, entao sem o <span> TODO link do
              menu fica sem nome acessivel. E nao e estado raro: o
              `handleMouseLeave` do AppSidebar recolhe a barra sozinho 500 ms
              depois que o ponteiro sai dela. `sr-only` tira da vista sem tirar
              da arvore de acessibilidade — mesmo pixel, com nome. */}
          <span className={cn(collapsed && "sr-only")}>{item.title}</span>
        </NavLink>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
});

/** Cores das bolinhas da lista secundária (ID Faceimob), em rodízio. */
const CORES_DA_LISTA = ["#9ED9B4", "#F5C518", "#8FB4FF", "#FF8A8A", "#C7A6FF", "#5AD1E6"];

const SubItemDoMenu = memo(function SubItemDoMenu({ item, active, collapsed, cor, onEscolher }: {
  item: NavItem; active: boolean; collapsed: boolean; cor: string; onEscolher: () => void;
}) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={active} tooltip={item.title} className="sub-vidro">
        <NavLink to={item.url} end onClick={onEscolher}>
          <span aria-hidden className="ponto-vidro" style={{ color: cor }} />
          <span className={cn("min-w-0 flex-1 truncate", collapsed && "sr-only")}>{item.title}</span>
        </NavLink>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
});

/**
 * Fila em movimento (05/12/2026, pedido do cliente na prévia do menu): só para
 * admin e sócio. "Girando" = há corretor pronto para receber em algum grupo
 * (`distribution_queue`, a mesma fonte do card de saúde da roleta); o anel gira
 * enquanto isso. Recarrega a cada minuto pelo `useGroupQueues`.
 */
function StatusDaRoleta({ recolhido, onEscolher }: { recolhido: boolean; onEscolher: () => void }) {
  const filas = useGroupQueues(true);
  const prontos = new Set((filas.data ?? []).flatMap((fila) => fila.entries.map((e) => e.profile_id))).size;
  const girando = prontos > 0;
  const titulo = filas.isPending ? "Roleta" : girando ? "Roleta girando" : "Roleta parada";
  const detalhe = filas.isPending
    ? "Lendo a fila…"
    : filas.isError && !filas.data
      ? "Não deu para ler a fila"
      : girando
        ? `${prontos} na fila agora`
        : "Ninguém na fila";
  return (
    <div className="vidro-status" title={`${titulo} · ${detalhe}`}>
      <svg className={cn("vidro-anel", girando && "vidro-anel-gira")} viewBox="0 0 36 36" aria-hidden>
        <circle cx="18" cy="18" r="14" fill="none" stroke="rgba(255,255,255,.14)" strokeWidth="4" />
        <circle cx="18" cy="18" r="14" fill="none" stroke={girando ? "#F5C518" : "rgba(255,255,255,.35)"} strokeWidth="4"
          strokeLinecap="round" strokeDasharray={girando ? "58 88" : "18 88"} transform="rotate(-90 18 18)" />
      </svg>
      <div role="status" className={cn("min-w-0 flex-1 leading-tight", recolhido && "sr-only")}>
        <p className="vidro-titulo truncate text-xs">{titulo}</p>
        <p className="vidro-subtitulo truncate">{detalhe}</p>
      </div>
      {!recolhido && (
        <NavLink to="/leads/roleta" onClick={onEscolher} className="vidro-acao" aria-label="Ver roleta" title="Ver roleta">
          <ArrowRight className="h-4 w-4" aria-hidden />
        </NavLink>
      )}
    </div>
  );
}

/** Busca sem acento e sem caixa: "configuracoes" acha "Configurações". */
const semAcento = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

export function AppSidebar() {
  const { state, setOpen, isMobile, setOpenMobile, toggleSidebar } = useSidebar();
  const collapsed = state === "collapsed";
  const location = useLocation();
  const navigate = useNavigate();
  const { theme, toggleTheme } = useTheme();
  const { can, signOut, isAdmin, profile, role } = useAuth();
  const [busca, setBusca] = useState("");
  const buscaRef = useRef<HTMLInputElement>(null);
  const listaRef = useRef<HTMLUListElement>(null);
  const pilulaRef = useRef<HTMLSpanElement>(null);
  const ordem = useOrdemDoMenu();
  const salvarOrdem = useSalvarOrdemDoMenu();
  const [organizando, setOrganizando] = useState(false);
  const isActive = (path: string) => location.pathname === path;
  const isLight = theme === "light";
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>();

  /**
   * Aberto pelo hover, o painel passa POR CIMA do conteúdo: o espaçador fica na
   * largura do ícone e a página não muda de largura. Antes ele empurrava o
   * conteúdo animando a largura por 500 ms, e o navegador refazia o layout e
   * repintava a tela inteira a cada quadro — travava no Pipeline e em Leads.
   * Fica `true` até o painel terminar de fechar, senão o cabeçalho cobre a
   * animação.
   */
  const [sobreposto, setSobreposto] = useState(false);
  // Lido por `fecharAoEscolher` sem entrar nas dependências dele: a função
  // chega aos 23 itens `memo`, e mudar a cada hover re-renderizava todos.
  const sobrepostoRef = useRef(sobreposto);
  sobrepostoRef.current = sobreposto;

  const handleMouseEnter = useCallback(() => {
    clearTimeout(hoverTimer.current);
    if (collapsed) {
      hoverTimer.current = setTimeout(() => {
        setSobreposto(true);
        setOpen(true);
      }, 350);
    }
  }, [collapsed, setOpen]);

  const handleMouseLeave = useCallback(() => {
    clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(() => {
      setSobreposto(true);
      setOpen(false);
      hoverTimer.current = setTimeout(() => setSobreposto(false), ANIMACAO_DO_PAINEL_MS);
    }, 500);
  }, [setOpen]);

  /**
   * Escolher uma opção fecha o menu (pedido de 28/09/2026). No celular a gaveta
   * ficava aberta por cima da tela nova até um toque fora; no computador, o
   * painel aberto pelo hover só fechava quando o ponteiro saía — e em tela de
   * toque o ponteiro nunca "sai". Fecha como o `handleMouseLeave`, sem a espera.
   */
  const fecharAoEscolher = useCallback(() => {
    clearTimeout(hoverTimer.current);
    if (isMobile) {
      setOpenMobile(false);
      return;
    }
    if (!sobrepostoRef.current) return;
    setOpen(false);
    hoverTimer.current = setTimeout(() => setSobreposto(false), ANIMACAO_DO_PAINEL_MS);
  }, [isMobile, setOpenMobile, setOpen]);

  // Sem codigo mapeado a rota e livre — so o que exige permissao esta no mapa.
  const visible = (item: NavItem) => {
    if (item.hidden) return false;
    const code = permissionForPath(item.url);
    return code ? can(code) : true;
  };

  const ordemSalva = ordem.data ?? [];
  const groups = NAV_GROUPS.map((group) => ({
    ...group,
    items: ordenarPelaLista(NAV_ITEMS.filter((item) => item.group === group.id && visible(item)), ordemSalva),
  })).filter((group) => group.items.length > 0);
  const termo = semAcento(busca.trim());
  const filtrados = termo
    ? groups.map((g) => ({ ...g, items: g.items.filter((i) => semAcento(i.title).includes(termo)) })).filter((g) => g.items.length > 0)
    : groups;
  const principal = filtrados.find((g) => g.id === "principal");
  const secundarios = filtrados.filter((g) => g.id !== "principal");

  // Sobe ou desce dentro do grupo e grava a ordem inteira (o admin vê todos os itens).
  const mover = (url: string, sentido: -1 | 1) => {
    const nova = groups.flatMap((g) => {
      const urls = g.items.map((i) => i.url);
      return urls.includes(url) ? moverNaLista(urls, url, sentido) : urls;
    });
    salvarOrdem.mutate(nova, {
      onError: (e) => toast({ variant: "destructive", title: "Não consegui salvar a ordem do menu", description: describeError(e, "Tente de novo.") }),
    });
  };
  const organizar = isAdmin && organizando && !collapsed;

  /**
   * Pílula que desliza (menu de vidro, 05/12/2026): um elemento só, atrás dos
   * itens, movido por `transform` direto no DOM — sem estado, para não
   * re-renderizar os itens `memo` a cada passada do mouse. O item sob a
   * pílula ganha `data-sobre` e troca a cor do texto pelo CSS.
   */
  const levarPilula = useCallback((alvo: HTMLElement | null | undefined) => {
    const lista = listaRef.current;
    const pilula = pilulaRef.current;
    if (!lista || !pilula) return;
    lista.querySelectorAll("[data-sobre]").forEach((el) => el.removeAttribute("data-sobre"));
    if (!alvo) {
      pilula.style.opacity = "0";
      return;
    }
    const meio = (alvo.offsetHeight - pilula.offsetHeight) / 2;
    pilula.style.opacity = "1";
    pilula.style.transform = `translateY(${alvo.offsetTop + meio}px)`;
    alvo.setAttribute("data-sobre", "");
  }, []);
  const itemAtivo = useCallback(
    () => listaRef.current?.querySelector<HTMLElement>('a[aria-current="page"]')?.closest<HTMLElement>("[data-item-vidro]"),
    [],
  );
  const voltarAoAtivo = useCallback(() => levarPilula(itemAtivo()), [levarPilula, itemAtivo]);
  const itemDoEvento = (e: { target: EventTarget }) => (e.target as HTMLElement).closest<HTMLElement>("[data-item-vidro]");

  // Rota, recolher/abrir, busca e ordem mudam a posição do item ativo. O
  // segundo disparo espera a animação de largura do painel terminar.
  const chaveDaLista = principal?.items.map((i) => i.url).join("|") ?? "";
  useEffect(() => {
    const quadro = requestAnimationFrame(voltarAoAtivo);
    const depois = setTimeout(voltarAoAtivo, ANIMACAO_DO_PAINEL_MS);
    return () => { cancelAnimationFrame(quadro); clearTimeout(depois); };
  }, [location.pathname, collapsed, chaveDaLista, organizar, voltarAoAtivo]);

  // Ctrl K abre o menu (se recolhido) e põe o foco na busca.
  useEffect(() => {
    const atalho = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "k") return;
      e.preventDefault();
      if (isMobile) setOpenMobile(true);
      else setOpen(true);
      setTimeout(() => buscaRef.current?.focus(), ANIMACAO_DO_PAINEL_MS / 2);
    };
    window.addEventListener("keydown", atalho);
    return () => window.removeEventListener("keydown", atalho);
  }, [isMobile, setOpen, setOpenMobile]);

  const nome = profile?.name ?? "";
  const iniciais = nome.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join("") || "?";
  const recolhidoNaTela = collapsed && !isMobile;

  return (
    <Sidebar collapsible="icon" overlay={sobreposto} onMouseEnter={handleMouseEnter} onMouseLeave={handleMouseLeave} className="menu-vidro">
      <SidebarContent className="gap-0 overflow-visible">
        <div className="vidro-painel" data-recolhido={recolhidoNaTela || undefined}>
          {/* Qual arquivo de logo vale em cada tema e decidido em
              `@/components/shared/Logo` — inclusive o asset que ainda falta. */}
          <div className="vidro-cab">
            <span className="vidro-logo"><Logo variant="symbol" className="h-5 w-5" /></span>
            <div className={cn("min-w-0 flex-1 leading-tight", recolhidoNaTela && "sr-only")}>
              <p className="vidro-titulo">Faceimob</p>
              <p className="vidro-subtitulo">CRM imobiliário</p>
            </div>
            {!isMobile && (
              <button type="button" className="vidro-redondo vidro-recolher" onClick={toggleSidebar}
                aria-label={collapsed ? "Abrir menu" : "Recolher menu"} title={collapsed ? "Abrir menu" : "Recolher menu"}>
                <ChevronLeft className="h-4 w-4" aria-hidden />
              </button>
            )}
          </div>

          {recolhidoNaTela ? (
            <button type="button" className="vidro-redondo" onClick={() => { setOpen(true); setTimeout(() => buscaRef.current?.focus(), ANIMACAO_DO_PAINEL_MS / 2); }}
              aria-label="Buscar no menu (Ctrl K)" title="Buscar (Ctrl K)">
              <Search className="h-4 w-4" aria-hidden />
            </button>
          ) : (
            <label className="vidro-busca">
              <Search className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <input ref={buscaRef} value={busca} onChange={(e) => setBusca(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Escape") setBusca(""); }}
                placeholder="Buscar no menu" aria-label="Buscar no menu" />
              <kbd>Ctrl K</kbd>
            </label>
          )}

          <div className="vidro-rolagem">
            {/* `role="group"` + `aria-labelledby`: o leitor de tela sabe onde
                termina o menu de trabalho e começa o de configuração. */}
            {principal && (
              <div role="group" aria-labelledby="nav-grupo-principal">
                <p id="nav-grupo-principal" className="sr-only">{principal.label}</p>
                <SidebarMenu
                  ref={listaRef}
                  className="vidro-lista"
                  onMouseOver={(e) => { if (!organizar) levarPilula(itemDoEvento(e)); }}
                  onMouseLeave={voltarAoAtivo}
                  onFocus={(e) => { if (!organizar) levarPilula(itemDoEvento(e)); }}
                  onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) voltarAoAtivo(); }}
                >
                  {!organizar && <span ref={pilulaRef} aria-hidden className="vidro-pilula" />}
                  {principal.items.map((item, i) => (
                    <ItemDoMenu
                      key={item.url} item={item} active={isActive(item.url)} collapsed={collapsed}
                      onEscolher={fecharAoEscolher}
                      onMover={organizar ? mover : undefined}
                      primeiro={i === 0} ultimo={i === principal.items.length - 1}
                    />
                  ))}
                </SidebarMenu>
              </div>
            )}

            {secundarios.map((group) => (
              <div key={group.id} role="group" aria-labelledby={`nav-grupo-${group.id}`} className="vidro-secao">
                <div className="vidro-secao-topo">
                  <p id={`nav-grupo-${group.id}`} className={cn("vidro-secao-titulo", recolhidoNaTela && "sr-only")}>{group.label}</p>
                  {recolhidoNaTela && <span aria-hidden className="vidro-secao-traco" />}
                  {!recolhidoNaTela && !organizar && group.items[0] && (
                    <NavLink to={group.items[0].url} end onClick={fecharAoEscolher} className="vidro-secao-link">Todos</NavLink>
                  )}
                </div>
                <SidebarMenu className="vidro-sublista">
                  {group.items.map((item, i) => organizar ? (
                    <ItemDoMenu
                      key={item.url} item={item} active={isActive(item.url)} collapsed={collapsed}
                      onEscolher={fecharAoEscolher} onMover={mover}
                      primeiro={i === 0} ultimo={i === group.items.length - 1}
                    />
                  ) : (
                    <SubItemDoMenu
                      key={item.url} item={item} active={isActive(item.url)} collapsed={collapsed}
                      cor={CORES_DA_LISTA[i % CORES_DA_LISTA.length]} onEscolher={fecharAoEscolher}
                    />
                  ))}
                </SidebarMenu>
              </div>
            ))}

            {termo && filtrados.length === 0 && (
              <p className="vidro-vazio" role="status">Nada no menu com “{busca.trim()}”.</p>
            )}
          </div>

          {isAdmin && <StatusDaRoleta recolhido={recolhidoNaTela} onEscolher={fecharAoEscolher} />}

          {/* Ações de antes, agora em botões redondos. O texto continua no
              `aria-label` e no `title`. "Admin do site": atalho para o painel do
              site (05/10/2026), que usa o banco e os logins do CRM. */}
          <div className="vidro-acoes">
            {isAdmin && !collapsed && (
              <button type="button" className="vidro-redondo" onClick={() => setOrganizando((v) => !v)} aria-pressed={organizando}
                aria-label={organizando ? "Concluir ordem do menu" : "Organizar menu"} title={organizando ? "Concluir ordem do menu" : "Organizar menu"}>
                {organizando ? <Check className="h-4 w-4" aria-hidden /> : <ListOrdered className="h-4 w-4" aria-hidden />}
              </button>
            )}
            {isAdmin && (
              <a className="vidro-redondo" href={`${SITE_PUBLICO}/admin`} target="_blank" rel="noopener noreferrer" onClick={fecharAoEscolher}
                aria-label="Admin do site" title="Admin do site">
                <Globe className="h-4 w-4" aria-hidden />
              </a>
            )}
            <button type="button" className="vidro-redondo" onClick={toggleTheme}
              aria-label={isLight ? "Mudar para o tema escuro" : "Mudar para o tema claro"} title={isLight ? "Tema escuro" : "Tema claro"}>
              {isLight ? <Moon className="h-4 w-4" aria-hidden /> : <Sun className="h-4 w-4" aria-hidden />}
            </button>
            <button type="button" className="vidro-redondo vidro-sair"
              onClick={async () => { await signOut(); navigate("/login"); }}
              aria-label="Sair da conta" title="Sair">
              <LogOut className="h-4 w-4" aria-hidden />
            </button>
          </div>

          <div className="vidro-rodape">
            <span className="vidro-avatar">
              <Avatar className="h-8 w-8">
                <AvatarImage src={profile?.avatar_url || undefined} alt="" />
                <AvatarFallback className="bg-[#1d5fe0] text-xs font-extrabold text-white">{iniciais}</AvatarFallback>
              </Avatar>
              <span aria-hidden className="vidro-online" />
            </span>
            <div className={cn("min-w-0 flex-1 leading-tight", recolhidoNaTela && "sr-only")}>
              <p className="vidro-titulo truncate text-xs">{nome || "Sem nome"}</p>
              <p className="vidro-subtitulo">{roleLabels[role] ?? role}</p>
            </div>
          </div>
        </div>
      </SidebarContent>
    </Sidebar>
  );
}
