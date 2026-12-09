import { useState, type CSSProperties, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, CheckCircle2, ChevronRight, FileText, Filter, Home, Users, type LucideIcon } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { LoadingState } from "@/components/shared";
import { num } from "@/lib/format";
import { describeError } from "@/lib/supabaseError";
import { tone } from "@/lib/tone";
import { cn } from "@/lib/utils";
import {
  carregarFunilPorEtapas, etapasDoFunil, pct, somaDos, type Etapa, type FunilPorEtapas, type ItemDaEtapa,
} from "./funilPorEtapas";

const IMOB = "imob";

/**
 * Visual colorido (02/12/2026, prévia aprovada): cada etapa com a sua cor, do
 * azul dos leads ao dourado das vendas. `a` é o tom claro, `b` o escuro.
 */
const CORES_DA_ETAPA: Record<Etapa["chave"], { topo: string; a: string; b: string }> = {
  leads: { topo: "#7DB4FF", a: "#4B95FF", b: "#1C55D0" },
  documentos: { topo: "#B9ABFA", a: "#9A88F5", b: "#5442C2" },
  envios: { topo: "#86E0EE", a: "#48CCE0", b: "#1A88AA" },
  aprovados: { topo: "#8BE6B0", a: "#4FD488", b: "#1C9350" },
  vendas: { topo: "#FADD8C", a: "#F6CB55", b: "#C2881B" },
};

/** Ícone e cor do azulejo de cada cartão de conversão. */
const ICONE_DA_CONVERSAO: Record<Etapa["chave"], { icone: LucideIcon; a: string; b: string }> = {
  leads: { icone: Users, a: "#4B95FF", b: "#1C55D0" },
  documentos: { icone: FileText, a: "#3C6FE8", b: "#2A4FC0" },
  envios: { icone: Users, a: "#4A72D8", b: "#3550A8" },
  aprovados: { icone: CheckCircle2, a: "#2FA36B", b: "#1E7A4F" },
  vendas: { icone: Home, a: "#8A4E66", b: "#5E3550" },
};

/** Seta de cantos arredondados: traço grosso com junta redonda sobre o polígono. */
const SETA = {
  primeira: "8,8 174,8 192,50 174,92 8,92",
  meio: "8,8 174,8 192,50 174,92 8,92 26,50",
  ultima: "8,8 192,8 192,92 8,92 26,50",
};

/** O número diminui conforme os dígitos: as cinco setas têm o mesmo tamanho. */
const tamanhoDoNumero = (n: number) => {
  const d = String(n).length;
  return d <= 2 ? "2.75rem" : d === 3 ? "2.4rem" : d === 4 ? "2rem" : "1.7rem";
};

