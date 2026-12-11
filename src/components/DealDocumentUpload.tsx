import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  Upload, Download, Paperclip, Loader2, History, CheckCircle2, RotateCcw, Send, Trash2, FileX, FileStack,
  AlertTriangle, Pencil, Check, X, Eye, Undo2, Lock,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { describeError } from "@/lib/supabaseError";
import { cn, slugify } from "@/lib/utils";
import { bareStatus } from "@/lib/dealStatus";
import { EmptyState, LoadingState } from "@/components/shared";
import { DOCUMENT_REVIEW_META } from "@/components/pipeline/review";
import { loadCcaCase } from "@/components/pipeline/ccaData";
import { CcaDevolverDialog } from "@/components/pipeline/CcaDevolverDialog";
import DeveloperSubmissionDialog from "@/components/DeveloperSubmissionDialog";
import {
  DEVELOPER_WITHOUT_EMAIL,
  MAX_DOCUMENT_ALIAS,
  MAX_REVIEW_MESSAGE,
  REVIEW_ESTEIRA_LABEL,
  canAttachNow,
  canEditDeal,
  ccaCaseIsOpen,
  countDealManagers,
  dealParticipantNames,
  deleteDealDocument,
  documentDisplayName,
  getDealDeveloper,
  getDealDocumentReview,
  listDealDocuments,
  listDocumentTypes,
  listEnviosDaEsteira,
  listMyDealRoles,
  missingRequiredTypes,
  missingStoragePaths,
  renameDealDocument,
  reviewDealDocuments,
  baixarBytesDoDocumento,
  baixarVariosDocumentos,
  signedDocumentPreviewUrl,
  submitBlockReason,
  submitDealForManagerReview,
  uploadDealDocument,
  validateDocumentAlias,
  validateDocumentFile,
  virarBlockReason,
  type DealDeveloper,
  type DealDocumentReview,
  type DealDocumentRecord,
  type DocumentTypeRecord,
  type EnvioDaEsteira,
  type ReviewEsteira,
} from "@/integrations/supabase/documents";

const PdfDocumentViewer = lazy(() => import("./PdfDocumentViewer"));

type Props = {
  dealId: string;
  clientName: string;
  dealCode: string;
  /** Construtora já gravada no negócio. Sem ela o banco recusa o envio ao
   *  gerente (0047) e a entrada no CCA — o botão avisa em vez de falhar. */
  hasDeveloper: boolean;
  /** Mês-base congelado (`YYYY-MM`), ou `null` com o período aberto.
   *
   *  A aprovação do gerente move o negócio para "Em análise" na mesma transação,
   *  e `deals_guard_closed_month` recusa qualquer gravação em mês fechado: sem
   *  isto o gerente clicava "Aprovar e enviar ao CCA" e recebia a recusa crua do
   *  gatilho em toast, depois de a tela ter prometido a ação. Quem sabe do mês é
   *  o modal (`useDealWriteLock`), então a resposta desce por prop em vez de
   *  esta aba abrir a própria consulta. */
  closedMonth?: string | null;
  /** Mês-base cujo fechamento não pôde ser confirmado (consulta de
   *  `closed_months` pendente ou com erro). Bloqueia igual, com frase honesta:
   *  o modal já mostra a mesma explicação acima das abas. */
  unconfirmedMonth?: string | null;
  onReviewChanged?: () => void | Promise<void>;
  /**
   * Chamado depois de um MOVIMENTO que já deu certo (enviar ao gerente, aprovar ou
   * devolver a conferência, devolver ao comercial, enviar à construtora): o modal
   * fecha o card e o toast fica como confirmação (pedido de 14/10/2026).
   */
  onMovimento?: () => void;
  /**
   * Grava a ficha aberta antes de enviar, aprovar ou devolver: o que foi
   * digitado em Detalhes (PIS, renda, cotista…) e não confirmado sumia no envio
   * pela aba Anexos, e o gerente e a CCA recebiam o campo vazio (06/10/2026).
   * `false` = não gravou (o aviso já saiu), e o envio não acontece.
   */
  salvarFicha?: () => Promise<boolean>;
  /**
   * Qual parte mostrar (09/10/2026: "temos que ter um caminho a seguir"). A
   * ficha do negócio põe as AÇÕES (enviar, conferir, devolver) na faixa
   * "Próximo passo" do topo e os ARQUIVOS na aba Anexos. Padrão: as duas.
   */
  parte?: "tudo" | "acoes" | "arquivos";
  /** Status 2 atual: em INCOMPLETO o reenvio pela Esteira Ágil encerra o caso antigo (0253). */
  statusDetail?: string | null;
  /** Posição na fila do CCA, já em texto ("2º na Esteira Ágil"), quando houver. */
  filaCca?: string | null;
  /** Mensagem já escrita no popup de conferência da ficha (01/10/2026). */
  mensagemInicial?: string;
};

