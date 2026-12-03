import { ArrowDown, ArrowUp, Banknote, PiggyBank, Target, Users, Wallet } from "lucide-react";
import { CartesianGrid, LabelList, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { KpiCard, KpiGrid, type KpiDelta } from "@/components/shared";
import type { MetaDiaRow } from "@/integrations/supabase/analytics";
import { brl, num } from "@/lib/format";
import { chartAxis, chartGrid, chartStill, chartTooltip, tone } from "@/lib/tone";
import { cn } from "@/lib/utils";
import { resumoDoGrafico, serieDeCusto, totaisDaConta, variacao, type LinhaDoGrafico } from "./contasDaConta";

const reais = (v: number | null) => (v === null ? "—" : brl(v, { cents: true }));
const pct = (v: number | null) =>
  v === null ? "—" : `${(v * 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
const decimal = (v: number) => v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Sobe = bom (leads, cliques), sobe = ruim (custos) ou neutro (investimento). */
type Leitura = "sobe_bom" | "sobe_ruim" | "neutro";

function seta(v: number | null, leitura: Leitura): KpiDelta | undefined {
  if (v === null) return undefined;
  const pontos = Math.round(Math.abs(v) * 100);
  const direction = pontos === 0 ? "flat" : v > 0 ? "up" : "down";
  const bom = (v > 0) === (leitura === "sobe_bom");
  return {
    label: `${pontos}%`,
    direction,
    tone: leitura === "neutro" || direction === "flat" ? "neutral" : bom ? "success" : "danger",
  };
}

function Metrica({ rotulo, valor, delta }: { rotulo: string; valor: string; delta?: KpiDelta }) {
  const Icone = delta?.direction === "up" ? ArrowUp : delta?.direction === "down" ? ArrowDown : null;
  return (
    <div className="px-3 py-2 text-center">
      <p className="text-eyebrow">{rotulo}</p>
      <p className="mt-1 text-xl font-bold tabular-nums">{valor}</p>
      {delta && (
        <p className={cn("flex items-center justify-center gap-0.5 text-xs font-semibold tabular-nums",
          delta.tone === "success" ? "text-success" : delta.tone === "danger" ? "text-destructive" : "text-muted-foreground")}>
          {Icone && <Icone className="h-3 w-3" aria-hidden />}{delta.label}
        </p>
      )}
    </div>
  );
}

/**
 * Painel da conta Meta (pedido de 21/11/2026, no modelo enviado pelo cliente):
 * verba do dia, investido, leads, custo por resultado e o saldo da conta para
 * monitorar; a régua de CTR, CPM, CPC, impressões e cliques; e o custo por lead
 * de cada dia contra a média do período. As setas comparam com o período
 * anterior (`periodoAnteriorMeta`). Alcance não entra: é pessoa única por
 * período e a soma dos dias inventaria o número.
 */
export function PainelDaConta({
  dias, diasAnteriores, verbaDiaria, saldo, cadastros, conversas, cplLimite, periodoRotulo, ultimoDiaCorrendo,
}: {
  dias: MetaDiaRow[];
  diasAnteriores: MetaDiaRow[];
  verbaDiaria: number;
  saldo: number | null;
  cadastros: number;
  conversas: number;
  cplLimite: number;
  periodoRotulo: string;
  ultimoDiaCorrendo: boolean;
}) {
  const atual = totaisDaConta(dias);
  const antes = totaisDaConta(diasAnteriores);
  const temAnterior = diasAnteriores.length > 0;
  const v = (a: number | null, b: number | null) => (temAnterior ? variacao(a, b) : null);
  const diasDeSaldo = saldo !== null && verbaDiaria > 0 ? Math.floor(saldo / verbaDiaria) : null;
  const cplAcima = atual.custoPorResultado !== null && atual.custoPorResultado > cplLimite;

  return (
    <div className="space-y-3">
      <KpiGrid cols={5}>
        <KpiCard label="Verba/dia das ativas" acento="primary" icon={Wallet} iconeRelevo={{ a: "#4B95FF", b: "#1C55D0" }} value={reais(verbaDiaria)} hint="soma de hoje" />
        <KpiCard label="Investido" acento="brand-blue-light" icon={Banknote} iconeRelevo={{ a: "#9A88F5", b: "#5442C2" }} value={reais(atual.investido)} delta={seta(v(atual.investido, antes.investido), "neutro")} />
        <KpiCard
          label="Leads" acento="brand-mint" icon={Users} iconeRelevo={{ a: "#4FD488", b: "#1C9350" }} value={num(atual.resultados)} delta={seta(v(atual.resultados, antes.resultados), "sobe_bom")}
          hint={`${num(cadastros)} cadastros · ${num(conversas)} conversas`}
        />
        <KpiCard
          label="Custo por resultado" variant="highlight" icon={Target} iconeRelevo={{ a: "#F6CB55", b: "#C2881B" }} value={reais(atual.custoPorResultado)}
          delta={seta(v(atual.custoPorResultado, antes.custoPorResultado), "sobe_ruim")}
          hint={<span className={cn(cplAcima && "text-warning")}>limite {reais(cplLimite)}</span>}
        />
        <KpiCard
          label="Saldo da conta Meta Ads" acento="primary" icon={PiggyBank} iconeRelevo={{ a: "#48CCE0", b: "#1A88AA" }} value={reais(saldo)}
          hint={saldo === null ? "conta sem saldo pré-pago" : diasDeSaldo !== null ? `~${num(diasDeSaldo)} dia(s) com a verba de hoje` : undefined}
        />
      </KpiGrid>

      <div data-cartao className="grid grid-cols-2 divide-border rounded-2xl border border-border bg-card sm:grid-cols-5 sm:divide-x">
        <Metrica rotulo="CTR" valor={pct(atual.ctr)} delta={seta(v(atual.ctr, antes.ctr), "sobe_bom")} />
        <Metrica rotulo="CPM" valor={reais(atual.cpm)} delta={seta(v(atual.cpm, antes.cpm), "sobe_ruim")} />
        <Metrica rotulo="CPC" valor={reais(atual.cpc)} delta={seta(v(atual.cpc, antes.cpc), "sobe_ruim")} />
        <Metrica rotulo="Impressões" valor={num(atual.impressoes)} delta={seta(v(atual.impressoes, antes.impressoes), "sobe_bom")} />
        <Metrica rotulo="Cliques" valor={num(atual.cliques)} delta={seta(v(atual.cliques, antes.cliques), "sobe_bom")} />
      </div>

      <GraficoDeCusto dias={dias} periodoRotulo={periodoRotulo} ultimoDiaCorrendo={ultimoDiaCorrendo} />
    </div>
  );
}

const LINHAS: LinhaDoGrafico[] = ["cadastro", "conversa"];

const TEXTO_DA_LINHA: Record<LinhaDoGrafico, { nome: string; campanhas: string; total: string; custo: string; cor: string; rotulo: "top" | "bottom" }> = {
  cadastro: { nome: "Cadastro", campanhas: "formulário e landing page", total: "Cadastros", custo: "Custo por cadastro", cor: "highlight", rotulo: "top" },
  conversa: { nome: "Conversa", campanhas: "WhatsApp", total: "Conversas", custo: "Custo por conversa", cor: "primary", rotulo: "bottom" },
};

/** Números de uma linha no topo do gráfico: total, investido, média e a tendência. */
function ResumoDaLinha({ dias, linha }: { dias: MetaDiaRow[]; linha: LinhaDoGrafico }) {
  const t = TEXTO_DA_LINHA[linha];
  const { media, primeiraParaUltima, resultados, investido } = resumoDoGrafico(dias, linha);
  return (
    <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
      <p className="flex min-w-[7rem] items-center gap-2 font-bold">
        <span className="h-3 w-3 rounded-full" style={{ background: tone(t.cor) }} aria-hidden />
        {t.nome}
      </p>
      <div>
        <p className="text-eyebrow">{t.total}</p>
        <p className="text-lg font-bold tabular-nums">{num(resultados)}</p>
      </div>
      <div>
        <p className="text-eyebrow">Investido</p>
        <p className="text-lg font-bold tabular-nums">{reais(investido)}</p>
      </div>
      <div>
        <p className="text-eyebrow">Média do período</p>
        <p className="text-lg font-bold tabular-nums">{reais(media)}</p>
      </div>
      {primeiraParaUltima !== null && (
        <div>
          <p className="text-eyebrow">1ª semana → última</p>
          <p className={cn("flex items-center gap-1 text-lg font-bold tabular-nums",
            primeiraParaUltima <= 0 ? "text-success" : "text-destructive")}>
            {primeiraParaUltima <= 0 ? <ArrowDown className="h-4 w-4" aria-hidden /> : <ArrowUp className="h-4 w-4" aria-hidden />}
            {Math.round(Math.abs(primeiraParaUltima) * 100)}% {primeiraParaUltima <= 0 ? "melhor" : "pior"}
          </p>
        </div>
      )}
    </div>
  );
}

type PontoDoGrafico = { cx?: number; cy?: number; payload?: { dia: string } & Partial<Record<LinhaDoGrafico, number | null>> };

/**
 * Custo por cadastro e por conversa no mesmo gráfico (pedido de 03/12/2026),
 * para ver as duas linhas se cruzando. Cada linha segue contra a própria média
 * (tracejado na cor dela): o ponto verde/vermelho compara com essa média.
 */
function GraficoDeCusto({ dias, periodoRotulo, ultimoDiaCorrendo }: {
  dias: MetaDiaRow[]; periodoRotulo: string; ultimoDiaCorrendo: boolean;
}) {
  const medias = { cadastro: resumoDoGrafico(dias, "cadastro").media, conversa: resumoDoGrafico(dias, "conversa").media };
  const conversas = serieDeCusto(dias, "conversa");
  const serie = serieDeCusto(dias, "cadastro").map((d, i) => ({ dia: d.dia, rotulo: d.rotulo, cadastro: d.cpl, conversa: conversas[i]?.cpl ?? null }));
  const ultimo = serie.at(-1)?.dia;
  const temDado = serie.some((d) => d.cadastro !== null || d.conversa !== null);

  return (
    <section data-cartao aria-labelledby="custo-por-dia" className="rounded-2xl border border-border bg-card p-4">
      <h3 id="custo-por-dia" className="font-bold">Custo por cadastro e por conversa por dia · {periodoRotulo}</h3>
      <p className="text-xs text-muted-foreground">
        Cadastro = campanhas de formulário e landing page; conversa = campanhas de WhatsApp. Quanto menor, melhor. Passe o dedo nos dias para ver o detalhe.
      </p>
      <div className="mt-3 space-y-2">
        {LINHAS.map((linha) => <ResumoDaLinha key={linha} dias={dias} linha={linha} />)}
      </div>

      {temDado ? (
        <div className="mt-4 h-72">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={serie} margin={{ top: 24, right: 16, left: 0, bottom: 16 }}>
              <CartesianGrid stroke={chartGrid} vertical={false} strokeOpacity={0.4} />
              <XAxis dataKey="rotulo" {...chartAxis} />
              <YAxis hide domain={["dataMin - 2", "dataMax + 2"]} />
              <Tooltip
                {...chartTooltip}
                labelFormatter={(_, p) => (p?.[0]?.payload?.dia ? new Date(`${p[0].payload.dia}T12:00:00`).toLocaleDateString("pt-BR") : "")}
                formatter={(valor: number, chave: string) => [reais(valor), TEXTO_DA_LINHA[chave as LinhaDoGrafico]?.custo ?? chave]}
              />
              {LINHAS.map((linha) => medias[linha] !== null && (
                <ReferenceLine key={`media-${linha}`} y={medias[linha]!} stroke={tone(TEXTO_DA_LINHA[linha].cor)} strokeOpacity={0.6} strokeDasharray="5 5" />
              ))}
              {LINHAS.map((linha) => {
                const cor = tone(TEXTO_DA_LINHA[linha].cor);
                const media = medias[linha];
                return (
                  <Line
                    key={linha} {...chartStill} type="monotone" dataKey={linha} connectNulls stroke={cor} strokeWidth={2.5}
                    dot={({ cx, cy, payload }: PontoDoGrafico) => {
                      const valor = payload?.[linha];
                      if (cx === undefined || cy === undefined || valor == null) return <g key={`v-${linha}-${payload?.dia}`} />;
                      const correndo = ultimoDiaCorrendo && payload?.dia === ultimo;
                      return (
                        <circle
                          key={`${linha}-${payload?.dia}`} cx={cx} cy={cy} r={correndo ? 6 : 4.5}
                          fill={tone(media !== null && valor > media ? "destructive" : "success")}
                          stroke={correndo ? cor : tone("card")} strokeWidth={2}
                        />
                      );
                    }}
                  >
                    <LabelList dataKey={linha} position={TEXTO_DA_LINHA[linha].rotulo} offset={10} fontSize={11} fill={cor}
                      formatter={(valor: number | null) => (valor == null ? "" : decimal(valor))} />
                  </Line>
                );
              })}
            </LineChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <p className="py-10 text-center text-sm text-muted-foreground">Nenhum cadastro nem conversa de campanha no período.</p>
      )}

      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-success" aria-hidden />abaixo da média da linha</span>
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-destructive" aria-hidden />acima da média da linha</span>
        <span>- - - média do período, na cor de cada linha</span>
        {ultimoDiaCorrendo && <span>o último dia é hoje e ainda está correndo</span>}
      </div>
    </section>
  );
}
