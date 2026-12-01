import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "@/hooks/use-toast";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { PersonRecord, SaveLegacyDealInput } from "@/integrations/supabase/newSchema";
import { saveCcaAnalysis } from "@/components/pipeline/ccaData";
import { dbError } from "@/lib/supabaseError";
import DealDetailModal from "./DealDetailModal";

/**
 * "Construtora *" recusada: UMA frase, e presa ao campo.
 *
 * O E2E `admin/pipeline-negocio` batia em `strict mode violation` procurando
 * "escolha a construtora" — dois nós casavam ao mesmo tempo na criação de um
 * negócio sem construtora:
 *
 *   · a recusa, que viajava como erro de banco falso (`P0001`) até virar o
 *     toast "Erro ao salvar · Escolha a construtora: sem ela o negócio não
 *     entra na conferência documental."; e
 *   · o placeholder do Select de empreendimento, "Escolha a construtora antes",
 *     na tela desde que o formulário abriu — nenhum negócio novo nasce com
 *     construtora.
 *
 * Duas ordens com o mesmo começo para um problema só. Este teste conta os nós
 * (não pega o primeiro) e cobra o vínculo do único que sobra com o campo:
 * `aria-invalid` no Select e `aria-describedby` apontando para a frase. Cobra
 * também o que a contagem sozinha não vê — que a frase não voltou a viajar por
 * toast, que o foco vai até o campo (a frase nasce fora da área visível de quem
 * clicou no rodapé) e que ela aparece junto da recusa de participante, e não um
 * campo obrigatório por clique.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/hooks/use-toast", () => ({ toast: vi.fn() }));

// `revisaCca` desliga só `cca.review`: o gerente que abre a aba CCA sem poder
// editá-la (19/10/2026).
const auth = vi.hoisted(() => ({ revisaCca: true }));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "u1" },
    isAdmin: true,
    roles: ["admin"],
    canEnterStage: () => true,
    can: (permission: string) => permission !== "cca.review" || auth.revisaCca,
  }),
}));

vi.mock("@/components/pipeline/data", () => ({
  useCanExitStage: () => () => true,
  useSelectableBrokers: () => ({ data: [], isPending: false, error: null }),
  useSelectableLeaders: () => ({ data: null, isPending: false, error: null }),
  useDealWriteLock: () => ({ readOnly: false, reason: null, month: null }),
}));

vi.mock("@/integrations/supabase/leads", () => ({ listDeveloperProjects: async () => [] }));
const releitura = vi.hoisted(() => ({ atual: null as Record<string, unknown> | null }));
vi.mock("@/integrations/supabase/newSchema", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/integrations/supabase/newSchema")>()),
  listLegacyDeals: async () => (releitura.atual ? [releitura.atual] : []),
}));
vi.mock("@/integrations/supabase/cca", () => ({ usePosicaoNaFilaCca: () => null }));
// A faixa "Próximo passo" tem teste próprio (DealDocumentUpload); aqui o assunto é o salvar da ficha.
vi.mock("@/components/DealDocumentUpload", () => ({ default: () => null }));

// O formulário lê o catálogo de status por `useQuery`, e este teste monta sem
// `QueryClientProvider`: sem catálogo, o formulário mostra só o valor gravado.
vi.mock("@/integrations/supabase/dealStatuses", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/integrations/supabase/dealStatuses")>()),
  useDealStatusCatalog: () => ({ data: undefined, isPending: true, error: null }),
}));

vi.mock("@/components/pipeline/ccaData", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/pipeline/ccaData")>()),
  saveCcaAnalysis: vi.fn(),
}));

// A aba CCA de verdade consulta o caso no banco; aqui ela só entrega a análise
// que a analista digitou, pelo mesmo `onChange` do pai.
vi.mock("@/components/pipeline/DealCcaPanel", async () => {
  const { useEffect } = await import("react");
  return {
    DealCcaPanel: ({ onChange }: { onChange: (next: Record<string, string>) => void }) => {
      useEffect(() => { onChange({ parecer: "Renda comprovada" }); }, [onChange]);
      return null;
    },
  };
});

vi.mock("@/components/pipeline/DealCommentsPanel", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/pipeline/DealCommentsPanel")>()),
  countDealComments: async () => 0,
}));

/** Corretor logado: `emptyDeal` o coloca em `broker1_id`, então a cobrança de
 *  participante (que vem ANTES da construtora) já está satisfeita. */