const formatSize = (bytes: number | null) => {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

/**
 * "Conferido por Fulano em 02/09/2026 14:30" — a auditoria que o banco já
 * guardava e a tela não mostrava.
 *
 * O nome pode faltar (um admin que decidiu sem estar no rateio não aparece em
 * `deal_participant_names`), e nesse caso sai só a data: dizer "por —" seria
 * pior que não dizer. A data nunca falta quando o estado saiu de 'draft'.
 */
const assinatura = (
  quem: string | null,
  quando: string | null,
  nomes: Record<string, string>,
): string | null => {
  if (!quando) return null;
  const nome = quem ? nomes[quem] : undefined;
  const data = new Date(quando).toLocaleString("pt-BR", {
    day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
  });
  return nome ? `${nome} · ${data}` : data;
};

/**
 * Uma esteira na aba Negócio (10/10/2026): os envios já feitos, numerados, e o
 * toggle que abre o próximo. Ligado, mostra o comentário e o "Enviar ao
 * gerente"; o toggle só existe quando o envio vale agora.
 */
function EsteiraDoNegocio({
  titulo, envios, nomes, aberta, disponivel, rotuloEnvio, onAlternar, aviso, children,
}: {
  titulo: string;
  envios: EnvioDaEsteira[];
  nomes: Record<string, string>;
  aberta: boolean;
  disponivel: boolean;
  rotuloEnvio: string;
  onAlternar: (ligado: boolean) => void;
  aviso: string | null;
  children: React.ReactNode;
}) {
  const id = useId();
  const proximo = envios.length + 1;
  return (
    <section className="deal-band-box deal-tone-blue space-y-2 rounded-lg border border-border/60 bg-muted/10 p-3" aria-label={titulo}>
      <div className="deal-band flex items-center justify-between gap-2">
        <p className="text-sm font-bold">{titulo}</p>
        <span className="text-xs text-muted-foreground">
          {envios.length === 0 ? "nenhum envio" : `${envios.length} envio${envios.length > 1 ? "s" : ""}`}
        </span>
      </div>
      {envios.length > 0 && (
        <ol className="space-y-0.5 text-xs text-muted-foreground">
          {envios.map((envio, indice) => (
            <li key={`${envio.em}-${indice}`}>
              <span className="font-semibold text-foreground">{indice + 1}º envio</span>
              {" · "}{assinatura(envio.por, envio.em, nomes)}
            </li>
          ))}
        </ol>
      )}
      {disponivel && (
        <div className="flex items-center gap-3">
          <Switch id={id} checked={aberta} onCheckedChange={onAlternar} />
          <Label htmlFor={id} className="cursor-pointer text-xs font-semibold">
            {rotuloEnvio} · {proximo}º envio
          </Label>
        </div>
      )}
      {disponivel && aberta && children}
      {aviso && <p className="text-xs text-muted-foreground">{aviso}</p>}
    </section>
  );
}

/**
 * Um slot por tipo de documento, com renomeação automática no envio.
 *
 * Antes desta tela os arquivos escolhidos ficavam em `useState` e nunca subiam:
 * o bucket `deal-documents` existia sem nunca ter recebido nada. Versão
 * substituída continua listada — é o histórico que o CCA pediu, e quem marca a
 * anterior é o trigger `deal_documents_supersede`.
 */
export default function DealDocumentUpload({
  dealId, clientName, dealCode, hasDeveloper, closedMonth, unconfirmedMonth, onReviewChanged, onMovimento, mensagemInicial,
  salvarFicha, parte = "tudo", statusDetail, filaCca,
}: Props) {
  const { toast } = useToast();
  const { user, isAdmin, can, roles } = useAuth();
  const fieldId = useId();
  const [types, setTypes] = useState<DocumentTypeRecord[]>([]);
  const [docs, setDocs] = useState<DealDocumentRecord[]>([]);
  const [review, setReview] = useState<DealDocumentReview | null>(null);
  const [nomes, setNomes] = useState<Record<string, string>>({});
  const [myRoles, setMyRoles] = useState<string[]>([]);
  const [canUpload, setCanUpload] = useState(false);
  const [managerCount, setManagerCount] = useState(0);
  const [loading, setLoading] = useState(true);
  /** Falha da CARGA, separada do vazio. Sem ela `types` ficava `[]` e a tela
   *  culpava o catálogo ("Catálogo desligado", "peça ao CCA para religar") por
   *  qualquer queda de rede ou recusa de RLS — mandando o corretor cobrar de
   *  quem não tem o problema. */
  const [erro, setErro] = useState<unknown>(null);
  /** Caminhos sem arquivo no bucket, ou `null` quando a conferência não voltou.
   *  Os dois estados são diferentes: `null` não pode virar "arquivo ausente" em
   *  documento nenhum — uma queda de rede acusaria o dossiê inteiro de vazio. */
  const [semArquivo, setSemArquivo] = useState<Set<string> | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Tipo sob um arquivo arrastado (29/09/2026: "poder arrastar os arquivos
  // para anexar"). O botão "Anexar" continua o caminho de teclado.
  const [arrastando, setArrastando] = useState<string | null>(null);
  const [juntando, setJuntando] = useState(false);
  const [baixandoTodos, setBaixandoTodos] = useState(false);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewReason, setReviewReason] = useState("");
  const [envioMensagem, setEnvioMensagem] = useState(mensagemInicial ?? "");
  /** Qual envio está aberto (toggle ligado) na aba Negócio; `null` = nenhum.
   *  A mensagem do popup de conferência já chega com a Esteira Ágil aberta. */
  const [aberta, setAberta] = useState<ReviewEsteira | null>(mensagemInicial ? "agil" : null);
  /** Envios já feitos, para a contagem "2º envio" (10/10/2026). */
  const [envios, setEnvios] = useState<EnvioDaEsteira[]>([]);
  /** Status do caso na CCA: decide se a análise p/ virar negócio já vale. */
  const [caseStatus, setCaseStatus] = useState<string | null>(null);
  /** Construtora do negócio: decide o "Enviar à construtora" do gerente. */
  const [developer, setDeveloper] = useState<DealDeveloper | null>(null);
  const [envioAberto, setEnvioAberto] = useState(false);
  const [devolvendo, setDevolvendo] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  /** Linha em edição de apelido (0106). Uma por vez: abrir duas caixas de texto
   *  sobre a mesma lista é convite para salvar na linha errada. */
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const [preview, setPreview] = useState<{ doc: DealDocumentRecord; url: string } | null>(null);
  const [previewing, setPreviewing] = useState<string | null>(null);
  const inputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setErro(null);
    try {
      const [t, d, r, roles, managers, podeEditar, participantes, caso, construtora] = await Promise.all([
        listDocumentTypes(),
        listDealDocuments(dealId),
        getDealDocumentReview(dealId),
        user?.id ? listMyDealRoles(dealId, user.id) : Promise.resolve([]),
        countDealManagers(dealId),
        canEditDeal(dealId),
        dealParticipantNames(dealId),
        loadCcaCase(dealId),
        getDealDeveloper(dealId),
      ]);
      // Contagem é informação, não trava: a falha dela não derruba a aba.
      setEnvios(await listEnviosDaEsteira(dealId).catch(() => []));
      setTypes(t);
      setDeveloper(construtora);
      setCaseStatus(caso?.status ?? null);
      setDocs(d);
      setReview(r);
      setNomes(participantes);
      setMyRoles(roles);
      setManagerCount(managers);
      setCanUpload(podeEditar);

      // Depois do `Promise.all` porque depende da lista, e num `try` próprio:
      // dossiê que carregou não pode sumir da tela porque a conferência do
      // armazenamento caiu — sem ela a lista volta ao que sempre foi, com o
      // "Baixar" acusando a falha no clique.
      setSemArquivo(null);
      try {
        setSemArquivo(await missingStoragePaths(d.map((doc) => doc.storage_path)));
      } catch (falha) {
        console.warn("[documentos] não deu para conferir os arquivos no bucket:", falha);
      }
    } catch (e) {
      setErro(e);
    } finally {
      setLoading(false);
    }
  }, [dealId, user?.id]);

  useEffect(() => { void load(); }, [load]);

  const byType = useMemo(() => {
    const map = new Map<string, DealDocumentRecord[]>();
    for (const d of docs) {
      const list = map.get(d.document_type_id) ?? [];
      list.push(d);
      map.set(d.document_type_id, list);
    }
    return map;
  }, [docs]);

  const clearInput = (typeId: string) => {
    // Permite reenviar o mesmo arquivo: sem isto o input não dispara change.
    const el = inputRefs.current[typeId];
    if (el) el.value = "";
  };

  const handleFiles = async (type: DocumentTypeRecord, files: FileList | null) => {
    if (!files || files.length === 0) return;
    const chosen = type.allows_multiple ? Array.from(files) : [files[0]];

    // Fronteira antes do envio: um arquivo de 300 MB ou um `.exe` só era
    // recusado (quando era) depois de subir. Nenhum sobe se algum não serve —
    // aceitar metade da escolha em silêncio seria pior que recusar tudo.
    const rejected = chosen.map((file) => validateDocumentFile(file)).filter(Boolean);
    if (rejected.length > 0) {
      clearInput(type.id);
      return toast({
        title: rejected.length > 1 ? `${rejected.length} arquivos recusados` : "Arquivo recusado",
        description: rejected.join(" "),
        variant: "destructive",
      });
    }

    setBusy(type.id);
    let enviados = 0;
    // Nomes que este tipo já ocupa neste negócio — os que estão na tela MAIS os
    // que acabaram de subir neste lote. Sem isto, dois arquivos chamados
    // "documento.pdf" (o padrão de quem anexa pelo celular) recebiam o mesmo
    // `stored_name`, que é o nome do anexo no e-mail da construtora: dois anexos
    // homônimos e indistinguíveis. Só vale nos tipos que aceitam vários.
    const usedNames = (byType.get(type.id) ?? []).map((d) => d.stored_name);
    // Só há "versão anterior" a manter quando o tipo já tinha arquivo.
    const substituiu = !type.allows_multiple && usedNames.length > 0;
    try {
      for (const file of chosen) {
        const criado = await uploadDealDocument({
          dealId, documentType: type, file, clientName, dealCode, usedNames,
        });
        usedNames.push(criado.stored_name);
        enviados += 1;
      }
      toast({
        variant: "success",
        title: chosen.length > 1 ? `${chosen.length} documentos enviados` : "Documento enviado",
        description: substituiu ? "A versão anterior foi mantida no histórico." : undefined,
      });
    } catch (e) {
      toast({
        title: chosen.length > 1 ? "Não foi possível enviar os documentos" : "Não foi possível enviar o documento",
        // Falha no MEIO de um lote não é "nada subiu": dizer quantos entraram
        // evita o reenvio do lote inteiro, que duplicaria o que já está lá.
        description: enviados > 0
          ? `${enviados} de ${chosen.length} arquivo(s) foram anexados antes da falha. ${describeError(e, "Não foi possível anexar o restante.")}`
          : describeError(e, "Não foi possível anexar o documento."),
        variant: "destructive",
      });
    } finally {
      // Recarrega SEMPRE: no caminho de erro os arquivos que subiram antes da
      // falha ficavam invisíveis até alguém reabrir a aba Anexos — e o obrigatório
      // que já estava lá continuava contado como faltante.
      if (enviados > 0) await load();
      setBusy(null);
      clearInput(type.id);
    }
  };

  /**
   * Baixa o arquivo direto, sem abrir aba (pedido da CCA em 05/10/2026: "cada
   * arquivo que eu baixo abre uma nova janela"). Busca pela URL assinada e salva
   * pelo próprio navegador, com o nome guardado (que tem a extensão).
   */
  const salvarArquivo = async (doc: DealDocumentRecord) => {
    const url = URL.createObjectURL(await baixarBytesDoDocumento(doc));
    const link = document.createElement("a");
    link.href = url;
    link.download = doc.stored_name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const download = async (doc: DealDocumentRecord) => {
    try {
      await salvarArquivo(doc);
    } catch (e) {
      toast({
        title: "Não foi possível baixar o documento",
        description: describeError(
          e,
          "O arquivo não está no armazenamento, ou está fora do seu acesso a este negócio. Anexe o documento de novo.",
        ),
        variant: "destructive",
      });
    }
  };

  /**
   * "Baixar todos" (pedido da CCA em 05/10/2026): os documentos vigentes,
   * cada um como arquivo separado, dentro de UMA pasta compactada (.zip) — um
   * clique para salvar, sem juntar em PDF e sem o navegador perguntar arquivo
   * por arquivo.
   *
   * 16/10/2026: dois cliques — "Baixar" e "Salvar" na janela do sistema, onde
   * a CCA escolhe a pasta. O .zip sai pronto para subir (arquivos na raiz, sem
   * pasta dentro), sem precisar abrir. A janela abre ANTES de baixar os
   * arquivos: depois de esperar a rede o navegador já não aceita abri-la.
   * Sem a API (Firefox), cai no download de sempre.
   */
  const baixarTodos = async (vigentes: DealDocumentRecord[]) => {
    if (vigentes.length === 0 || baixandoTodos) return;
    const pasta = slugify(dealCode || "negocio") || "negocio";
    const nomeDoZip = `${pasta}-documentos.zip`;
    const janela = window as Window & {
      showSaveFilePicker?: (opcoes: {
        suggestedName: string;
        types: { description: string; accept: Record<string, string[]> }[];
      }) => Promise<{ createWritable: () => Promise<{ write: (dados: Blob) => Promise<void>; close: () => Promise<void> }> }>;
    };
    let destino: Awaited<ReturnType<NonNullable<typeof janela.showSaveFilePicker>>> | null = null;
    if (janela.showSaveFilePicker) {
      try {
        destino = await janela.showSaveFilePicker({
          suggestedName: nomeDoZip,
          types: [{ description: "Pasta compactada", accept: { "application/zip": [".zip"] } }],
        });
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") return;
        destino = null;
      }
    }
    setBaixandoTodos(true);
    try {
      const { montarZip } = await import("@/lib/zipSimples");
      const usados = new Set<string>();
      const falharam: string[] = [];
      const blobs = await baixarVariosDocumentos(vigentes);
      const arquivos = (await Promise.all(vigentes.map(async (doc, i) => {
        const blob = blobs[i];
        if (!blob) {
          falharam.push(documentDisplayName(doc));
          return null;
        }
        return { doc, bytes: new Uint8Array(await blob.arrayBuffer()) };
      }))).flatMap((item) => {
        if (!item) return [];
        // Dois arquivos com o mesmo nome não podem coexistir na pasta.
        let nome = item.doc.stored_name;
        for (let n = 2; usados.has(nome); n++) nome = item.doc.stored_name.replace(/(\.[^.]*)?$/, ` (${n})$1`);
        usados.add(nome);
        return [{ nome, bytes: item.bytes }];
      });
      if (arquivos.length === 0) throw new Error("Nenhum arquivo pôde ser baixado.");
      const zip = new Blob([montarZip(arquivos)], { type: "application/zip" });
      if (destino) {
        const gravador = await destino.createWritable();
        await gravador.write(zip);
        await gravador.close();
      } else {
        const url = URL.createObjectURL(zip);
        const link = document.createElement("a");
        link.href = url;
        link.download = nomeDoZip;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      }
      toast(falharam.length
        ? { variant: "destructive", title: `Pasta com ${arquivos.length} de ${vigentes.length} arquivos`, description: `Não entraram: ${falharam.join(", ")}.` }
        : { variant: "success", title: `Pasta com ${arquivos.length} arquivo${arquivos.length > 1 ? "s" : ""} baixada` });
    } catch (e) {
      toast({ variant: "destructive", title: "Não foi possível baixar os documentos", description: describeError(e, "Tente de novo.") });
    } finally {
      setBaixandoTodos(false);
    }
  };

  const ehPdf = (doc: DealDocumentRecord) =>
    doc.mime_type === "application/pdf" || /\.pdf$/i.test(doc.stored_name) || /\.pdf$/i.test(doc.original_name);

  /** Abre no próprio modal: não troca de aba e não dispara download. */
  const previewDocument = async (doc: DealDocumentRecord) => {
    setPreviewing(doc.id);
    try {
      setPreview({ doc, url: await signedDocumentPreviewUrl(doc) });
    } catch (e) {
      toast({
        title: "Não foi possível visualizar o documento",
        description: describeError(e, "O arquivo não está disponível para visualização."),
        variant: "destructive",
      });
    } finally {
      setPreviewing(null);
    }
  };

  /**
   * "Baixar tudo em PDF" (pedido de 29/09/2026): as versões VIGENTES, na ordem
   * dos tipos, num arquivo só. A biblioteca de PDF (≈ 500 kB) só carrega no
   * clique. Arquivo que não baixa ou não vira página não derruba o resto: entra
   * na lista do aviso, pelo nome.
   */
  const baixarTudoEmPdf = async (vigentes: DealDocumentRecord[]) => {
    if (vigentes.length === 0 || juntando) return;
    setJuntando(true);
    try {
      const { juntarEmPdf, converterNoNavegador } = await import("@/lib/pdfUnico");
      const blobs = await baixarVariosDocumentos(vigentes);
      const baixados = await Promise.all(vigentes.map(async (d, i) => {
        const nome = documentDisplayName(d);
        const blob = blobs[i];
        if (!blob) return { nome, falhou: true as const };
        return { nome, tipo: d.mime_type, bytes: await blob.arrayBuffer() };
      }));
      const semDownload = baixados.flatMap((b) => ("falhou" in b ? [b.nome] : []));
      const resultado = await juntarEmPdf(
        baixados.flatMap((b) => ("falhou" in b ? [] : [b])),
        converterNoNavegador,
      );
      const foraDoPdf = [...semDownload, ...resultado.ignorados];
      if (!resultado.pdf) {
        toast({
          variant: "destructive",
          title: "Nenhum arquivo pôde virar PDF",
          description: `Ficaram de fora: ${foraDoPdf.join(", ")}. Baixe-os um a um.`,
        });
        return;
      }
      const url = URL.createObjectURL(new Blob([resultado.pdf], { type: "application/pdf" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `${slugify(dealCode || "negocio") || "negocio"}-documentos.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      toast({
        variant: foraDoPdf.length ? "destructive" : "success",
        title: `PDF com ${resultado.incluidos} arquivo${resultado.incluidos > 1 ? "s" : ""} baixado`,
        description: foraDoPdf.length
          ? `Ficaram de fora (baixe um a um): ${foraDoPdf.join(", ")}.`
          : undefined,
      });
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Não foi possível montar o PDF",
        description: describeError(e, "Tente de novo em instantes, ou baixe os arquivos um a um."),
      });
    } finally {
      setJuntando(false);
    }
  };

  /**
   * Grava o APELIDO da linha. O arquivo não muda de nome: `stored_name` continua
   * sendo o que vai anexado no e-mail da construtora.
   *
   * Troca só a linha em vez de chamar `load()`: recarregar o dossiê inteiro por
   * causa de um rótulo refaria sete consultas e reassinaria a lista de arquivos
   * no Storage — e a lista pisca na frente de quem acabou de digitar.
   */
  const saveAlias = async (doc: DealDocumentRecord, alias: string) => {
    const rejected = validateDocumentAlias(alias);
    if (rejected) {
      return toast({ title: "Não foi possível salvar o apelido", description: rejected, variant: "destructive" });
    }
    setBusy(doc.id);
    try {
      const atualizado = await renameDealDocument(doc.id, alias);
      setDocs((prev) => prev.map((d) => (d.id === atualizado.id ? atualizado : d)));
      setRenaming(null);
      toast({ variant: "success", title: "Apelido salvo" });
    } catch (e) {
      toast({
        title: "Não foi possível salvar o apelido",
        description: describeError(e, "O nome deste anexo continua como estava."),
        variant: "destructive",
      });
    } finally {
      setBusy(null);
    }
  };

  const remove = async (doc: DealDocumentRecord) => {
    setBusy(doc.id);
    try {
      await deleteDealDocument(doc);
      await load();
      toast({ variant: "success", title: "Documento excluído", description: documentDisplayName(doc) });
    } catch (e) {
      toast({
        title: "Não foi possível excluir o documento",
        description: describeError(e, "O documento continua no dossiê."),
        variant: "destructive",
      });
    } finally {
      setBusy(null);
    }
  };

  const submitForReview = async (esteiraEnvio: ReviewEsteira) => {
    setReviewBusy(true);
    try {
      if (salvarFicha && !(await salvarFicha())) return;
      await submitDealForManagerReview(dealId, envioMensagem, esteiraEnvio);
      setEnvioMensagem("");
      setAberta(null);
      await load();
      await onReviewChanged?.();
      toast({
        variant: "success",
        title: isAdmin ? "Enviado direto à CCA" : "Documentos enviados ao gerente",
        description: isAdmin
          ? `${REVIEW_ESTEIRA_LABEL[esteiraEnvio]}: o negócio seguiu para a CCA sem a conferência do gerente.`
          : `${REVIEW_ESTEIRA_LABEL[esteiraEnvio]}: os gerentes vinculados receberam a mensagem.`,
      });
      onMovimento?.();
    } catch (e) {
      toast({
        title: "Não foi possível enviar os documentos ao gerente",
        description: describeError(e, "O dossiê continua com você."),
        variant: "destructive",
      });
    } finally {
      setReviewBusy(false);
    }
  };

  const decideReview = async (approve: boolean) => {
    setReviewBusy(true);
    try {
      if (salvarFicha && !(await salvarFicha())) return;
      await reviewDealDocuments({ dealId, approve, reason: reviewReason });
      setReviewReason("");
      await load();
      await onReviewChanged?.();
      toast({
        variant: "success",
        title: approve ? "Documentos aprovados" : "Documentos devolvidos ao corretor",
        description: approve ? "O negócio seguiu para a esteira de análise." : "O corretor recebeu o motivo da devolução.",
      });
      onMovimento?.();
    } catch (e) {
      toast({
        title: approve ? "Não foi possível aprovar os documentos" : "Não foi possível devolver os documentos",
        description: describeError(e, "O dossiê continua em conferência."),
        variant: "destructive",
      });
    } finally {
      setReviewBusy(false);
    }
  };

  if (loading) {
    return <LoadingState variant="list" rows={3} label="Carregando documentos…" />;
  }

  // Antes do ramo de catálogo vazio, de propósito: com `types = []` os dois
  // caminhos davam a MESMA tela, e só um deles é culpa do catálogo.
  if (erro) {
    return (
      <EmptyState
        icon={AlertTriangle}
        tone="danger"
        title="Não consegui carregar os documentos"
        description={describeError(erro, "Verifique a conexão e tente de novo.")}
        action={
          <Button size="sm" variant="outline" onClick={() => void load()}>
            Tentar de novo
          </Button>
        }
      />
    );
  }

  // Regra única: a mesma função que o vitest cobre, em vez da cópia que a tela
  // mantinha (`missingRequiredTypes` era importada só pelo teste).
  // Documento sem arquivo não cumpre obrigatório: contá-lo dava
  // "Obrigatórios completos" e liberava o envio ao gerente de um dossiê que o
  // analista não conseguiria abrir. Com a conferência ainda pendente (`null`) a
  // lista inteira vale, como sempre valeu — desconfiar do que não foi
  // verificado travaria o envio a cada oscilação de rede.
  const comArquivo = semArquivo ? docs.filter((d) => !semArquivo.has(d.storage_path)) : docs;
  // Só os VIGENTES: versão substituída sem arquivo não trava nada, e contá-la
  // faria o aviso acusar um problema que ninguém precisa consertar.
  const ausentesVigentes = semArquivo
    ? docs.filter((d) => !d.superseded_at && semArquivo.has(d.storage_path))
    : [];
  const missing = missingRequiredTypes(types, comArquivo);
  // O que entra no "Baixar tudo em PDF": versão vigente com arquivo, na ordem dos tipos.
  const vigentes = types.flatMap((type) => (byType.get(type.id) ?? [])
    .filter((d) => !d.superseded_at && semArquivo?.has(d.storage_path) !== true));
  const status = review?.document_review_status ?? "draft";
  // Corretor, gerente e diretor do negócio enviam (o banco aceita os três desde
  // a 0164); pedido de 09/10/2026 para a análise p/ virar negócio.
  // 13/10/2026: gerente e diretor que enxergam e editam o negócio pela hierarquia
  // também enviam, na falta do corretor ou de vínculo deles como participantes.
  const canSubmit = isAdmin
    || myRoles.some((role) => role === "broker" || role === "manager" || role === "director")
    || (canUpload && roles.some((role) => role === "manager" || role === "director"));
  // O banco (0235) aceita gerente OU diretor vinculado, além do admin. A tela
  // precisa espelhar os três; antes o diretor via a pendência no cabeçalho, mas
  // ao abrir os Anexos não recebia os botões para decidir.
  const canReview = isAdmin || myRoles.some((role) => role === "manager" || role === "director");
  // 0285: o aprovado na CCA (e tudo depois de VIROU NEGÓCIO) chega travado
  // (`locked_at`); o complementar, não. CCA e admin excluem em qualquer fase.
  // Desde a 0290 o complementar sai em qualquer fase, inclusive com a análise
  // na CCA; depois de VIROU NEGÓCIO tudo chega travado.
  const podeExcluir = (doc: DealDocumentRecord) =>
    isAdmin || roles.includes("cca") || (canUpload && !doc.locked_at);
  const temTravados = docs.some((doc) => doc.locked_at && !doc.superseded_at);
  // Anexar segue a MESMA cláusula que `deal_documents_insert` cobra desde a
  // 0077: depois do envio ao gerente o dossiê é prova. Sem isto o corretor
  // trocava a versão que o gerente aprovou e que o analista ia baixar, e o
  // banco aceitava calado. O CCA continua podendo juntar documento depois.
  // VIROU NEGÓCIO COM PENDÊNCIAS (0285): o comercial anexa o que falta e o CCA
  // é avisado pelo banco.
  const pendenciaDoContrato = bareStatus(statusDetail ?? "") === "VIROU NEGÓCIO COM PENDÊNCIAS";
  // Status 2 em pendência (0294): devolução para correção, mesmo com o caso numa
  // coluna de análise (NEG-001243 ficou em AGUARDANDO RETORNO AGÊNCIA).
  // BACEN (0370): restrição do cliente devolvida ao comercial — vale como pendência.
  const pendenciaPeloStatus2 = /^(PENDENTE|BACEN$)/.test(bareStatus(statusDetail ?? ""));
  // INCOMPLETO (0376): tirado da Esteira Ágil para completar, mesmo com o caso
  // ainda numa coluna de análise. Com o gerente conferindo continua travado.
  const incompletoConferido = status === "approved" && bareStatus(statusDetail ?? "") === "INCOMPLETO";
  const canAttach = canUpload
    && (pendenciaDoContrato || pendenciaPeloStatus2 || incompletoConferido
      || canAttachNow({ status, isAdmin, hasCcaReview: can("cca.review"), caseStatus }));
  // Caso aberto na CCA prende o dossiê aprovado. Um caso parado de meses atrás
  // (cliente retomado, 05/10/2026) não aparece no quadro do mês, então a CCA
  // devolve daqui também — a mesma checagem de `devolver_ao_comercial`.
  const casoAberto = ccaCaseIsOpen(caseStatus);
  const podeDevolverAoComercial = casoAberto && (isAdmin || roles.includes("cca"));
  const meta = DOCUMENT_REVIEW_META[status];
  const enviadoPor = assinatura(review?.document_review_requested_by ?? null, review?.document_review_requested_at ?? null, nomes);
  const decididoPor = assinatura(review?.document_reviewed_by ?? null, review?.document_reviewed_at ?? null, nomes);
  // A aprovação do gerente entra no CCA na mesma transação e o CCA exige
  // construtora: quem conserta é o corretor, na aba Detalhes, antes de enviar.
  // A falta de gerente vinculado é a outra recusa do banco (0028:404) — as duas
  // são checadas aqui para o corretor não receber a mensagem crua em toast.
  // Catálogo inteiro desligado em Esteira CCA → Tipos de documento: sem tipo
  // ativo, `missing` volta vazio e a tela diria "Obrigatórios completos" sobre
  // um dossiê sem um único anexo. As duas telas ficaram acopladas na 0059.
  // Só chega aqui com a carga OK (o ramo de `erro` já retornou): lista vazia
  // por falha e lista vazia por catálogo desligado não podem dar a mesma tela.
  const semCatalogo = types.length === 0;
  // Motivo e trava saem da MESMA função (coberta em `documents.test.ts`): o
  // botão só habilita quando não há o que dizer.
  const submitHint = submitBlockReason({
    types, documents: comArquivo, hasDeveloper, managerCount, closedMonth, unconfirmedMonth,
    // 0374: administrador e sócio enviam direto à CCA, sem gerente e sem conferência.
    semGerente: isAdmin,
  });
  const canSend = submitHint === null;
  // São TRÊS gravações em `deals` nesta aba — enviar, devolver e aprovar — e o
  // mês congelado derruba as três: `review_deal_documents(approve=false)` grava
  // `document_review_status='returned'` (0028) e passa pelo mesmo
  // `deals_guard_closed_month`. "Devolver" ficava de fora e o gerente levava a
  // recusa crua do gatilho em toast, com o motivo escrito na tela logo acima.
  // Não dá para reaproveitar `canSend` aqui: devolver com obrigatório faltando é
  // exatamente o caso de uso do botão, e o banco aceita.
  const monthBlocked = Boolean(closedMonth || unconfirmedMonth);
  // Esteira do envio (0150). Com a conferência aprovada o banco só aceita o 2º
  // envio, e o 2º envio só com crédito aprovado na CCA (`virarBlockReason`). A
  // opção que não vale fica apagada, com a frase ao lado dizendo por quê.
  // O caso aprovado pela CCA é a fonte operacional deste segundo envio. Isso
  // também recupera propostas cuja conferência foi marcada como `returned`
  // pelo gatilho antigo: Aprovado Total/Condicionado deve oferecer somente o
  // caminho para virar negócio, nunca mandar o corretor de volta à Ágil.
  // INCOMPLETO é sempre recomeço pela Esteira Ágil (14/10/2026), seja qual for o
  // caso que o negócio carregue: aberto (via errada), aprovado ou reprovado (volta
  // anterior). O banco encerra o caso antigo no reenvio e fecha o 2º envio (0278).
  // Sem envio anterior (rascunho novo) segue o 1º envio, e com a conferência do
  // gerente pendente o banco recusa o reenvio.
  const reenvioIncompleto = bareStatus(statusDetail ?? "") === "INCOMPLETO" && status !== "pending"
    && (casoAberto || caseStatus !== null || status === "approved");
  // PENDENTE (13/10/2026): a CCA devolveu o caso pedindo documento. O corretor, ou
  // o gerente e o diretor na falta dele, reenvia pela Esteira Ágil. O dossiê segue
  // "aprovado" pela conferência anterior, e isso fechava os DOIS envios: a Ágil
  // dizia "já foi aprovada" e a análise p/ virar negócio só vale com crédito
  // aprovado. Caso ainda em análise na CCA não reenvia (o banco também recusa), e
  // o 2º envio (virar) segue pelo caminho dele.
  //
  // PENDENTE P/ VIRAR NEGÓCIO (13/10/2026) é a pendência do 2º envio: o caminho é
  // "Reenviar análise p/ virar negócio", não a Esteira Ágil.
  const pendenteParaVirar = /^PENDENTE P\/ VIRAR/.test(bareStatus(statusDetail ?? ""));
  const emPendencia = caseStatus === "pending_documents" || pendenciaPeloStatus2;
  const casoEmAnalise = caseStatus === "under_review" || caseStatus === "sent_to_agency" || caseStatus === "sent_to_developer";
  const pendenciaDeVirar = pendenteParaVirar || (caseStatus === "pending_documents" && review?.review_esteira === "virar");
  const reenvioPendente = emPendencia && (!casoEmAnalise || pendenciaPeloStatus2) && !pendenciaDeVirar;
  // APROVADO POTENCIAL (0382, 11/12/2026) ainda não é aprovado de fato: o
  // corretor reenvia pela Esteira Ágil e a análise p/ virar negócio fica fechada.
  const aprovadoPotencial = bareStatus(statusDetail ?? "") === "APROVADO POTENCIAL" && status !== "pending";
  const agilBloqueio = reenvioIncompleto || reenvioPendente || aprovadoPotencial ? null
    : status === "approved" || caseStatus === "approved"
      ? "A documentação já foi aprovada: o próximo envio é a análise p/ virar negócio."
      : null;
  const virarBloqueio = reenvioIncompleto
    ? "Em INCOMPLETO o reenvio vai pela Esteira Ágil."
    : aprovadoPotencial
    ? "Em APROVADO POTENCIAL o envio é pela Esteira Ágil: a análise p/ virar negócio só vale com o crédito aprovado de fato."
    : virarBlockReason(caseStatus, review?.review_esteira, pendenteParaVirar);
  // Aba Negócio (10/10/2026): cada esteira tem o seu toggle. A Ágil vale até a
  // aprovação; a análise p/ virar negócio só aparece depois dela.
  const livreParaEnviar = reenvioIncompleto || reenvioPendente || aprovadoPotencial || status === "draft" || status === "returned";
  const podeAgil = canSubmit && agilBloqueio === null && livreParaEnviar;
  const podeVirar = canSubmit && virarBloqueio === null && (livreParaEnviar || status === "approved" || pendenteParaVirar);
  const enviosAgil = envios.filter((envio) => envio.esteira === "agil");
  const enviosVirar = envios.filter((envio) => envio.esteira === "virar");
  const mostraVirar = virarBloqueio === null || enviosVirar.length > 0;
  /** Mensagem e botão do envio, abertos pelo toggle da esteira. */
  const formularioDeEnvio = (alvo: ReviewEsteira) => (
    <div className="space-y-2">
      <div className="space-y-1">
        <Label htmlFor={`${fieldId}-envio-${alvo}`} className="text-xs">Comentário do envio</Label>
        {/* Obrigatório no banco (0150): vira comentário no negócio e vai no
            aviso ao gerente. O botão só acende com ele escrito. */}
        <Textarea
          id={`${fieldId}-envio-${alvo}`}
          value={envioMensagem}
          onChange={(event) => setEnvioMensagem(event.target.value)}
          rows={2}
          required
          maxLength={MAX_REVIEW_MESSAGE}
          aria-describedby={`${fieldId}-envio-conta-${alvo}`}
          placeholder="O que o gerente precisa saber sobre este dossiê"
          className="text-xs"
        />
        <p id={`${fieldId}-envio-conta-${alvo}`} className="text-right text-xs tabular-nums text-muted-foreground">
          Obrigatório · {envioMensagem.length}/{MAX_REVIEW_MESSAGE}
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          {submitHint ?? (isAdmin
            ? (envioMensagem.trim() ? "Pronto para ir direto à CCA, sem conferência do gerente." : "Escreva o comentário: ele fica no negócio.")
            : (envioMensagem.trim() ? "Pronto para o gerente conferir." : "Escreva o comentário: ele fica no negócio e avisa o gerente."))}
        </p>
        <Button
          size="sm"
          variant="success"
          className="h-8 shrink-0 gap-1 text-xs"
          disabled={reviewBusy || !canSend || !envioMensagem.trim()}
          onClick={() => void submitForReview(alvo)}
        >
          {reviewBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
          {isAdmin ? "Enviar direto à CCA" : "Enviar ao gerente"}
        </Button>
      </div>
    </div>
  );

  const mostraAcoes = parte !== "arquivos";
  const mostraArquivos = parte !== "acoes";

  // Conferência do gerente embaixo da esteira EM ANÁLISE (19/10/2026): no 2º
  // envio ela ficava sob a Esteira Ágil e parecia ser dela.
  const esteiraEmConferencia: ReviewEsteira = review?.review_esteira === "virar" ? "virar" : "agil";
  const conferencia = (
    <>
        {canReview && status === "pending" && (
          <div className="deal-band-box deal-tone-warning space-y-2 rounded-lg border border-warning/40 bg-warning/5 p-3">
            <p className="deal-band text-sm font-bold">Conferência do gerente</p>
            {submitHint && <p className="text-xs text-warning">{submitHint}</p>}
            <Label htmlFor={`${fieldId}-conferencia`} className="text-xs">Mensagem da conferência</Label>
            {/* Um campo para as duas decisões: motivo obrigatório na devolução;
                na aprovação é opcional e, quando vem, vira comentário (0150). */}
            <Textarea
              id={`${fieldId}-conferencia`}
              value={reviewReason}
              onChange={(event) => setReviewReason(event.target.value)}
              placeholder="Obrigatória para devolver; ao aprovar é opcional e fica registrada no negócio"
              rows={2}
              maxLength={2000}
              className="text-xs"
            />
            <div className="flex justify-end gap-2">
              <Button
                size="sm"
                variant="devolver"
                className="h-8 gap-1 text-xs"
                disabled={reviewBusy || !reviewReason.trim() || monthBlocked}
                onClick={() => decideReview(false)}
              >
                <RotateCcw className="h-3 w-3" /> Devolver
              </Button>
              <Button
                size="sm"
                className="h-8 gap-1 bg-success text-xs text-success-foreground hover:bg-success/90"
                // A aprovação move o negócio para "Em análise" na mesma
                // transação: construtora e mês aberto são exigência do banco.
                disabled={reviewBusy || !hasDeveloper || monthBlocked}
                onClick={() => decideReview(true)}
              >
                {reviewBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <CheckCircle2 className="h-3 w-3" />}
                Aprovar e enviar ao CCA
              </Button>
            </div>
          </div>
        )}

        {status === "pending" && !canReview && (
          <p className="text-xs text-muted-foreground">
            Aguardando a conferência de um gerente ou diretor do negócio.
          </p>
        )}
        {status === "approved" && (
          <p className="text-xs text-success">
            Conferência concluída: o negócio entrou na{" "}
            <strong>{REVIEW_ESTEIRA_LABEL[review?.review_esteira ?? "agil"]}</strong>, a análise de
            crédito. O andamento aparece no Status 2 e no histórico.
          </p>
        )}
    </>
  );

  return (
    <div className="space-y-3">
      {mostraAcoes && (
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Badge variant="outline" className={meta.className}>{meta.label}</Badge>
          {casoAberto && filaCca && <p className="text-xs text-muted-foreground">Na fila da CCA: {filaCca}</p>}
        </div>

        {/* Quem enviou e quem decidiu: a primeira pergunta de quem recebe a devolução. */}
        {(enviadoPor || decididoPor) && (
          <dl className="space-y-0.5 text-xs text-muted-foreground">
            {enviadoPor && (
              <div className="flex flex-wrap gap-x-1">
                <dt>Último envio</dt>
                <dd className="text-foreground">
                  {enviadoPor}{review?.review_esteira ? ` · ${REVIEW_ESTEIRA_LABEL[review.review_esteira]}` : ""}
                </dd>
              </div>
            )}
            {decididoPor && (
              <div className="flex flex-wrap gap-x-1">
                <dt>{status === "returned" ? "Devolvido por" : "Conferido por"}</dt>
                <dd className="text-foreground">{decididoPor}</dd>
              </div>
            )}
          </dl>
        )}

        {status === "returned" && review?.document_review_reason && (
          <div className="rounded-md border border-destructive/30 bg-destructive/5 p-2">
            <p className="text-xs font-semibold text-destructive">Motivo da devolução</p>
            <p className="mt-0.5 text-xs text-foreground">{review.document_review_reason}</p>
          </div>
        )}

        <EsteiraDoNegocio
          titulo={REVIEW_ESTEIRA_LABEL.agil}
          envios={enviosAgil}
          nomes={nomes}
          aberta={aberta === "agil"}
          disponivel={podeAgil}
          rotuloEnvio={reenvioIncompleto ? "Reenviar (encerra o envio anterior)" : reenvioPendente ? "Reenviar à Esteira Ágil (pendência)" : "Enviar à Esteira Ágil"}
          onAlternar={(ligado) => setAberta(ligado ? "agil" : null)}
          aviso={!canSubmit && (status === "draft" || status === "returned")
            ? "Só corretor, gerente ou diretor do negócio envia o dossiê; aqui você acompanha o andamento."
            : null}
        >
          {formularioDeEnvio("agil")}
        </EsteiraDoNegocio>

        {esteiraEmConferencia === "agil" && conferencia}

        {mostraVirar && (
          <EsteiraDoNegocio
            titulo={REVIEW_ESTEIRA_LABEL.virar}
            envios={enviosVirar}
            nomes={nomes}
            aberta={aberta === "virar"}
            disponivel={podeVirar}
            rotuloEnvio={pendenciaDeVirar ? "Reenviar análise p/ virar negócio" : "Enviar análise p/ virar negócio"}
            onAlternar={(ligado) => setAberta(ligado ? "virar" : null)}
            aviso={null}
          >
            {formularioDeEnvio("virar")}
          </EsteiraDoNegocio>
        )}
        {esteiraEmConferencia === "virar" && conferencia}

        {/* Envio do dossiê à construtora: do gerente, depois de conferir, só no
            fluxo externo. Sem e-mail o botão diz por quê em vez de sumir. */}
        {status === "approved" && canReview && developer?.flow === "external" && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            {!developer.hasEmail && (
              <p id={`${fieldId}-construtora-motivo`} className="text-xs text-warning">
                {DEVELOPER_WITHOUT_EMAIL}
              </p>
            )}
            <Button
              size="sm"
              variant="success"
              className="ml-auto h-8 shrink-0 gap-1 text-xs"
              disabled={!developer.hasEmail}
              aria-describedby={developer.hasEmail ? undefined : `${fieldId}-construtora-motivo`}
              onClick={() => setEnvioAberto(true)}
            >
              <Send className="h-3 w-3" /> Enviar à construtora
            </Button>
          </div>
        )}
      </div>
      )}

      {mostraAcoes && podeDevolverAoComercial && (
        <Button type="button" variant="devolver" size="sm" className="w-full" onClick={() => setDevolvendo(true)}>
          <Undo2 className="mr-1 h-4 w-4" aria-hidden /> Devolver ao comercial
        </Button>
      )}
      {devolvendo && (
        <CcaDevolverDialog
          deal={{ dealId, client: clientName }}
          onClose={() => setDevolvendo(false)}
          onDone={async () => {
            await load();
            await onReviewChanged?.();
            onMovimento?.();
          }}
        />
      )}

      {mostraArquivos && (<>
      <div className="flex items-center gap-2 flex-wrap">
        <p className="text-sm font-bold text-success">Anexar Documentos</p>
        {semCatalogo ? (
          <Badge variant="destructive">Catálogo desligado</Badge>
        ) : missing.length > 0 ? (
          <Badge variant="destructive">
            Faltam {missing.length} obrigatório{missing.length > 1 ? "s" : ""}
          </Badge>
        ) : (
          <Badge variant="outline">Obrigatórios completos</Badge>
        )}
        {vigentes.length > 0 && (
          <Button
            size="sm"
            variant="ghost"
            className="h-6 text-xs gap-1 ml-auto"
            disabled={juntando}
            onClick={() => void baixarTudoEmPdf(vigentes)}
          >
            {juntando ? <Loader2 className="h-3 w-3 animate-spin" /> : <FileStack className="h-3 w-3" />}
            {juntando ? "Montando PDF…" : "Baixar tudo em PDF"}
          </Button>
        )}
        {vigentes.length > 0 && (
          <Button
            size="sm"
            variant="ghost"
            className="h-6 text-xs gap-1"
            disabled={baixandoTodos}
            onClick={() => void baixarTodos(vigentes)}
          >
            {baixandoTodos ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
            {baixandoTodos ? "Montando pasta…" : `Baixar todos em pasta (${vigentes.length})`}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          className={cn("h-6 text-xs gap-1", vigentes.length === 0 && "ml-auto")}
          onClick={() => setShowHistory((v) => !v)}
        >
          <History className="h-3 w-3" /> {showHistory ? "Ocultar" : "Ver"} histórico
        </Button>
      </div>
      {temTravados && (
        <p className="text-xs text-muted-foreground">
          {pendenciaDoContrato
            ? "Virou negócio com pendência: anexe o que falta (o CCA é avisado). Os documentos aprovados ficam travados."
            : "Documentos aprovados ficam travados. Os complementares podem ser excluídos ou renomeados até virar negócio."}
        </p>
      )}

      {/* A marca por linha explica UM documento; sem esta frase o corretor lê
          "Faltam 3 obrigatórios" olhando para um tipo que visivelmente tem anexo
          e conclui que a tela conta errado. Pior no gerente: a mesma frase de
          "anexe" chega a quem tem `canAttach = false` e não tem o que fazer com
          ela — a saída dele é devolver ao corretor, e isso precisa estar dito. */}
      {ausentesVigentes.length > 0 && (
        <p className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive">
          {ausentesVigentes.length === 1
            ? "1 documento está no dossiê, mas o arquivo não está no armazenamento"
            : `${ausentesVigentes.length} documentos estão no dossiê, mas o arquivo não está no armazenamento`}
          {" — por isso continuam contando como obrigatório faltante. "}
          {canAttach
            ? "Use «Reenviar» na linha marcada em vermelho."
            : canReview && status === "pending"
              ? "Anexar está travado enquanto o dossiê está em conferência: devolva ao corretor com este motivo."
              : "Quem edita o negócio precisa anexar o arquivo de novo."}
        </p>
      )}

      {/* Botão que some precisa dizer por quê: sem esta frase o corretor abre a
          aba depois de enviar ao gerente e procura o "Anexar" que sumiu. */}
      {canUpload && !canAttach && (
        <p className="rounded-md border border-border/50 bg-muted/20 p-2 text-xs text-muted-foreground">
          {status === "pending"
            ? "O dossiê está com o gerente: trocar um arquivo agora mudaria o que ele está conferindo. Peça a devolução para anexar de novo."
            : casoAberto
              ? "O dossiê está em análise na CCA e não recebe arquivo do comercial agora. Para anexar, peça à CCA para «Devolver ao comercial»: o negócio volta para você no mesmo status."
              : "Anexar está travado neste dossiê. Fale com a CCA."}
        </p>
      )}


      {semCatalogo && (
        <EmptyState
          icon={FileX}
          tone="danger"
          title="Nenhum tipo de documento ativo"
          description="O catálogo foi desligado em Esteira CCA → Tipos de documento. Sem tipo ativo não há o que anexar nem o que o gerente conferir."
        />
      )}

      {canAttach && types.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Arraste os arquivos até a linha do tipo de documento, ou use o botão Anexar.
        </p>
      )}
      <div className="space-y-2">
        {types.map((type) => {
          const all = byType.get(type.id) ?? [];
          const current = all.filter((d) => !d.superseded_at);
          const superseded = all.filter((d) => d.superseded_at);
          const visible = showHistory ? all : current;
          const rotulo = (
            <>
              {type.required_for_conversion && <span className="text-destructive mr-1">*</span>}
              {type.label}
              {type.allows_multiple && (
                <span className="ml-1 text-xs font-normal text-muted-foreground">(vários)</span>
              )}
            </>
          );

          return (
            <div
              key={type.id}
              className={cn(
                "rounded-lg border border-border/60 bg-muted/10 p-2.5 transition-colors",
                arrastando === type.id && "border-primary border-dashed bg-primary/10",
              )}
              onDragOver={canAttach && busy !== type.id ? (e) => {
                // Só arquivo: arrastar texto ou link não vira anexo.
                if (!e.dataTransfer.types.includes("Files")) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "copy";
                if (arrastando !== type.id) setArrastando(type.id);
              } : undefined}
              onDragLeave={(e) => {
                // Sair para um filho não é sair da área.
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setArrastando(null);
              }}
              onDrop={canAttach && busy !== type.id ? (e) => {
                e.preventDefault();
                setArrastando(null);
                void handleFiles(type, e.dataTransfer.files);
              } : undefined}
            >
              <div className="flex items-center justify-between gap-2 mb-1.5">
                {/* `htmlFor`/`id` e `aria-label`: os nove campos compartilhavam o
                    mesmo nome acessível ("Anexar"), e o input escondido não
                    tinha nome nenhum — quem usa leitor de tela ouvia nove
                    botões idênticos. */}
                {canAttach ? (
                  <label htmlFor={`${fieldId}-${type.id}`} className="text-xs font-semibold text-foreground flex-1">
                    {rotulo}
                  </label>
                ) : (
                  // `label` sem controle associado é ruído para leitor de tela:
                  // quando não há campo de arquivo, o rótulo é texto.
                  <p className="text-xs font-semibold text-foreground flex-1">{rotulo}</p>
                )}
                {/* Sem `can_edit_deal` o insert em `deal_documents` é barrado
                    depois de o arquivo já ter subido: o botão sai da tela em
                    vez de o banco recusar (a explicação fica na lista abaixo). */}
                {canAttach && (
                  <>
                    <input
                      id={`${fieldId}-${type.id}`}
                      aria-label={type.label}
                      ref={(el) => (inputRefs.current[type.id] = el)}
                      type="file"
                      multiple={type.allows_multiple}
                      className="hidden"
                      onChange={(e) => handleFiles(type, e.target.files)}
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs gap-1"
                      aria-label={`Anexar ${type.label}`}
                      disabled={busy === type.id}
                      onClick={() => inputRefs.current[type.id]?.click()}
                    >
                      {busy === type.id
                        ? <Loader2 className="h-3 w-3 animate-spin" />
                        : <Upload className="h-3 w-3" />}
                      Anexar
                    </Button>
                  </>
                )}
              </div>

              {visible.length > 0 ? (
                <div className="space-y-1">
                  {visible.map((d) => {
                    // Em tipo que não versiona, `stored_name` sai só de
                    // {tipo}-{cliente}-{data}: duas versões do MESMO dia têm nome
                    // idêntico e, com o histórico aberto, os botões ficavam com o
                    // mesmo nome acessível. A versão entra no rótulo apenas onde
                    // há ambiguidade de fato — renomear o caso comum trocaria o
                    // nome que o operador já conhece.
                    const rotuloBase = documentDisplayName(d);
                    const nome = visible.filter((o) => documentDisplayName(o) === rotuloBase).length > 1
                      ? `${rotuloBase} versão ${d.version}`
                      : rotuloBase;
                    // Apelido posto pelo operador (0106). Com ele na tela, o nome
                    // técnico continua visível ao lado: é ele que a construtora
                    // recebe anexado, e esconder isso faria o operador achar que
                    // renomeou o arquivo.
                    const apelidado = Boolean(d.display_name?.trim());
                    const editando = renaming && renaming.id === d.id ? renaming : null;
                    // O registro existe e o arquivo não: oferecer "Baixar" aqui
                    // é prometer o que a assinatura vai recusar. A linha diz o
                    // que aconteceu e passa a oferecer o reenvio, que é o único
                    // conserto — o arquivo não volta sozinho.
                    const ausente = semArquivo?.has(d.storage_path) === true;
                    return (
                    <div
                      key={d.id}
                      // `flex-wrap` + `min-w-0`: a 375 px o nome do arquivo, a
                      // versão, o tamanho e os dois botões não cabem numa linha
                      // — sem quebrar, "Baixar" e "Excluir" saíam da tela.
                      className={`flex flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded px-2 py-1 text-xs ${
                        ausente ? "bg-destructive/10" : d.superseded_at ? "bg-muted/40 opacity-70" : "bg-success/10"
                      }`}
                    >
                      {editando ? (
                        <form
                          className="flex min-w-0 flex-1 items-center gap-1"
                          onSubmit={(event) => {
                            event.preventDefault();
                            void saveAlias(d, editando.value);
                          }}
                        >
                          <input
                            autoFocus
                            value={editando.value}
                            onChange={(event) => setRenaming({ id: d.id, value: event.target.value })}
                            // Esc desiste sem gravar: é o que a caixa de texto de
                            // uma linha faz em qualquer lugar, e sem isto a única
                            // saída era clicar no "x".
                            onKeyDown={(event) => { if (event.key === "Escape") setRenaming(null); }}
                            maxLength={MAX_DOCUMENT_ALIAS}
                            aria-label={`Apelido de ${d.stored_name}`}
                            placeholder={d.stored_name}
                            className="min-w-0 flex-1 rounded border border-border bg-background px-1.5 py-0.5 text-xs text-foreground"
                          />
                          <button
                            type="submit"
                            disabled={busy === d.id}
                            aria-label="Salvar apelido"
                            className="text-primary hover:text-primary/80 disabled:opacity-50"
                          >
                            {busy === d.id
                              ? <Loader2 className="h-3 w-3 animate-spin" />
                              : <Check className="h-3 w-3" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => setRenaming(null)}
                            aria-label="Cancelar apelido"
                            className="text-muted-foreground hover:text-foreground"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </form>
                      ) : (
                      <span className={`flex min-w-0 flex-1 items-center gap-1 ${
                        ausente ? "text-destructive" : d.superseded_at ? "text-muted-foreground" : "text-success"
                      }`}>
                        {ausente
                          ? <FileX className="h-3 w-3 shrink-0" />
                          : <Paperclip className="h-3 w-3 shrink-0" />}
                        <span className="truncate">{rotuloBase}</span>
                        {apelidado && (
                          <span className="truncate text-muted-foreground">· {d.stored_name}</span>
                        )}
                        <span className="shrink-0 opacity-70">v{d.version} {formatSize(d.size_bytes)}</span>
                        {d.superseded_at && <span className="shrink-0 italic">· substituído</span>}
                        {!d.superseded_at && temTravados && (
                          d.locked_at
                            ? <span className="flex shrink-0 items-center gap-0.5 font-semibold"><Lock className="h-3 w-3" aria-hidden /> aprovado</span>
                            : <span className="shrink-0 font-semibold text-info">· complementar</span>
                        )}
                        {ausente && <span className="shrink-0 font-semibold">· arquivo ausente</span>}
                      </span>
                      )}
                      <span className="flex items-center gap-2 shrink-0">
                        {/* Apelido só no vigente: o histórico "fica tudo como
                            está" (decisão do cliente em 10/09/2026). Quem pode
                            renomear é quem `can_edit_deal` autoriza — a MESMA
                            cláusula que `rename_deal_document` cobra, então não
                            existe botão que o banco recuse. */}
                        {canUpload && !d.superseded_at && !editando && (
                          <button
                            type="button"
                            onClick={() => setRenaming({ id: d.id, value: d.display_name ?? "" })}
                            aria-label={`Renomear ${nome}`}
                            className="text-muted-foreground hover:text-foreground flex items-center gap-1"
                          >
                            <Pencil className="h-3 w-3" /> Renomear
                          </button>
                        )}
                        {ausente ? (
                          canAttach && !d.superseded_at && (
                            <button
                              type="button"
                              onClick={() => inputRefs.current[type.id]?.click()}
                              // Mesma trava do "Anexar" irmão: sem ela um segundo
                              // clique durante o envio dispara outro `handleFiles`
                              // sobre o mesmo tipo — e o retorno visual fica no
                              // topo do cartão, longe da linha clicada.
                              disabled={busy === type.id}
                              aria-label={`Reenviar ${nome}`}
                              className="text-primary hover:text-primary/80 flex items-center gap-1 disabled:opacity-50"
                            >
                              {busy === type.id
                                ? <Loader2 className="h-3 w-3 animate-spin" />
                                : <Upload className="h-3 w-3" />}
                              Reenviar
                            </button>
                          )
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => void previewDocument(d)}
                              disabled={previewing === d.id}
                              aria-label={`Visualizar ${nome}`}
                              className="flex items-center gap-1 text-info hover:text-info/80 disabled:opacity-50"
                            >
                              {previewing === d.id
                                ? <Loader2 className="h-3 w-3 animate-spin" />
                                : <Eye className="h-3 w-3" />}
                              Visualizar
                            </button>
                            <button
                              type="button"
                              onClick={() => download(d)}
                              aria-label={`Baixar ${nome}`}
                              className="text-primary hover:text-primary/80 flex items-center gap-1"
                            >
                              <Download className="h-3 w-3" /> Baixar
                            </button>
                          </>
                        )}
                        {podeExcluir(d) && !d.superseded_at && (
                          <button
                            type="button"
                            onClick={() => remove(d)}
                            disabled={busy === d.id}
                            aria-label={`Excluir ${nome}`}
                            className="text-destructive hover:text-destructive/80 flex items-center gap-1 disabled:opacity-50"
                          >
                            {busy === d.id
                              ? <Loader2 className="h-3 w-3 animate-spin" />
                              : <Trash2 className="h-3 w-3" />}
                            Excluir
                          </button>
                        )}
                      </span>
                    </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground italic">
                  {canAttach
                    ? "Nenhum arquivo anexado"
                    : canUpload
                      ? status === "pending"
                        ? "Nenhum arquivo anexado. O dossiê está com o gerente; peça a devolução para anexar."
                        : "Nenhum arquivo anexado. O dossiê está em análise na CCA; peça a devolução ao comercial para anexar."
                      : "Nenhum arquivo anexado. Você acompanha este dossiê; anexar é de quem edita o negócio."}
                </p>
              )}

              {!showHistory && superseded.length > 0 && (
                <p className="text-xs text-muted-foreground mt-1">
                  +{superseded.length} versão(ões) no histórico
                </p>
              )}
            </div>
          );
        })}
      </div>

      </>)}

      {envioAberto && developer && (
        <DeveloperSubmissionDialog
          open
          onClose={() => setEnvioAberto(false)}
          dealId={dealId}
          clientName={clientName}
          developerName={developer.name}
          // Enfileirar pode mover o caso para "Enviado à Construtora" (gatilho
          // da 0077), e o modal por baixo precisa reler o negócio.
          onChanged={async () => { await onReviewChanged?.(); onMovimento?.(); }}
        />
      )}

      <Dialog open={Boolean(preview)} onOpenChange={(open) => { if (!open) setPreview(null); }}>
        <DialogContent className="flex h-[88dvh] max-w-5xl flex-col overflow-hidden p-0">
          <DialogHeader className="shrink-0 border-b border-border px-5 py-4">
            <DialogTitle className="truncate pr-8">
              {preview ? documentDisplayName(preview.doc) : "Visualizar documento"}
            </DialogTitle>
            <DialogDescription>
              Visualização rápida. Use Baixar se o navegador não conseguir exibir este formato.
            </DialogDescription>
          </DialogHeader>
          {preview && ehPdf(preview.doc) ? (
            <Suspense fallback={<p role="status" className="flex-1 p-4 text-center">Carregando visualizador…</p>}>
              <PdfDocumentViewer key={preview.url} url={preview.url} />
            </Suspense>
          ) : preview && (
            <div className="min-h-0 flex-1 overflow-auto bg-slate-950/60 p-2 [-webkit-overflow-scrolling:touch]">
              {preview.doc.mime_type?.startsWith("image/") ? (
                <img src={preview.url} alt={documentDisplayName(preview.doc)} className="mx-auto h-auto max-w-full" />
              ) : (
                <iframe title={`Visualização de ${documentDisplayName(preview.doc)}`} src={preview.url} className="h-full w-full rounded-md bg-white" />
              )}
            </div>
          )}
          {preview && (
            <a
              href={preview.url}
              target="_blank"
              rel="noreferrer"
              className="shrink-0 border-t border-border px-5 py-2 text-center text-xs font-medium text-primary underline"
            >
              Abrir em tela cheia
            </a>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