function FaixaDoFunil({ etapas }: { etapas: Etapa[] }) {
  return (
    <div data-cartao className="overflow-x-auto rounded-2xl border border-border bg-card p-4">
      <ol aria-label="Etapas do funil, do topo à venda" className="flex min-w-[640px] items-center gap-0.5">
        {etapas.map((e, i) => {
          const cor = CORES_DA_ETAPA[e.chave];
          const pontos = i === 0 ? SETA.primeira : i === etapas.length - 1 ? SETA.ultima : SETA.meio;
          const id = `seta-${e.chave}`;
          return (
            <li key={e.chave} className="h-36 min-w-0 flex-1" style={{ filter: "drop-shadow(0 10px 14px rgb(2 8 24 / 0.5)) drop-shadow(0 3px 0 rgb(4 10 28 / 0.5))" }}>
              <div className="relative h-full">
                <svg viewBox="0 0 200 100" preserveAspectRatio="none" aria-hidden className="absolute inset-0 h-full w-full overflow-visible">
                  <defs>
                    <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0" stopColor={cor.topo} /><stop offset="0.38" stopColor={cor.a} /><stop offset="1" stopColor={cor.b} />
                    </linearGradient>
                  </defs>
                  <polygon points={pontos} fill={`url(#${id})`} stroke={`url(#${id})`} strokeWidth={18} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
                </svg>
                <div className="relative flex h-full flex-col items-center justify-center gap-1 px-7 text-center text-white [text-shadow:0_2px_6px_rgb(0_0_0/0.4)]">
                  <span className="text-sm font-semibold leading-tight">{e.nome}</span>
                  <span className="font-display font-extrabold leading-none tabular-nums" style={{ fontSize: tamanhoDoNumero(e.total) }}>{num(e.total)}</span>
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/**
 * Funil de vendas fixo no Dashboard (pedido de 21/11/2026, simulação aprovada):
 * as conversões no topo, meta × realizado em degraus e, ao lado, o que entra
 * em cada etapa. Os números vêm prontos do banco (`funil_por_etapas`, 0353).
 */
export function FunilPorEtapasPanel({ month }: { month: string }) {
  const [escolha, setEscolha] = useState<string | null>(null);
  const funil = useQuery({
    queryKey: ["dashboard", "funil-por-etapas", month, escolha],
    queryFn: () => carregarFunilPorEtapas(month, escolha === IMOB ? null : escolha),
  });

  if (funil.isPending) return <LoadingState variant="block" rows={3} label="Carregando o funil…" />;
  if (funil.isError) {
    return <p role="alert" className="text-sm text-destructive">{describeError(funil.error, "Não consegui carregar o funil.")}</p>;
  }
  const dados = funil.data;
  const aberto = escolha ?? dados.diretor ?? IMOB;
  return (
    <section aria-labelledby="funil-por-etapas" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="funil-por-etapas" className="font-display text-xl font-bold">Funil de vendas</h2>
          <p className="text-xs text-muted-foreground">
            Envios do mês sobre leads (10%) · aprovados sobre envios (40%) · vendas sobre aprovados (50%) · documentos sem meta
          </p>
        </div>
        <SeletorDeDiretoria podeVerImob={dados.pode_ver_imob} valor={aberto} opcoes={dados.diretorias} onChange={setEscolha} />
      </div>
      <Conteudo dados={dados} />
    </section>
  );
}

function SeletorDeDiretoria({ podeVerImob, valor, opcoes, onChange }: {
  podeVerImob: boolean; valor: string; opcoes: { id: string; nome: string }[]; onChange: (v: string) => void;
}) {
  if (!podeVerImob && opcoes.length <= 1) return null;
  return (
    <div className="flex items-center gap-2">
      <Filter className="h-4 w-4 text-muted-foreground" aria-hidden />
      <Select value={valor} onValueChange={onChange}>
        <SelectTrigger className="w-[240px]" aria-label="Ver o funil de"><SelectValue placeholder="Escolha a diretoria" /></SelectTrigger>
        <SelectContent>
          {podeVerImob && <SelectItem value={IMOB}>Imobiliária inteira</SelectItem>}
          {opcoes.map((d) => <SelectItem key={d.id} value={d.id}>Diretoria {d.nome}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}

function Selo({ etapa }: { etapa: Etapa }) {
  if (etapa.meta == null || etapa.taxa == null) {
    return <span className="rounded-full border border-border bg-muted/40 px-2.5 py-0.5 text-xs font-semibold text-muted-foreground">sem meta</span>;
  }
  const acima = etapa.taxa >= etapa.meta;
  const Icone = acima ? ArrowUp : ArrowDown;
  return (
    <span className={cn("selo-relevo inline-flex items-center gap-1 rounded-full border px-3 py-1 text-sm font-semibold",
      acima ? "border-success/60 bg-success/20 text-success" : "border-destructive/60 bg-destructive/20 text-destructive")}>
      <Icone className="h-3 w-3" aria-hidden />{acima ? "acima" : "abaixo"} · meta {pct(etapa.meta).replace(",0", "")}
    </span>
  );
}

function Itens({ itens, cor }: { itens: ItemDaEtapa[]; cor?: string }) {
  return (
    <ul className="space-y-0.5 text-xs">
      {itens.map((i) => (
        <li key={i.rotulo} className="flex justify-between gap-3" style={cor ? { color: cor } : undefined}>
          <span className={cn(!cor && "text-muted-foreground")}>{i.rotulo}</span>
          <b className={cn("tabular-nums", !cor && "text-foreground")}>{num(i.n)}</b>
        </li>
      ))}
    </ul>
  );
}

/** Retrátil (pedido de 21/11/2026): fechado, a linha de documentos tem a altura das outras e o funil fica simétrico. */
function Grupo({ titulo, itens, cor }: { titulo: string; itens: ItemDaEtapa[]; cor: string }) {
  return (
    <details className="group min-w-0">
      <summary className="flex cursor-pointer list-none justify-between gap-3 rounded text-xs font-bold [&::-webkit-details-marker]:hidden" style={{ color: cor }}>
        <span className="flex items-center gap-1">
          <ChevronRight className="h-3.5 w-3.5 transition-transform group-open:rotate-90" aria-hidden />{titulo}
        </span>
        <span className="tabular-nums">{num(somaDos(itens))}</span>
      </summary>
      <div className="mt-1 pl-5"><Itens itens={itens} cor={cor} /></div>
    </details>
  );
}

function Conteudo({ dados }: { dados: FunilPorEtapas }) {
  const etapas = etapasDoFunil(dados);
  const [leads, documentos, envios, aprovados, vendas] = etapas;
  const producao = somaDos(dados.documentos.producao);
  const legado = somaDos(dados.documentos.legado);
  const verde = tone("success");
  const amarelo = tone("warning");

  const oQueEntra: Record<Etapa["chave"], ReactNode> = {
    leads: <Itens itens={[{ rotulo: "Recebidos no mês", n: dados.leads }]} />,
    documentos: (
      <div className="flex flex-col gap-1.5">
        <Grupo titulo="Produção (propostas)" itens={dados.documentos.producao} cor={verde} />
        <Grupo titulo="Legado" itens={dados.documentos.legado} cor={amarelo} />
      </div>
    ),
    envios: <Itens itens={[{ rotulo: "Negócios do mês", n: dados.envios.do_mes }, { rotulo: "Negócios de outros meses", n: dados.envios.outros_meses }]} />,
    aprovados: <Itens itens={dados.aprovados.itens} />,
    vendas: <Itens itens={dados.vendas.itens} />,
  };

  const conversoes: { titulo: string; etapa: Etapa; valor: string; nota: string }[] = [
    { titulo: "Leads", etapa: leads, valor: num(leads.total), nota: "total de leads do mês · base do funil" },
    { titulo: "Documentos", etapa: documentos, valor: num(documentos.total), nota: "sem meta · vem de um mês para o outro" },
    { titulo: "Lead → envio p/ análise", etapa: envios, valor: pct(envios.taxa), nota: "% frente a leads" },
    { titulo: "Envio → aprovado", etapa: aprovados, valor: pct(aprovados.taxa), nota: "% frente a envios do mês" },
    { titulo: "Aprovado → venda", etapa: vendas, valor: pct(vendas.taxa), nota: "% frente a aprovados" },
  ];

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {conversoes.map((c) => {
          const ic = ICONE_DA_CONVERSAO[c.etapa.chave];
          return (
            <div key={c.titulo} data-cartao className="flex gap-4 rounded-2xl border border-border bg-card p-4">
              <span className="icone-relevo" style={{ ["--cor-a" as string]: ic.a, ["--cor-b" as string]: ic.b } as CSSProperties}>
                <ic.icone className="h-6 w-6" aria-hidden />
              </span>
              <div className="min-w-0">
                <p className="text-eyebrow">{c.titulo}</p>
                <p className="mt-1 font-display text-4xl font-bold tabular-nums [text-shadow:0_3px_8px_rgb(0_0_0/0.35)]">{c.valor}</p>
                <div className="mt-2">
                  {c.etapa.chave === "documentos" ? (
                    <span className="flex flex-wrap gap-1.5">
                      <span className="selo-relevo rounded-full border px-3 py-1 text-sm font-semibold" style={{ color: verde, borderColor: verde, background: tone("success", 0.2) }}>Produção ({num(producao)})</span>
                      <span className="selo-relevo rounded-full border px-3 py-1 text-sm font-semibold" style={{ color: amarelo, borderColor: amarelo, background: tone("warning", 0.2) }}>Legado ({num(legado)})</span>
                    </span>
                  ) : c.etapa.chave === "leads" ? (
                    <span className="selo-relevo rounded-full border px-3 py-1 text-sm font-semibold" style={{ color: "#7DB4FF", borderColor: "#4B95FF", background: "rgb(75 149 255 / 0.2)" }}>100%</span>
                  ) : <Selo etapa={c.etapa} />}
                </div>
                <p className="mt-2 text-xs text-muted-foreground">{c.nota}</p>
              </div>
            </div>
          );
        })}
      </div>

      <FaixaDoFunil etapas={etapas} />

      <div className="hidden gap-3 text-eyebrow lg:grid lg:grid-cols-[1fr_1fr_minmax(0,1.3fr)]">
        <span className="text-right">Meta</span><span>Realizado</span><span>O que entra</span>
      </div>
      <ol className="flex flex-col gap-3 lg:gap-2" aria-label="Etapas do funil">
        {etapas.map((e, i) => {
          const largura = `${100 - i * 14}%`;
          const dif = e.esperado == null ? null : e.total - e.esperado;
          return (
            <li key={e.chave} className="grid lg:grid-cols-[1fr_1fr_minmax(0,1.3fr)] lg:gap-3">
              <div className="hidden justify-end lg:flex">
                <div className="relevo-afundado flex flex-col items-end justify-center rounded-l-2xl px-4 py-3 text-right" style={{ width: largura }}>
                  <span className="text-eyebrow">Meta · {e.chave === "leads" ? "base" : e.meta == null ? "sem meta" : `${pct(e.meta).replace(",0", "")} dos ${e.base}`}</span>
                  <span className="font-display text-2xl font-bold tabular-nums text-muted-foreground">
                    {e.chave === "leads" ? num(e.total) : e.esperado == null ? "—" : num(e.esperado)}
                  </span>
                </div>
              </div>
              <div className="lg:-ml-3">
                {/* No celular cada degrau ocupa a largura toda e cola no "o que entra";
                    o estreitamento do funil fica para a tela larga. */}
                {/* Realizado na cor da etapa, como a faixa do funil (visual colorido, 02/12/2026). */}
                <div className="flex h-full w-full flex-col justify-center rounded-t-2xl px-4 py-3 text-white lg:w-[var(--largura)] lg:min-w-[14rem] lg:rounded-b-2xl lg:rounded-l-none [&_.text-muted-foreground]:text-white/80"
                  style={{
                    ["--largura" as string]: largura,
                    background: `linear-gradient(135deg, ${CORES_DA_ETAPA[e.chave].a}, ${CORES_DA_ETAPA[e.chave].b})`,
                    boxShadow: "0 10px 22px rgb(2 8 24 / 0.45), 0 3px 0 rgb(0 0 0 / 0.3), inset 0 2px 0 rgb(255 255 255 / 0.3), inset 0 -6px 12px rgb(0 0 0 / 0.22)",
                    textShadow: "0 2px 4px rgb(0 0 0 / 0.3)",
                  } as CSSProperties}>
                  <span className="text-xs font-bold uppercase tracking-widest text-white/90">{e.nome}</span>
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="font-display text-2xl font-bold tabular-nums">{num(e.total)}</span>
                    <span className="text-lg font-bold tabular-nums">{e.chave === "leads" ? "100%" : e.chave === "documentos" ? "" : pct(e.taxa)}</span>
                  </div>
                  {e.chave === "documentos" ? (
                    <span className="text-xs text-muted-foreground">sem meta · vem de um mês para o outro</span>
                  ) : (
                    <span className="flex justify-between text-xs">
                      <span className="text-muted-foreground">diferença p/ meta</span>
                      <b className={cn("selo-relevo rounded-full px-2 tabular-nums", dif == null ? "text-white/80" : dif >= 0 ? "bg-emerald-950/50 text-emerald-200" : "bg-rose-950/50 text-rose-200")}>
                        {dif == null ? "—" : `${dif >= 0 ? "+" : ""}${num(dif)}`}
                      </b>
                    </span>
                  )}
                </div>
              </div>
              <div data-cartao className="flex flex-col justify-center rounded-b-2xl border border-t-0 border-border bg-card px-4 py-3 lg:rounded-t-2xl lg:border-t">{oQueEntra[e.chave]}</div>
            </li>
          );
        })}
      </ol>
    </>
  );
}
