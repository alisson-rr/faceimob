import { Fragment, useEffect, useId, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { usePosicaoNaFilaCca } from "@/integrations/supabase/cca";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { describeError } from "@/lib/supabaseError";
import { useAuth } from "@/contexts/AuthContext";
import type { DealStage } from "@/types/crm";
import { toast } from "@/hooks/use-toast";
import {
  dealStageCodeFor, listLegacyDeals, primaryRole, type PersonRecord, type SaveLegacyDealInput,
} from "@/integrations/supabase/newSchema";
import {
  DealCcaPanel, DealCommentsPanel, DealForm, dealDocumentNumberError, dealRequiredError, saveCcaAnalysis, useDealWriteLock,
  type CcaAnalysis, type PipelineStage,
} from "@/components/pipeline";
import { CorrigirNomeProponentes } from "@/components/pipeline/CorrigirNomeProponentes";
import { addDealComment } from "@/components/pipeline/DealCommentsPanel";
import { BaixaPendenciaContrato } from "@/components/pipeline/BaixaPendenciaContrato";
import { encerrarContrato, marcarOff } from "@/integrations/supabase/dealStatuses";
import { MovimentoDoNegocio } from "@/components/pipeline/MovimentoDoNegocio";
import { ConferenciaGerenteDialog } from "@/components/pipeline/ConferenciaGerenteDialog";
import { submitDealForManagerReview } from "@/integrations/supabase/documents";
import { BatidaCpfDialog } from "@/components/pipeline/BatidaCpfDialog";
import {
  assumirNegocioDoCpf, cpfsParaBatida, negocioDoCpf, type NegocioDoCpf,
} from "@/integrations/supabase/batidaCpf";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { vendaTemCard } from "@/components/pipeline/useDealActions";
import DealDocumentUpload from "@/components/DealDocumentUpload";
import DealHistoryPanel from "@/components/DealHistoryPanel";
import TaskPanel from "@/components/TaskPanel";
import VisitPanel from "@/components/VisitPanel";

interface Props {
  /** `null`/ausente = criar. É o único editor de negócio da aplicação (A02). */
  deal?: SaveLegacyDealInput | null;
  open: boolean;
  onClose: () => void;
  /** Devolve o id gravado; o negócio novo precisa dele para o comentário inicial. */
  onSave: (deal: SaveLegacyDealInput) => Promise<string | void>;
  onReviewChanged?: () => void | Promise<void>;
  people: PersonRecord[];
  developers: { id: string; name: string }[];
  /** Catálogo de etapas — traz o `id` que `can_enter_stage()` autoriza. */
  stages: PipelineStage[];
  /** Mês-base sugerido para um negócio novo (o do ciclo aberto do game). */
  defaultMonth?: string;
  /** Fecha o modal só depois de TODAS as gravações (negócio e análise do CCA).
   *  Fechar dentro de `onSave` apagava a análise digitada quando só ela falhava. */
  closeOnSave?: boolean;
  /** Negócio encerrado assumido na batida de CPF: quem abriu a ficha o mostra. */
  onAssumido?: (dealId: string) => void | Promise<void>;
  /** Aba aberta ao entrar por um atalho, como a fila de conferência documental. */
  initialTab?: TabKey;
}

export type TabKey = "detalhes" | "anexos" | "agenda" | "historico" | "cca" | "negocio";

/**
 * Negócio em branco.
 *
 * `broker1_id` nasce com o próprio usuário quando ele é corretor: o direito de
 * editar o negócio vem de estar em `deal_participants` (`can_edit_deal`), então
 * criar um negócio sem nenhum participante trancaria o criador para fora do que
 * ele acabou de criar — sem conseguir nem reabrir para corrigir.
 *
 * "Ser corretor" aqui é `primaryRole(roles) === 'broker'`, a mesma precedência
 * que a migration 0048 aplica no gatilho `deals_add_creator_participant`, e não
 * `roles.includes('broker')`: `handle_new_auth_user` (0002) dá `broker` a TODO
 * perfil novo e nunca o retira, então admin, gerente e diretor caíam neste
 * pré-preenchimento, viravam "Corretor 1" com 100% do rateio de VGV e os pontos
 * de venda do game — exatamente o que a 0048 tirou do banco e que este
 * formulário estava recolocando por cima. Para eles o campo nasce vazio e a
 * escolha é ato explícito; ninguém fica trancado fora do negócio: admin e CCA
 * passam por `has_permission('cca.review')` e gerente/diretor ganham a própria
 * linha pelo gatilho da 0048.
 */
const emptyDeal = (stageCode: string, month?: string, selfBrokerId?: string): SaveLegacyDealInput => ({
  client: "", developer: "", project: "", unit: "",
  // Em branco de propósito (21/11/2026): o Status 2 é obrigatório e quem cria escolhe.
  status: "",
  // Fronteira: o código vem do catálogo do banco e `DealStage` é o espelho dele.
  stage: stageCode as DealStage,
  broker1: "", manager1: "", deal_value: 0,
  broker1_id: selfBrokerId ?? null,
  active: true, created_at: new Date().toISOString(), month_base: month, notes: "",
});

/**
 * Editor do negócio — criar e editar pelo mesmo lugar.
 *
 * Havia dois caminhos gravando o mesmo registro (achado A02): este modal e um
 * diálogo inline no Pipeline, que salvava um subconjunto dos campos (sem
 * gerentes, sem dados do cliente além do nome, sem Status 2). Ficou este, com
 * `deal` opcional para o caso de criação; o inline saiu.
 *
 * As abas que dependem do `id` do negócio (anexos, agenda, histórico, CCA) só
 * abrem depois de salvar — antes elas consultavam com um id inexistente.
 */
export default function DealDetailModal({
  deal, open, onClose, onSave, onReviewChanged, people, developers, stages, defaultMonth, closeOnSave, onAssumido,
  initialTab = "detalhes",
}: Props) {
  const { user, can } = useAuth();
  const id = useId();
  const field = (name: string) => `${id}-${name}`;

  const [form, setForm] = useState<SaveLegacyDealInput>(() => {
    if (deal) return { ...deal };
    const self = people.find((person) => person.id === user?.id && primaryRole(person.roles) === "broker");
    return emptyDeal(stages[0]?.code ?? "incomplete", defaultMonth, self?.id);
  });
  const [tab, setTab] = useState<TabKey>(initialTab);
  // Aba visitada fica montada (escondida) até a ficha fechar: o texto que o
  // corretor e a CCA começam numa aba sobrevive à ida a outra para consultar
  // (pedido de 06/10/2026). Antes cada troca desmontava o painel e o rascunho ia junto.
  const [visitadas, setVisitadas] = useState<ReadonlySet<TabKey>>(() => new Set(["detalhes", initialTab]));
  const montada = (key: TabKey) => tab === key || visitadas.has(key);
  /** Renova as etapas Negócio e Anexos juntas depois de uma decisão. */
  const [versaoDossie, setVersaoDossie] = useState(0);
  const [cca, setCca] = useState<CcaAnalysis>({});
  const [saving, setSaving] = useState(false);
  /** Negócio novo: comentário que entra nos comentários do Cadastro depois de criado. */
  const [comentarioInicial, setComentarioInicial] = useState("");
  /** Já houve uma tentativa de salvar. Só depois dela o campo obrigatório vazio
   *  vira erro: cobrar antes pintaria de vermelho um formulário recém-aberto. */
  const [tentouSalvar, setTentouSalvar] = useState(false);

  // A MESMA resposta que desabilita os campos (`DealForm` chama este hook com
  // este mesmo `form`). Enquanto só o formulário a lia, o mês fechado e o perfil
  // sem escrita deixavam ~40 campos cinzas com "Confirmar alterações"
  // habilitado: o clique ia ao banco só para voltar recusado por
  // `deals_guard_closed_month`/`can_edit_deal`. Gesto que a tela oferece e o
  // banco recusa é exatamente o que `useDealWriteLock` existe para eliminar.
  const lock = useDealWriteLock(form);

  // Derivado na renderização, não guardado em state: escolher a construtora
  // apaga a frase no mesmo instante, sem efeito nem segundo clique em salvar.
  const requiredError = tentouSalvar ? dealRequiredError(form) : null;
  const developerError = requiredError?.toLowerCase().includes("construtora") ? requiredError : null;
  const projectError = requiredError?.toLowerCase().includes("empreendimento") ? requiredError : null;
  const documentNumberError = tentouSalvar ? dealDocumentNumberError(form) : null;

  /** Negócio criado pelo popup de conferência: a ficha fica aberta, agora como
   *  edição, para anexar os documentos e enviar ao gerente. */
  const [criadoId, setCriadoId] = useState<string | null>(null);
  const dealId = deal?.id ?? criadoId;
  const isNew = !dealId;
  const dossieMudou = async () => {
    setVersaoDossie((v) => v + 1);
    await onReviewChanged?.();
  };
  const posicaoNaFila = usePosicaoNaFilaCca(dealId ?? null);
  /** Popup "Conferência do gerente" (Status 2 Em análise / Esteira Ágil). */
  const [conferencia, setConferencia] = useState<{ enviando: boolean; erro: string | null } | null>(null);
  const [mensagemEnvio, setMensagemEnvio] = useState("");
  /** Batida de CPF que achou negócio (0179). */
  const [batida, setBatida] = useState<{ negocio: NegocioDoCpf; enviando: boolean; erro: string | null } | null>(null);

  /** Renova a lista de comentários do Cadastro quando outra aba comenta (CCA, OFF). */
  const [versaoComentarios, setVersaoComentarios] = useState(0);

  const patch = (next: Partial<SaveLegacyDealInput>) =>
    setForm((previous) => ({ ...previous, ...next }));

  // A ficha nasce da cópia que a lista guardou. Reativado em outra tela (ou com
  // a lista ainda não recarregada), o negócio abria como OFF e o primeiro
  // salvamento — inclusive o de "Enviar ao gerente" — tentava gravar OFF de
  // volta e era recusado (01/12/2026). Relê a situação no banco ao abrir; só
  // troca se a pessoa ainda não mexeu no Status 2.
  const statusAoAbrir = deal?.status;
  useEffect(() => {
    const idAberto = deal?.id;
    if (!idAberto) return;
    const controle = new AbortController();
    listLegacyDeals(controle.signal, { ids: [idAberto] })
      .then(([atual]) => {
        if (!atual || atual.status === statusAoAbrir) return;
        setForm((previous) => previous.status !== statusAoAbrir ? previous : {
          ...previous,
          status: atual.status,
          status_detail: atual.status_detail,
          status_group_id: atual.status_group_id,
          status_group_code: atual.status_group_code,
          lost_reason: atual.lost_reason,
          outcome: atual.outcome,
          month_base: atual.month_base,
          stage: atual.stage,
          stage_id: atual.stage_id,
        });
      })
      .catch(() => { /* sem releitura: segue com a cópia da lista, como antes */ });
    return () => controle.abort();
  }, [deal?.id, statusAoAbrir]);

  /** Grava o negócio. Devolve o id gravado, ou `null` quando nada foi gravado
   *  (a recusa já foi mostrada). `fechar: false` mantém a ficha aberta. */
  const handleSave = async (
    { fechar = Boolean(closeOnSave), avisar = true, alterar }: {
      fechar?: boolean; avisar?: boolean;
      /** Campos trocados junto com o salvamento (o OFF do Cadastro), sem esperar o `setForm`. */
      alterar?: Partial<SaveLegacyDealInput>;
    } = {},
  ): Promise<string | null> => {
    const preenchida = alterar ? { ...form, ...alterar } : form;
    // Negócio novo salvo sem escolher o Status 2 nasce INCOMPLETO (23/11/2026):
    // o campo nunca fica em branco, e quem quer outro status escolhe na lista.
    const ficha = isNew && !preenchida.status?.trim() ? { ...preenchida, status: "INCOMPLETO" } : preenchida;
    // Liga antes da primeira recusa, e não depois delas: o formulário nasce sem
    // corretor E sem construtora, então cobrar um campo por clique fazia o
    // operador descobrir a segunda pendência só na tentativa seguinte. Ligado
    // aqui, as duas aparecem juntas — e um formulário recém-aberto continua sem
    // nada pintado de vermelho, porque ninguém clicou em salvar ainda.
    setTentouSalvar(true);
    if (!ficha.client.trim()) {
      toast({ variant: "destructive", title: "O nome do cliente é obrigatório" });
      return null;
    }
    // Sem participante o negócio nasce fora do alcance de `can_edit_deal()`:
    // ninguém além de admin e CCA conseguiria abri-lo de novo.
    if (!ficha.broker1_id && !ficha.manager1_id) {
      toast({
        variant: "destructive",
        title: "Escolha ao menos um corretor ou gerente",
        description: "É o vínculo que dá acesso ao negócio depois de salvo.",
      });
      return null;
    }
    // "Construtora *" é recusa de CAMPO, e por isso não vai para toast: a frase
    // aparece uma vez, presa ao Select que a causou (`aria-invalid` +
    // `aria-describedby`), e o mesmo `dealRequiredError` continua guardando a
    // gravação em `Pipeline.onSave` para qualquer caminho que não passe aqui.
    // A frase fica na aba "Detalhes", e é onde o operador está: `dealRequiredError`
    // só cobra na CRIAÇÃO, e no negócio novo as outras quatro abas estão
    // desabilitadas até existir um `id`.
    const obrigatorio = dealRequiredError(ficha);
    if (obrigatorio) {
      // Sem levar o foco, o clique não muda nada VISÍVEL: o rodapé rola junto
      // com o conteúdo do diálogo, então quem clica em "Criar negócio" está no
      // fim, e a frase nasce ~13 campos acima, fora da área visível — a tela
      // pareceria travada. Focar o gatilho rola até ele, dá ao teclado o ponto
      // de partida certo e faz o leitor de tela reler o campo com a frase
      // ligada por `aria-describedby` a cada nova tentativa.
      document.getElementById(field(obrigatorio.toLowerCase().includes("empreendimento") ? "project" : "developer"))?.focus();
      return null;
    }
    // Depois das recusas de campo: elas aparecem juntas, presas ao campo.
    if (!ficha.status?.trim()) {
      toast({ variant: "destructive", title: "Escolha o Status 2 do negócio", description: "Nenhum negócio pode ficar com o Status 2 em branco." });
      document.getElementById(field("status"))?.focus();
      return null;
    }
    const documentoInvalido = dealDocumentNumberError(ficha);
    if (documentoInvalido) {
      const ids = { cpf: "cpf", numero_pis: "pis", cpf2: "cpf2", numero_pis2: "pis2" } as const;
      document.getElementById(field(ids[documentoInvalido.field]))?.focus();
      return null;
    }
    // Batida de CPF (0179): um CPF, um negócio. Sem a resposta não cadastra — o
    // banco recusaria o CPF repetido de qualquer forma, com frase pior.
    if (isNew) {
      const cpfs = cpfsParaBatida(ficha);
      if (cpfs.length > 0) {
        try {
          const achado = await negocioDoCpf(cpfs);
          if (achado) {
            setBatida({ negocio: achado, enviando: false, erro: null });
            return null;
          }
        } catch (err) {
          toast({
            variant: "destructive",
            title: "Não foi possível conferir o CPF",
            description: describeError(err, "Tente de novo em instantes."),
          });
          return null;
        }
      }
    }
    setSaving(true);
    // São duas escritas: se só a análise do CCA falhar, o negócio JÁ foi gravado
    // e o aviso não pode dizer que nada foi salvo.
    let negocioGravado = false;
    // Negócio que passa a "Fechado" com corretor no rateio vira venda com card
    // próprio do `EngagementLayer`: o sucesso daqui sairia em cima dele.
    const virouVenda = dealStageCodeFor(ficha) === "closed" && (!deal || dealStageCodeFor(deal) !== "closed")
      && vendaTemCard(ficha);
    try {
      const novoId = await onSave(ficha);
      negocioGravado = true;
      const gravado = typeof novoId === "string" ? novoId : dealId;
      // Comentário escrito na criação: a aba Comentários só existe depois do id.
      const comentario = comentarioInicial.trim();
      if (isNew && comentario) {
        try {
          if (typeof novoId !== "string") throw new Error("o negócio voltou sem id");
          await addDealComment(novoId, comentario);
        } catch (err) {
          toast({
            variant: "destructive",
            title: "Negócio criado, mas o comentário não foi salvo",
            description: `${describeError(err, "O comentário não foi gravado.")} Abra o negócio e escreva de novo nos comentários do Cadastro.`,
          });
        }
      }
      // Só quem edita a análise a grava (`cca.review`, a mesma trava do painel).
      // Abrir a aba CCA semeia `cca` com o que está no banco para qualquer um;
      // sem esta guarda o gerente que só olhou a aba via a gravação falhar e,
      // com ela, a aprovação da conferência que vinha logo depois (19/10/2026).
      if (dealId && can("cca.review") && Object.keys(cca).length > 0) await saveCcaAnalysis(dealId, cca);
      if (avisar && !virouVenda) toast({ variant: "success", title: isNew ? "Negócio criado! 🚀" : "Negócio atualizado" });
      if (fechar) {
        onClose();
      } else if (isNew && gravado) {
        setCriadoId(gravado);
        // O Status 2 gravado (INCOMPLETO, quando ninguém escolheu) vai junto:
        // com a ficha ainda em branco, o próximo salvamento — o envio para
        // análise, por exemplo — recusava "Escolha o Status 2" até fechar e
        // reabrir (25/11/2026).
        patch({ id: gravado, status: ficha.status });
        setComentarioInicial("");
      }
      return gravado;
    } catch (err) {
      toast(negocioGravado
        ? {
          variant: "destructive",
          title: "Não foi possível salvar a análise do CCA",
          description: `O negócio foi atualizado. ${describeError(err, "A análise não foi gravada.")}`,
        }
        : {
          variant: "destructive",
          title: isNew ? "Não foi possível criar o negócio" : "Não foi possível salvar o negócio",
          description: describeError(err, isNew ? "O negócio não foi gravado." : "As alterações não foram gravadas."),
        });
      return null;
    } finally {
      setSaving(false);
    }
  };

  // Negócio já gravado e sem escrita (gerente de outro rateio, por exemplo):
  // o envio vai direto, sem regravar a ficha que o banco recusaria.
  const gravarAntesDoEnvio = () =>
    (dealId && lock.readOnly ? Promise.resolve(dealId) : handleSave({ fechar: false, avisar: false }));

  const enviarConferencia = async (mensagem: string) => {
    setConferencia({ enviando: true, erro: null });
    const gravado = await gravarAntesDoEnvio();
    if (!gravado) {
      setConferencia({ enviando: false, erro: "O negócio não foi gravado: confira o aviso e tente de novo." });
      return;
    }
    try {
      await submitDealForManagerReview(gravado, mensagem, "agil");
      patch({ document_review_status: "pending" });
      await onReviewChanged?.();
      toast({
        variant: "success",
        title: "Análise enviada para conferência",
        description: "O gerente recebeu o aviso com a sua mensagem.",
      });
      setConferencia(null);
      // Enviado: o card fecha e o toast acima confirma (pedido de 14/10/2026).
      onClose();
    } catch (err) {
      setConferencia({ enviando: false, erro: describeError(err, "O envio ao gerente não foi feito.") });
    }
  };

  // Batida ao sair do campo CPF (0205): o corretor sabe na hora, não só ao
  // salvar. Um CPF já conferido não abre o popup de novo a cada saída do campo.
  const cpfConferido = useRef<string | null>(null);
  const conferirCpf = async (cpf: string) => {
    const digitos = cpfsParaBatida({ cpf })[0];
    if (!digitos || cpfConferido.current === digitos) return;
    cpfConferido.current = digitos;
    try {
      const achado = await negocioDoCpf([digitos]);
      if (achado) setBatida({ negocio: achado, enviando: false, erro: null });
    } catch {
      // Sem resposta agora, a batida roda de novo ao salvar.
      cpfConferido.current = null;
    }
  };

  const assumir = async (comentario: string) => {
    if (!batida) return;
    setBatida({ ...batida, enviando: true, erro: null });
    try {
      await assumirNegocioDoCpf(batida.negocio.deal_id, comentario);
      toast({
        variant: "success",
        title: "Negociação retomada",
        description: "O negócio veio com dados, histórico e documentos, e você é o corretor agora.",
      });
      setBatida(null);
      onClose();
      await onAssumido?.(batida.negocio.deal_id);
    } catch (err) {
      setBatida({ ...batida, enviando: false, erro: describeError(err, "O negócio não foi assumido.") });
    }
  };

  const irParaAnexos = async (mensagem: string) => {
    if (isNew) {
      setConferencia({ enviando: true, erro: null });
      const gravado = await handleSave({ fechar: false });
      if (!gravado) {
        setConferencia({ enviando: false, erro: "O negócio não foi gravado: confira o aviso e tente de novo." });
        return;
      }
    }
    setMensagemEnvio(mensagem);
    setConferencia(null);
    // Direto, sem `abrirAba`: a ficha nova já foi gravada acima, e nesta
    // renderização `isNew` ainda é verdadeiro — `abrirAba` gravaria de novo.
    // Anexa primeiro; a mensagem fica guardada e abre a Esteira Ágil na etapa Negócio.
    setTab("anexos");
    setVisitadas((atual) => new Set([...atual, "anexos"]));
  };

  /** OFF: o banco grava o Status 2 e o motivo como comentário, juntos (`marcar_off`). */
  const aplicarOff = async (motivo: string, valorOff: string): Promise<boolean> => {
    if (!dealId) return false;
    try {
      await marcarOff(dealId, motivo);
    } catch (err) {
      toast({ variant: "destructive", title: "Não foi possível marcar OFF", description: describeError(err, "Tente de novo.") });
      return false;
    }
    patch({ status: valorOff, status_group_id: undefined });
    setVersaoComentarios((v) => v + 1);
    toast({ variant: "success", title: "Negócio em OFF", description: "O motivo ficou nos comentários." });
    await dossieMudou();
    onClose();
    return true;
  };

  // Contrato não vai para OFF (0341): o banco escolhe Queda ou Distrato pelo mês.
  const aplicarEncerramento = async (motivo: string): Promise<boolean> => {
    if (!dealId) return false;
    let resultado = "";
    try {
      resultado = await encerrarContrato(dealId, motivo);
    } catch (err) {
      toast({ variant: "destructive", title: "Não foi possível encerrar o contrato", description: describeError(err, "Tente de novo.") });
      return false;
    }
    setVersaoComentarios((v) => v + 1);
    toast({ variant: "success", title: resultado === "DISTRATO" ? "Distrato registrado" : "Queda registrada", description: "O motivo ficou no histórico." });
    await dossieMudou();
    onClose();
    return true;
  };

  // Negócio novo: as outras abas precisam do id. Clicar nelas grava a ficha
  // (com as mesmas cobranças do "Criar negócio") e abre a aba — antes elas
  // nasciam apagadas e o corretor achava que não podia anexar nem comentar
  // (05/10/2026).
  const abrirAba = async (key: TabKey) => {
    if (isNew && key !== "detalhes") {
      if (saving) return;
      const gravado = await handleSave({ fechar: false });
      if (!gravado) return;
    }
    setTab(key);
    setVisitadas((atual) => (atual.has(key) ? atual : new Set([...atual, key])));
  };

  // Roadmap do negócio (10/10/2026): uma linha, na ordem do caminho, com o
  // Negócio em verde no fim — é lá que o dossiê segue para o gerente e o CCA.
  const tabs: { key: TabKey; label: string }[] = [
    { key: "detalhes", label: "Cadastro" },
    { key: "anexos", label: "Anexos" },
    { key: "agenda", label: "Agenda" },
    { key: "historico", label: "Histórico" },
    { key: "cca", label: "CCA" },
    { key: "negocio", label: "Negócio" },
  ];

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="glass-strong max-h-[92vh] max-w-2xl overflow-y-auto p-0">
        <DialogTitle className="sr-only">
          {isNew ? "Novo negócio" : `Negócio de ${form.client || "cliente sem nome"}`}
        </DialogTitle>
        {/* Sem ela o Radix avisa no console e, pior, o leitor de tela abre um
            diálogo de ~40 campos anunciando só o título. Diz também por que as
            outras abas nascem cinzas — o que só o `title` do botão explicava. */}
        <DialogDescription className="sr-only">
          {isNew
            ? "Cadastro do negócio em seis etapas; abrir anexos, agenda, histórico, CCA ou negócio salva o negócio antes."
            : "Negócio em seis etapas: cadastro, anexos, agenda, histórico, CCA e negócio."}
        </DialogDescription>

        {/* `pr-12` reserva o canto para o X do próprio `DialogContent` (fixo em
            `right-4 top-4`): como aqui o conteúdo é `p-0`, sem essa folga as abas
            passam por baixo dele. O X daqui era um segundo botão empilhado.

            Barra centrada como a das demais telas (pedido de 17/09/2026). Quem
            rola é o embrulho e quem centra é a lista (`mx-auto w-fit`), igual ao
            `TabsList` e ao Pipeline: `justify-center` no próprio elemento que
            rola deixaria a primeira aba inalcançável quando as seis não cabem.
            A borda fica no embrulho para continuar atravessando o diálogo. */}
        {/* `pr-12` reserva o canto para o X do `DialogContent`. Uma linha só:
            quem rola é o embrulho e quem centra é a lista (`mx-auto w-fit`). */}
        <div className="overflow-x-auto border-b border-border py-3 pl-4 pr-12">
          <div className="mx-auto flex w-fit items-center gap-1" role="tablist" aria-label="Etapas do negócio">
            {tabs.map((item, indice) => {
              const salvaAntes = isNew && item.key !== "detalhes";
              const ativa = tab === item.key;
              const negocio = item.key === "negocio";
              return (
                <Fragment key={item.key}>
                  {indice > 0 && <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />}
                  <button
                    type="button"
                    role="tab"
                    aria-selected={ativa}
                    disabled={salvaAntes && (saving || lock.readOnly)}
                    title={salvaAntes ? "Salva o negócio e abre esta etapa" : undefined}
                    onClick={() => void abrirAba(item.key)}
                    className={cn(
                      "whitespace-nowrap rounded-full border px-3 py-1 text-xs font-semibold transition-colors",
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      "disabled:cursor-not-allowed disabled:opacity-40",
                      negocio
                        ? ativa
                          ? "border-success bg-success text-success-foreground"
                          : "border-success/60 bg-success/10 text-success hover:bg-success/20"
                        : ativa
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {item.label}
                  </button>
                </Fragment>
              );
            })}
          </div>
        </div>

        <div className="space-y-4 p-4">
          {/* O motivo da trava vive AQUI, acima das abas, e não dentro do
              `DealForm`: o "Confirmar alterações" do rodapé está desabilitado
              nas seis abas, e o formulário que explicava o cinza só é montado
              em "Detalhes". O caso concreto é o CCA — o analista preenchia a
              análise inteira, achava o botão apagado e não recebia motivo
              nenhum. Mesmo `lock` que desabilita o botão; uma frase, um lugar. */}
          {lock.reason === "role" && (
            <p className="rounded-xl border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
              Somente leitura. Seu perfil enxerga o negócio, mas o banco recusa a gravação
              (<code>can_edit_deal</code>) — por isso os campos e o botão de confirmar ficam
              desabilitados em vez de aceitar o que seria perdido no salvamento.
            </p>
          )}

          {lock.reason === "month" && (
            <p className="rounded-xl border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
              Mês <strong className="text-foreground">{lock.month}</strong> fechado. O banco
              recusa qualquer gravação neste negócio (<code>deals_guard_closed_month</code>) até um
              administrador reabrir o período — por isso os campos e o botão de confirmar ficam
              desabilitados em vez de aceitar o que seria perdido no salvamento.
            </p>
          )}

          {/* A terceira razão do `lock`, e a que mais confundia: `useDealWriteLock`
              fecha a trava quando a consulta de `closed_months` está pendente ou
              FALHOU, e a frase morava só no `DealForm` — que nem é montado fora de
              "Detalhes". Nas outras cinco abas o botão ficava cinza sem motivo. */}
          {lock.reason === "unknown" && (
            <p className="rounded-xl border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
              Não consegui confirmar se o mês <strong className="text-foreground">{lock.month}</strong>{" "}
              está fechado, então a gravação fica bloqueada em vez de arriscar perder o que for
              digitado. Recarregue a página para tentar de novo.
            </p>
          )}

          <div hidden={tab !== "detalhes"}>
              <DealForm
                form={form} onChange={patch} field={field}
                people={people} developers={developers} stages={stages} isNew={isNew}
                developerError={developerError} projectError={projectError}
                documentNumberError={documentNumberError}
                onPedirConferencia={() => setConferencia({ enviando: false, erro: null })}
                dealId={isNew ? null : dealId}
                onCpfBlur={isNew ? (cpf) => void conferirCpf(cpf) : undefined}
              />
              {isNew && (
                <div className="mt-4 space-y-1.5">
                  <Label htmlFor={field("comentario-inicial")} className="text-eyebrow">Comentário (opcional)</Label>
                  <Textarea
                    id={field("comentario-inicial")}
                    value={comentarioInicial}
                    onChange={(event) => setComentarioInicial(event.target.value)}
                    maxLength={2000}
                    rows={3}
                    placeholder="Ex.: cliente aprovado na Caixa, assinatura marcada para sexta."
                  />
                  <p className="text-xs text-muted-foreground">Entra nos comentários quando o negócio for criado.</p>
                </div>
              )}
              {/* Comentários no Cadastro; o OFF e o resto do movimento ficam na aba Negócio (12/10/2026). */}
              {dealId && (
                <div className="mt-4 space-y-4">
                  <DealCommentsPanel key={versaoComentarios} dealId={dealId} people={people} />
                </div>
              )}
          </div>

          {montada("anexos") && dealId && (
            <div hidden={tab !== "anexos"}>
            <DealDocumentUpload
              dealId={dealId}
              clientName={form.client}
              dealCode={form.code || dealId}
              // O que vale é o gravado (`deal`), não o `form`: trocar a construtora
              // na aba Detalhes sem confirmar ainda deixa o banco sem ela.
              hasDeveloper={Boolean(deal?.developer_id || (criadoId && (form.developer_id || form.developer)))}
              // A MESMA resposta que desabilita os campos: sem ela o gerente
              // clicava "Aprovar e enviar ao CCA" num negócio de mês fechado e
              // recebia a recusa crua de `deals_guard_closed_month` em toast.
              closedMonth={lock.reason === "month" ? lock.month : null}
              // A trava por mês não confirmado desce junto: sem ela "Enviar ao
              // gerente", "Devolver" e "Aprovar e enviar ao CCA" ficavam vivos
              // enquanto o resto do modal já estava travado pelo mesmo `lock`.
              unconfirmedMonth={lock.reason === "unknown" ? lock.month : null}
              onReviewChanged={dossieMudou}
              onMovimento={onClose}
              mensagemInicial={mensagemEnvio}
              salvarFicha={async () => Boolean(await gravarAntesDoEnvio())}
              parte="arquivos"
              // Sem o Status 2 a aba Anexos não enxergava pendência nem INCOMPLETO.
              statusDetail={form.status}
              key={`arquivos-${versaoDossie}`}
            />
            </div>
          )}

          {montada("agenda") && dealId && (
            <div className="space-y-4" hidden={tab !== "agenda"}>
              <TaskPanel refType="deal" refId={dealId} />
              <div className="border-t border-border pt-3"><VisitPanel dealId={dealId} /></div>
            </div>
          )}

          {montada("historico") && dealId && (
            <div hidden={tab !== "historico"}><DealHistoryPanel dealId={dealId} /></div>
          )}

          {montada("cca") && dealId && (
            <div hidden={tab !== "cca"} className="deal-form-claro space-y-3">
            {can("cca.review") && (
              <CorrigirNomeProponentes
                dealId={dealId}
                nome1={form.client}
                nome2={form.client2}
                temSegundo={Boolean(form.has_second_client)}
                onCorrigido={(ordinal, nome) => {
                  patch(ordinal === 1 ? { client: nome } : { client2: nome });
                  setVersaoComentarios((v) => v + 1);
                }}
              />
            )}
            <DealCcaPanel
              dealId={dealId}
              value={cca}
              onChange={setCca}
              onCommentAdded={() => setVersaoComentarios((v) => v + 1)}
            />
            </div>
          )}

          {/* Negócio: envio à Esteira Ágil, conferência do gerente e a análise
              p/ virar negócio. Anexos e Negócio saem do mesmo componente, e
              qualquer decisão renova os dois (`versaoDossie`). */}
          {montada("negocio") && dealId && (
            <div hidden={tab !== "negocio"} className="deal-form-claro">
              {/* Pendência sanada (20/10/2026): CCA, admin e sócio tiram o selo daqui. */}
              {deal?.contract_has_pending_issue && (
                <div className="mb-4"><BaixaPendenciaContrato dealId={dealId} onDone={onReviewChanged} /></div>
              )}
              <DealDocumentUpload
                key={`acoes-${versaoDossie}`}
                parte="acoes"
                dealId={dealId}
                clientName={form.client}
                dealCode={form.code || dealId}
                hasDeveloper={Boolean(deal?.developer_id || (criadoId && (form.developer_id || form.developer)))}
                closedMonth={lock.reason === "month" ? lock.month : null}
                unconfirmedMonth={lock.reason === "unknown" ? lock.month : null}
                onReviewChanged={dossieMudou}
                onMovimento={onClose}
                mensagemInicial={mensagemEnvio}
                salvarFicha={async () => Boolean(await gravarAntesDoEnvio())}
                statusDetail={form.status}
                filaCca={posicaoNaFila}
              />
              <div className="mt-4 border-t border-border pt-4">
                <MovimentoDoNegocio
                  dealId={dealId}
                  form={form}
                  readOnly={lock.readOnly}
                  onPatch={patch}
                  onAplicarOff={aplicarOff}
                  onEncerrarContrato={aplicarEncerramento}
                  onGravar={(status, silencioso) => handleSave({
                    fechar: false,
                    avisar: !silencioso,
                    alterar: status ? { status, status_group_id: undefined } : undefined,
                  }).then(Boolean)}
                  onMovido={async (status) => {
                    patch({ status, status_group_id: undefined });
                    await dossieMudou();
                  }}
                  onConcluido={onClose}
                />
              </div>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-3 border-t border-border p-4">
          {/* Vermelho e verde do rodapé do sistema anterior (pedido de 27/09/2026). */}
          <Button
            variant="outline" onClick={onClose}
            className="border-destructive/70 bg-destructive/10 hover:bg-destructive/20"
          >
            Cancelar
          </Button>
          <Button
            variant="tintSuccess" className="glow-success font-semibold text-success"
            onClick={() => void handleSave()}
            disabled={saving || lock.readOnly || !form.client.trim()}
          >
            {saving ? "Salvando…" : isNew ? "Criar negócio" : "Confirmar alterações"}
          </Button>
        </div>
      </DialogContent>
      {batida && (
        <BatidaCpfDialog
          negocio={batida.negocio}
          enviando={batida.enviando}
          erro={batida.erro}
          onAssumir={(comentario) => void assumir(comentario)}
          onClose={() => setBatida(null)}
        />
      )}
      {conferencia && (
        <ConferenciaGerenteDialog
          cliente={form.client}
          isNew={isNew}
          enviando={conferencia.enviando}
          erro={conferencia.erro}
          onEnviar={(mensagem) => void enviarConferencia(mensagem)}
          onAnexos={(mensagem) => void irParaAnexos(mensagem)}
          onClose={() => setConferencia(null)}
        />
      )}
    </Dialog>
  );
}