const corretor: PersonRecord = {
  id: "u1", user_id: "u1", name: "Corretor E2E", full_name: "Corretor E2E",
  email: null, phone: null, avatar_url: null, active: true, status: "active",
  roles: ["broker"], role: "broker", team_id: null, team: "", manager_id: null, director_id: null,
};

const etapas = [{ id: "s1", code: "incomplete", label: "Incompleto", position: 1 }];

/** Desmontagem no `afterEach`, e não no fim de cada caso: um `expect` que falha
 *  interrompe o caso, o modal daquele teste ficaria no DOM e o teste seguinte
 *  clicaria no botão errado — uma falha viraria duas, com a segunda mentindo. */
const montados: { root: Root; container: HTMLElement }[] = [];

// Cada caso lê as chamadas do toast: sem isto o veredito dependeria da ordem.
// Chaves de propósito: função devolvida pelo `beforeEach` o vitest chama como
// limpeza no fim do caso — e `mockClear()` devolve o próprio mock.
beforeEach(() => { vi.mocked(toast).mockClear(); });

afterEach(async () => {
  await act(async () => { montados.forEach(({ root }) => root.unmount()); });
  montados.splice(0).forEach(({ container }) => container.remove());
});

async function abrirNovoNegocio(people: PersonRecord[] = [corretor]) {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  montados.push({ root, container });
  const onSave = vi.fn(async () => undefined);
  await act(async () => {
    root.render(
      <DealDetailModal
        open
        onClose={() => undefined}
        onSave={onSave}
        people={people}
        developers={[{ id: "d1", name: "Construtora Um" }]}
        stages={etapas}
      />,
    );
  });
  return { onSave };
}

/** Só as folhas: contar ancestrais transformaria um nó em cinco. */
const nosComTexto = (padrao: RegExp) =>
  [...document.body.querySelectorAll("*")]
    .filter((no) => no.children.length === 0 && padrao.test(no.textContent ?? ""));

async function preencherCliente(nome: string) {
  const campo = document.body.querySelector<HTMLInputElement>('input[id$="-client"]');
  if (!campo) throw new Error("o campo de cliente sumiu do formulário");
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(campo, nome);
    campo.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function clicarCriar() {
  const botao = [...document.body.querySelectorAll("button")]
    .find((b) => /criar negócio/i.test(b.textContent ?? ""));
  if (!botao) throw new Error("o botão de criar sumiu do rodapé");
  await act(async () => { botao.click(); });
}

describe("DealDetailModal · renda informal do cliente 2", () => {
  it("mostra toggle e área independentes apenas quando há segundo cliente", async () => {
    await abrirNovoNegocio();
    const campo = (sufixo: string) => document.body.querySelector<HTMLElement>(`[id$="-${sufixo}"]`);
    expect(campo("informal2")).toBeNull();
    await act(async () => campo("second-client")!.click());
    expect(campo("informal2")).not.toBeNull();
    expect(campo("segmento2")).toBeNull();
    await act(async () => campo("informal2")!.click());
    expect(campo("segmento2")).not.toBeNull();
    expect(campo("segmento")).toBeNull();
    await act(async () => campo("informal")!.click());
    expect(campo("segmento")).not.toBeNull();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(campo("segmento2"), "Entregas");
      campo("segmento2")!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect((campo("segmento") as HTMLInputElement).value).toBe("");
    await act(async () => campo("informal2")!.click());
    expect(campo("segmento2")).toBeNull();
    await act(async () => campo("informal2")!.click());
    expect((campo("segmento2") as HTMLInputElement).value).toBe("Entregas");
    await act(async () => campo("second-client")!.click());
    expect(campo("informal2")).toBeNull();
    expect(campo("segmento2")).toBeNull();
    expect(campo("segmento")).not.toBeNull();
  });
});

describe("DealDetailModal · negócio sem construtora", () => {
  it("recusa a criação com UMA frase só, e ela pertence ao campo", async () => {
    const { onSave } = await abrirNovoNegocio();
    await preencherCliente("Cliente Sem Construtora");
    await clicarCriar();

    // Nada foi gravado: a recusa acontece antes de `onSave` (é ele que chama
    // `saveLegacyDeal`), então o negócio sem construtora não chega ao banco.
    expect(onSave).not.toHaveBeenCalled();

    const frases = nosComTexto(/escolha a construtora/i);
    expect(
      frases.map((no) => no.textContent),
      "a tela repetiu a mesma ordem em dois lugares",
    ).toHaveLength(1);

    const gatilho = document.body.querySelector<HTMLElement>('[id$="-developer"]');
    expect(gatilho?.getAttribute("aria-invalid")).toBe("true");
    expect(gatilho?.getAttribute("aria-describedby")).toBe(frases[0].id);
    expect(frases[0].getAttribute("role")).toBe("alert");

    // A frase nasce ~13 campos acima do rodapé de onde partiu o clique. Sem o
    // foco no gatilho, o operador não veria nada mudar na tela e o leitor de
    // tela nada reanunciaria numa segunda tentativa.
    expect(document.activeElement).toBe(gatilho);

    // O toast era o OUTRO nó do `strict mode violation`, e o `catch` que o
    // produzia continua no arquivo: contar nós do DOM sozinho não pegaria a
    // volta dele, porque o toast é montado fora deste container.
    const emToast = vi.mocked(toast).mock.calls
      .some((args) => /escolha a construtora/i.test(JSON.stringify(args)));
    expect(emToast, "a recusa da construtora voltou a viajar por toast").toBe(false);
  });

  it("cobra construtora e participante na MESMA tentativa", async () => {
    // `people` vazio: ninguém entra em `broker1_id`, então a recusa de
    // participante (que vem antes) dispara. A da construtora precisa aparecer
    // junto — senão o operador resolve uma, clica de novo e descobre a outra.
    const { onSave } = await abrirNovoNegocio([]);
    await preencherCliente("Cliente Sem Nada");
    await clicarCriar();

    expect(onSave).not.toHaveBeenCalled();
    expect(nosComTexto(/escolha a construtora/i)).toHaveLength(1);
    const participante = vi.mocked(toast).mock.calls
      .some((args) => /corretor ou gerente/i.test(JSON.stringify(args)));
    expect(participante, "a falta de participante deixou de ser avisada").toBe(true);
  });
});

/**
 * São duas gravações — o negócio e a análise do CCA. Se só a segunda falha, o
 * aviso não pode dizer que nada foi gravado, e o modal não pode fechar: fechar
 * apagava da tela a análise que a analista acabou de digitar.
 */
describe("DealDetailModal · análise do CCA", () => {
  const negocioComCaso: SaveLegacyDealInput = {
    id: "d9", client: "Cliente CCA", developer: "Construtora Um", developer_id: "d1", project: "Residencial Um", unit: "101",
    status: "PROPOSTA", stage: "incomplete", broker1: "Corretor E2E", broker1_id: "u1", manager1: "",
    deal_value: 0, active: true, created_at: "2026-09-01T12:00:00.000Z", month_base: "09/2026", notes: "",
  };

  async function salvarComAnalise() {
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    montados.push({ root, container });
    const onSave = vi.fn(async () => undefined);
    const onClose = vi.fn();
    await act(async () => {
      root.render(
        <DealDetailModal
          deal={negocioComCaso}
          open
          closeOnSave
          onClose={onClose}
          onSave={onSave}
          people={[corretor]}
          developers={[{ id: "d1", name: "Construtora Um" }]}
          stages={etapas}
        />,
      );
    });
    const aba = [...document.body.querySelectorAll<HTMLElement>('[role="tab"]')]
      .find((b) => b.textContent === "CCA");
    if (!aba) throw new Error("a aba CCA sumiu do modal");
    await act(async () => { aba.click(); });

    const confirmar = [...document.body.querySelectorAll("button")]
      .find((b) => /confirmar alterações/i.test(b.textContent ?? ""));
    if (!confirmar) throw new Error("o botão de confirmar sumiu do rodapé");
    // O `setTimeout` deixa a cadeia de `await` do `handleSave` terminar dentro do `act`.
    await act(async () => {
      confirmar.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return { onSave, onClose };
  }

  beforeEach(() => { vi.mocked(saveCcaAnalysis).mockReset(); });

  it("se só a análise falha, diz isso e mantém o modal aberto", async () => {
    vi.mocked(saveCcaAnalysis).mockRejectedValue(
      dbError("cca_cases", { code: "P0001", message: "Seu perfil não pode analisar este caso." }),
    );
    const { onSave, onClose } = await salvarComAnalise();

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(saveCcaAnalysis).toHaveBeenCalledWith("d9", { parecer: "Renda comprovada" });
    expect(toast).toHaveBeenCalledWith({
      variant: "destructive",
      title: "Não foi possível salvar a análise do CCA",
      description: "O negócio foi atualizado. Seu perfil não pode analisar este caso.",
    });
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ variant: "success" }));
    expect(onClose, "o modal fechou e levou a análise digitada").not.toHaveBeenCalled();
  });

  it("com as duas gravações confirmadas, avisa sucesso e só então fecha", async () => {
    vi.mocked(saveCcaAnalysis).mockResolvedValue(undefined);
    const { onClose } = await salvarComAnalise();

    expect(toast).toHaveBeenCalledWith({ variant: "success", title: "Negócio atualizado" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("sem permissão de CCA, salva o negócio sem tentar gravar a análise que só leu", async () => {
    auth.revisaCca = false;
    try {
      const { onClose } = await salvarComAnalise();
      expect(saveCcaAnalysis).not.toHaveBeenCalled();
      expect(toast).toHaveBeenCalledWith({ variant: "success", title: "Negócio atualizado" });
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      auth.revisaCca = true;
    }
  });
});

/**
 * Reativado em outra tela, o negócio abria com a cópia antiga da lista (OFF) e
 * o salvamento de "Enviar ao gerente" tentava gravar OFF de volta (01/12/2026).
 */
describe("DealDetailModal · situação relida do banco ao abrir", () => {
  afterEach(() => { releitura.atual = null; });

  it("grava o Status 2 que está no banco, não o OFF da cópia da lista", async () => {
    releitura.atual = {
      id: "d7", status: "INCOMPLETO", status_detail: "INCOMPLETO", outcome: "open",
      lost_reason: null, status_group_id: null, month_base: "11/2026", stage: "incomplete",
    };
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    montados.push({ root, container });
    const onSave = vi.fn(async (_deal: SaveLegacyDealInput) => undefined);
    await act(async () => {
      root.render(
        <DealDetailModal
          deal={{
            id: "d7", client: "Cliente Reativado", developer: "Construtora Um", developer_id: "d1",
            project: "Residencial Um", unit: "101", status: "OFF", status_detail: "OFF", outcome: "lost",
            lost_reason: "OFF", stage: "incomplete", broker1: "Corretor E2E", broker1_id: "u1", manager1: "",
            deal_value: 0, active: false, created_at: "2026-09-01T12:00:00.000Z", month_base: "11/2026", notes: "",
          }}
          open
          onClose={() => undefined}
          onSave={onSave}
          people={[corretor]}
          developers={[{ id: "d1", name: "Construtora Um" }]}
          stages={etapas}
        />,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const confirmar = [...document.body.querySelectorAll("button")]
      .find((b) => /confirmar alterações/i.test(b.textContent ?? ""));
    if (!confirmar) throw new Error("o botão de confirmar sumiu do rodapé");
    await act(async () => {
      confirmar.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(onSave, "a ficha não chegou a salvar").toHaveBeenCalled();
    expect(onSave.mock.calls[0][0]).toMatchObject({ status: "INCOMPLETO", outcome: "open", lost_reason: null });
  });
});
