import { supabase } from "./client";
import { dbError } from "@/lib/supabaseError";

/**
 * Documentos do negócio — upload com renomeação, download assinado e histórico.
 *
 * O banco resolve versionamento sozinho: `deal_documents_enforce_single` calcula
 * a `version` e `deal_documents_supersede` marca a anterior como substituída, os
 * dois no insert. O cliente não mexe em `version` nem em `superseded_at`; se
 * mexer, briga com o trigger.
 */

export const DEAL_DOCUMENTS_BUCKET = "deal-documents";

/** Uma lista só: as duas consultas que devolvem `DealDocumentRecord` liam
 *  colunas escritas duas vezes, e uma coluna nova entrava numa e esquecia a
 *  outra. */
const DOCUMENT_COLUMNS =
  "id,deal_id,document_type_id,storage_path,original_name,stored_name,display_name,mime_type,size_bytes,version,superseded_at,locked_at,created_at";

/**
 * Fronteira do upload: nada de tamanho nem de extensão era conferido antes de o
 * arquivo subir. O bucket ganhou teto de servidor na migration 0059 — este
 * limite existe para o usuário ver a recusa ANTES de esperar o envio inteiro.
 */
export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;

/** Extensões aceitas no dossiê. Lista curta de propósito: documento de crédito
 *  é PDF, foto ou planilha — executável e pacote compactado não entram. */
export const ALLOWED_DOCUMENT_EXTENSIONS = [
  "pdf", "jpg", "jpeg", "png", "webp", "heic", "heif",
  "doc", "docx", "xls", "xlsx", "csv", "txt",
] as const;

/** Motivo da recusa em pt-BR, ou `null` quando o arquivo serve. É a MESMA regra
 *  que `uploadDealDocument` aplica; a tela a usa antes só para poder dizer qual
 *  dos arquivos escolhidos não passou. */
export function validateDocumentFile(file: { name: string; size: number }): string | null {
  if (file.size === 0) return `"${file.name}" está vazio.`;
  if (file.size > MAX_DOCUMENT_BYTES) {
    return `"${file.name}" passa de ${Math.round(MAX_DOCUMENT_BYTES / (1024 * 1024))} MB.`;
  }
  const ext = extensionOf(file.name);
  if (!ext) return `"${file.name}" está sem extensão.`;
  if (!(ALLOWED_DOCUMENT_EXTENSIONS as readonly string[]).includes(ext)) {
    return `"${file.name}" tem extensão .${ext}, que não é aceita no dossiê.`;
  }
  return null;
}

/** Teto do apelido. 120 é o que cabe numa linha da lista a 375 px sem empurrar
 *  "Baixar"/"Excluir" para fora; o mesmo número está no `check` da 0106. */
export const MAX_DOCUMENT_ALIAS = 120;

/**
 * Motivo da recusa do apelido, ou `null` quando serve. Vazio é válido: é como a
 * tela LIMPA o apelido e volta a mostrar o `stored_name`.
 *
 * Mesma regra que a 0106 cobra no `check` e na RPC — a tela a usa antes só para
 * o operador ver a recusa enquanto digita.
 */
export function validateDocumentAlias(value: string): string | null {
  return value.trim().length > MAX_DOCUMENT_ALIAS
    ? `O apelido passa de ${MAX_DOCUMENT_ALIAS} caracteres.`
    : null;
}

export type DocumentTypeRecord = {
  id: string;
  code: string;
  label: string;
  category: string;
  required_for_conversion: boolean;
  allows_multiple: boolean;
  naming_pattern: string | null;
  sort_order: number;
};

export type DealDocumentRecord = {
  id: string;
  deal_id: string;
  document_type_id: string;
  storage_path: string;
  original_name: string;
  stored_name: string;
  /** Apelido escolhido na tela (0106), ou `null`. NÃO substitui o
   *  `stored_name`: é o `stored_name` que vai anexado no e-mail da construtora
   *  (`submission-dispatch`) e no download assinado. */
  display_name: string | null;
  mime_type: string | null;
  size_bytes: number | null;
  version: number;
  superseded_at: string | null;
  /** Travado na aprovação do crédito ou ao virar negócio (0285). `null` =
   *  complementar: o comercial ainda exclui. Limpo quando volta ao INCOMPLETO. */
  locked_at: string | null;
  created_at: string;
};

/** O que a tela mostra: apelido quando há, nome técnico quando não. Uma função
 *  só, porque toda lista de anexo precisa da mesma resposta. */
export const documentDisplayName = (
  doc: Pick<DealDocumentRecord, "display_name" | "stored_name">,
): string => doc.display_name?.trim() || doc.stored_name;

export type DocumentReviewStatus = "draft" | "pending" | "returned" | "approved";

/** Esteira do envio ao gerente (0150): 1º envio ou 2º, com crédito aprovado. */
export type ReviewEsteira = "agil" | "virar";

export const REVIEW_ESTEIRA_LABEL: Record<ReviewEsteira, string> = {
  agil: "Esteira Ágil",
  virar: "Análise p/ virar negócio",
};

/** Teto da mensagem que `submit_deal_for_manager_review` cobra. */
export const MAX_REVIEW_MESSAGE = 4000;

export type DealDocumentReview = {
  /** Esteira do último envio; `null` antes do primeiro envio da 0150. */
  review_esteira: ReviewEsteira | null;
  document_review_status: DocumentReviewStatus;
  document_review_requested_at: string | null;
  document_review_requested_by: string | null;
  document_reviewed_at: string | null;
  document_reviewed_by: string | null;
  document_review_reason: string | null;
};

/**
 * Quem pode ANEXAR agora — a mesma cláusula que `deal_documents_insert` cobra
 * desde a 0077.
 *
 * A partir do envio ao gerente o dossiê é prova: trocar a versão que o gerente
 * aprovou e que o analista vai baixar, sem deixar rastro, era o furo. O CCA
 * continua podendo juntar documento depois (retorno do banco, laudo), e por
 * isso ele entra por `cca.review` em vez de o estado travar todo mundo.
 */
export function canAttachNow(input: {
  status: DocumentReviewStatus;
  isAdmin: boolean;
  hasCcaReview: boolean;
  /** Status do caso na CCA; aprovado sem caso em análise volta ao comercial (0229). */
  caseStatus?: string | null;
}): boolean {
  const emAnalise = ["under_review", "sent_to_agency", "sent_to_developer"].includes(input.caseStatus ?? "");
  return input.isAdmin || input.hasCcaReview
    || input.status === "draft" || input.status === "returned"
    || (input.status === "approved" && !emAnalise);
}

/** Caso ainda na esteira da CCA — o mesmo filtro de `devolver_ao_comercial` (0229). */
export const ccaCaseIsOpen = (status: string | null | undefined): boolean =>
  Boolean(status) && !["approved", "rejected", "cancelled"].includes(status ?? "");

export async function listDocumentTypes(): Promise<DocumentTypeRecord[]> {
  const { data, error } = await supabase
    .from("document_types")
    .select("id,code,label,category,required_for_conversion,allows_multiple,naming_pattern,sort_order")
    .eq("active", true)
    .order("sort_order");
  if (error) throw dbError("document_types", error);
  return (data ?? []) as DocumentTypeRecord[];
}

export async function listDealDocuments(dealId: string): Promise<DealDocumentRecord[]> {
  const { data, error } = await supabase
    .from("deal_documents")
    .select(DOCUMENT_COLUMNS)
    .eq("deal_id", dealId)
    .order("created_at", { ascending: false });
  if (error) throw dbError("deal_documents", error);
  return data ?? [];
}

export async function getDealDocumentReview(dealId: string): Promise<DealDocumentReview> {
  const { data, error } = await supabase
    .from("deals")
    .select("document_review_status,document_review_requested_at,document_review_requested_by,document_reviewed_at,document_reviewed_by,document_review_reason,review_esteira")
    .eq("id", dealId)
    .single();
  if (error) throw dbError("deals", error);
  return data as DealDocumentReview;
}

export async function listMyDealRoles(dealId: string, profileId: string): Promise<string[]> {
  const { data, error } = await supabase
    .from("deal_participants")
    .select("role")
    .eq("deal_id", dealId)
    .eq("profile_id", profileId);
  if (error) throw dbError("deal_participants", error);
  const papeis = (data ?? []).map((row) => row.role);
  // 0369: gerente da equipe de um corretor do negócio confere como gerente,
  // mesmo sem estar gravado no negócio (a corretora que é gerente da própria equipe).
  if (!papeis.includes("manager")) {
    const lider = supabase as unknown as {
      rpc(nome: "lidera_corretor_do_negocio", args: { p_deal_id: string }):
        PromiseLike<{ data: boolean | null; error: { message?: string } | null }>;
    };
    const { data: lidera, error: erroLider } = await lider.rpc("lidera_corretor_do_negocio", { p_deal_id: dealId });
    if (!erroLider && lidera) papeis.push("manager");
  }
  return papeis;
}

/**
 * Nome de cada participante do negócio, por `profile_id`.
 *
 * A auditoria da conferência (quem enviou, quem aprovou/devolveu) só existia em
 * `deals.document_review_*`, e a tela mostrava nada. Ler `profiles` direto não
 * serve: `profiles_select` é `auth_visible_profiles()`, e o corretor **não
 * enxerga o perfil do gerente** — a linha voltaria vazia justamente para quem
 * mais precisa saber quem devolveu o dossiê. A RPC `deal_participant_names`
 * (0027) é `security definer` e existe para isto: nome de quem participa de um
 * negócio que a pessoa já pode abrir, sem ampliar a visibilidade de perfis.
 *
 * O filtro por `deal_id` vai no PostgREST: a função devolve os participantes de
 * TODOS os negócios visíveis, e o modal precisa de um só.
 */
export async function dealParticipantNames(dealId: string): Promise<Record<string, string>> {
  const { data, error } = await supabase
    .rpc("deal_participant_names")
    .eq("deal_id", dealId);
  if (error) throw dbError("deal_participant_names", error);
  const nomes: Record<string, string> = {};
  for (const row of (data ?? []) as { profile_id: string; full_name: string | null }[]) {
    if (row.full_name) nomes[row.profile_id] = row.full_name;
  }
  return nomes;
}

/** Remove acento e pontuação para o nome sobreviver a qualquer sistema de
 *  arquivos. Espelha o `slugify` do banco, mas para nome de arquivo. */
const slug = (value: string) =>
  value
    // NFD separa a letra do acento; \p{M} remove as marcas sem precisar de
    // caractere combinante literal no código-fonte.
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase() || "sem-nome";

const extensionOf = (fileName: string) => {
  const i = fileName.lastIndexOf(".");
  return i > 0 ? fileName.slice(i + 1).toLowerCase() : "";
};

/**
 * Resolve o `naming_pattern` do tipo de documento.
 *
 * Placeholders documentados na migration 0003: {tipo}, {cliente}, {data} e
 * {negocio}. Placeholder desconhecido é removido em vez de aparecer literal no
 * nome do arquivo — "{obra}-joao.pdf" seria pior que "joao.pdf".
 *
 * `distinguir` existe por causa de `allows_multiple`. Nenhum placeholder do
 * padrão varia entre dois arquivos do MESMO tipo, no mesmo negócio, no mesmo
 * dia: dois anexos em "Outros" viravam os dois `outros-<cliente>-<data>.pdf`,
 * a lista mostrava duas linhas idênticas e os dois "Baixar" entregavam arquivos
 * diferentes com o mesmo nome. Nos tipos que versionam isso não acontece (só um
 * vigente por vez), por isso o sufixo entra apenas onde há de fato vários.
 *
 * `ocupados` fecha o buraco que sobrava: dois arquivos com o MESMO nome original
 * (o caso real é o celular, que chama tudo de `documento.pdf`) davam o mesmo
 * `stored_name` mesmo com o sufixo — e `stored_name` é o nome do anexo no
 * e-mail da construtora (`submission-dispatch`), onde dois anexos homônimos são
 * indistinguíveis. Sufixo numérico `-2`, `-3`… mantém o molde por tipo intacto:
 * o primeiro arquivo continua com o nome de sempre.
 */
export function resolveStoredName(
  pattern: string | null,
  parts: { tipo: string; cliente: string; negocio: string; data?: Date },
  originalName: string,
  options?: { distinguir?: boolean; ocupados?: ReadonlySet<string> },
): string {
  const date = parts.data ?? new Date();
  const iso = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  const values: Record<string, string> = {
    tipo: slug(parts.tipo),
    cliente: slug(parts.cliente),
    negocio: slug(parts.negocio),
    data: iso,
  };

  const ext = extensionOf(originalName);
  const semExtensao = ext ? originalName.slice(0, -(ext.length + 1)) : originalName;

  const base = (pattern || "{tipo}-{cliente}-{data}")
    .replace(/\{(\w+)\}/g, (_, token: string) => values[token] ?? "")
    .concat(options?.distinguir ? `-${slug(semExtensao)}` : "")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");

  const safeBase = base || slug(originalName);
  const comExtensao = (nome: string) => (ext ? `${nome}.${ext}` : nome);

  const ocupados = options?.ocupados ?? new Set<string>();
  let candidato = comExtensao(safeBase);
  // Começa em 2 porque o "-1" implícito é o arquivo que já está lá. Termina
  // sempre: `ocupados` é finito e cada volta gera um nome novo.
  let n = 2;
  while (ocupados.has(candidato)) {
    candidato = comExtensao(`${safeBase}-${n}`);
    n += 1;
  }
  return candidato;
}

export type UploadDealDocumentInput = {
  dealId: string;
  documentType: DocumentTypeRecord;
  file: File;
  clientName: string;
  dealCode: string;
  /** `stored_name` dos anexos que este tipo já tem neste negócio — inclusive os
   *  que acabaram de subir no mesmo lote. Só usado nos tipos que aceitam vários:
   *  o tipo que versiona precisa do nome ESTÁVEL entre as versões. */
  usedNames?: readonly string[];
};

/**
 * Envia o arquivo e registra a linha. Devolve o registro criado.
 *
 * O caminho no bucket carrega um sufixo de tempo porque `storage_path` é único
 * e a versão anterior continua existindo (é o histórico que o CCA pediu) — dois
 * envios do mesmo tipo colidiriam. O nome amigável fica em `stored_name`, que é
 * o que o usuário vê e baixa.
 */
export async function uploadDealDocument(input: UploadDealDocumentInput): Promise<DealDocumentRecord> {
  const { dealId, documentType, file, clientName, dealCode, usedNames } = input;

  // Ponto único da validação de fronteira: todo chamador passa por aqui.
  const rejected = validateDocumentFile(file);
  if (rejected) throw new Error(rejected);

  const storedName = resolveStoredName(
    documentType.naming_pattern,
    { tipo: documentType.code, cliente: clientName, negocio: dealCode },
    file.name,
    {
      distinguir: documentType.allows_multiple,
      ocupados: documentType.allows_multiple ? new Set(usedNames ?? []) : undefined,
    },
  );
  const path = `${dealId}/${Date.now()}-${storedName}`;

  const { error: uploadError } = await supabase.storage
    .from(DEAL_DOCUMENTS_BUCKET)
    .upload(path, file, { contentType: file.type || undefined, upsert: false });
  if (uploadError) throw dbError("enviar documento", uploadError);

  const { data, error } = await supabase
    .from("deal_documents")
    .insert({
      deal_id: dealId,
      document_type_id: documentType.id,
      storage_path: path,
      original_name: file.name,
      stored_name: storedName,
      mime_type: file.type || null,
      size_bytes: file.size,
    })
    .select(DOCUMENT_COLUMNS)
    .single();

  if (error) {
    // Não deixa arquivo órfão no bucket quando o insert é barrado pela RLS —
    // mesmo cuidado que `uploadLeadAttachment` já tomava.
    await supabase.storage.from(DEAL_DOCUMENTS_BUCKET).remove([path]);
    throw dbError("registrar documento", error);
  }
  return data;
}

/**
 * Grava o APELIDO do anexo — o rótulo da tela, não o nome do arquivo.
 *
 * `stored_name` continua intocado de propósito: é ele que `submission-dispatch`
 * usa como nome do anexo no e-mail da construtora e que o download assinado
 * entrega. Renomear o arquivo mudaria o registro do que já foi enviado.
 *
 * Vai por RPC porque `deal_documents` não tem policy de UPDATE — e não pode
 * ganhar uma: a 0023 concede `update` de TABELA a `authenticated`, então
 * qualquer policy nova abriria junto `storage_path`, `stored_name`, `version` e
 * `superseded_at`, que a 0077 travou. `rename_deal_document` é
 * `security definer`, cobra `can_edit_deal` e grava uma coluna só.
 *
 * String vazia limpa o apelido e a lista volta ao nome técnico.
 */
export async function renameDealDocument(
  documentId: string,
  alias: string,
): Promise<DealDocumentRecord> {
  const rejected = validateDocumentAlias(alias);
  if (rejected) throw new Error(rejected);
  const { data, error } = await supabase.rpc("rename_deal_document", {
    p_document_id: documentId,
    p_alias: alias.trim() || null,
  });
  if (error) throw dbError("rename_deal_document", error);
  return data;
}

/** URL assinada de 5 minutos, já com o nome amigável no download. */
export async function signedDocumentUrl(doc: Pick<DealDocumentRecord, "storage_path" | "stored_name">): Promise<string> {
  const { data, error } = await supabase.storage
    .from(DEAL_DOCUMENTS_BUCKET)
    .createSignedUrl(doc.storage_path, 300, { download: doc.stored_name });
  if (error) throw dbError("gerar link do documento", error);
  return data.signedUrl;
}

/**
 * Bytes de um documento, com nova tentativa (24/11/2026, CCA: "tenho que tentar
 * 4 vezes até baixar"). Uma falha passageira do armazenamento — rede, 502/503
 * no gateway — derrubava o download de primeira. Cada tentativa assina de novo
 * (o link pode ter vencido) e espera um pouco mais antes da próxima. 4xx que não
 * seja 408/429 é definitivo (arquivo ausente ou fora do acesso): não repete.
 */
export async function baixarBytesDoDocumento(
  doc: Pick<DealDocumentRecord, "storage_path" | "stored_name">,
  { tentativas = 3, espera = 600 }: { tentativas?: number; espera?: number } = {},
): Promise<Blob> {
  let ultimo: unknown;
  for (let vez = 1; vez <= tentativas; vez++) {
    try {
      const resposta = await fetch(await signedDocumentUrl(doc));
      if (resposta.ok) return await resposta.blob();
      ultimo = new Error(`O armazenamento respondeu ${resposta.status}.`);
      const definitivo = resposta.status >= 400 && resposta.status < 500
        && resposta.status !== 408 && resposta.status !== 429;
      if (definitivo) break;
    } catch (erro) {
      ultimo = erro;
    }
    if (vez < tentativas) await new Promise((ok) => setTimeout(ok, espera * vez));
  }
  throw ultimo instanceof Error ? ultimo : new Error("Não foi possível baixar o documento.");
}

/**
 * Vários documentos, poucos de cada vez. Pedir todos juntos (o "Baixar todos"
 * e o "Tudo em PDF" faziam isso) abre dezenas de conexões no mesmo instante e
 * é justamente o que faz o armazenamento falhar. Devolve na ordem da entrada;
 * quem falhou depois das tentativas vem como `null`.
 */
export async function baixarVariosDocumentos<T extends Pick<DealDocumentRecord, "storage_path" | "stored_name">>(
  docs: T[],
  { simultaneos = 3, ...opcoes }: { simultaneos?: number; tentativas?: number; espera?: number } = {},
): Promise<(Blob | null)[]> {
  const resultado: (Blob | null)[] = new Array(docs.length).fill(null);
  let proximo = 0;
  const trabalhador = async () => {
    while (proximo < docs.length) {
      const i = proximo++;
      try {
        resultado[i] = await baixarBytesDoDocumento(docs[i], opcoes);
      } catch {
        resultado[i] = null;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(simultaneos, docs.length) }, trabalhador));
  return resultado;
}

/** URL assinada curta, sem `download`, para renderização dentro do popup. */
export async function signedDocumentPreviewUrl(
  doc: Pick<DealDocumentRecord, "storage_path">,
): Promise<string> {
  const { data, error } = await supabase.storage
    .from(DEAL_DOCUMENTS_BUCKET)
    .createSignedUrl(doc.storage_path, 300);
  if (error) throw dbError("gerar visualização do documento", error);
  return data.signedUrl;
}

/**
 * Quais desses caminhos NÃO têm arquivo legível no bucket.
 *
 * A linha em `deal_documents` e o objeto no Storage são duas gravações
 * separadas, e nada no banco casa as duas: seed que registra sem subir, upload
 * cujo `remove` de rollback falhou, objeto apagado por fora. O resultado é
 * sempre o mesmo — a tela lista o documento, oferece "Baixar", e a assinatura
 * volta 400 depois do clique. Perguntar ao Storage ANTES é o que separa
 * "documento em falta" de "botão quebrado".
 *
 * `createSignedUrls` (plural) é a pergunta mais barata que existe para isso:
 * uma requisição para a lista inteira, com `error` por caminho, e passando pela
 * MESMA autorização (as policies de `storage.objects`) que o download vai
 * enfrentar — um `select` em `storage.objects` responderia por um caminho que a
 * pessoa não pode baixar. O Storage não distingue ausência de falta de acesso
 * ("Either the object does not exist or you do not have access to it"); a tela
 * também não pode fingir que distingue.
 *
 * Expiração curta de propósito: estes links são descartados, quem baixa assina
 * de novo no clique (senão o link venceria com o modal aberto).
 */
export async function missingStoragePaths(paths: string[]): Promise<Set<string>> {
  const unicos = [...new Set(paths)];
  if (unicos.length === 0) return new Set();
  const { data, error } = await supabase.storage
    .from(DEAL_DOCUMENTS_BUCKET)
    .createSignedUrls(unicos, 60);
  if (error) throw dbError("conferir arquivos do dossiê", error);
  const ausentes = new Set<string>();
  for (const linha of data ?? []) {
    if (linha.path && (linha.error || !linha.signedUrl)) ausentes.add(linha.path);
  }
  return ausentes;
}

/**
 * Apaga o registro e o arquivo.
 *
 * A linha é a fonte de verdade. Se o `delete` casar 0 linhas por RLS o
 * PostgREST devolve 204 **sem erro**, e um toast de sucesso ali seria mentira:
 * por isso o `select()`, que só devolve linha quando o banco realmente apagou.
 *
 * **A ordem depende do caminho.** A policy `deal_documents_storage` autoriza a
 * remoção do objeto por dois ramos: o prefixo `<deal_id>/…` (`deal_id_of_object`)
 * ou a existência da linha em `deal_documents`. Documento gravado fora desse
 * padrão — os 75 da homologação estão em `demo-showcase/…` e `seed/deals/…`, e
 * o anexo promovido do lead mora sob `<lead_id>/…` — só tem o segundo ramo: com
 * a linha já apagada, nenhum ramo casa, o `remove` volta recusado e o binário do
 * cliente fica no bucket para sempre. Nesses casos o arquivo sai primeiro,
 * enquanto a linha ainda o autoriza.
 *
 * A troca de ordem tem um risco declarado: se o arquivo sair e o `delete` da
 * linha for recusado, sobra registro sem arquivo. É por isso que a recusa deixou
 * de ser genérica — a frase abaixo diz exatamente o que ficou para trás, em vez
 * de o operador descobrir num "Baixar" que não baixa.
 */
export async function deleteDealDocument(
  doc: Pick<DealDocumentRecord, "id" | "storage_path" | "deal_id">,
): Promise<void> {
  const dentroDaPasta = doc.storage_path.startsWith(`${doc.deal_id}/`);
  let arquivoRemovido = false;

  if (!dentroDaPasta) {
    const { error: removeAntes } = await supabase.storage
      .from(DEAL_DOCUMENTS_BUCKET).remove([doc.storage_path]);
    if (removeAntes) {
      console.warn("[documents] arquivo fora do padrão não pôde ser removido:", removeAntes.message);
    } else {
      arquivoRemovido = true;
    }
  }

  const { data, error } = await supabase
    .from("deal_documents").delete().eq("id", doc.id).select("id");
  if (error) throw dbError("excluir documento", error);
  if (!data || data.length === 0) {
    // `P0001` porque a frase é para o operador LER: `describeError` só preserva
    // a mensagem própria nesse código — um `new Error` puro não tem `code` e
    // caía no fallback genérico da tela ("O documento continua no dossiê"),
    // deixando recusa de RLS e queda de rede com a mesma cara.
    throw dbError("excluir documento", {
      code: "P0001",
      message: arquivoRemovido
        ? "O banco recusou a exclusão do registro, e o arquivo já havia saído do armazenamento: peça ao CCA para remover a linha deste documento."
        : "O banco recusou a exclusão: você não tem acesso a este negócio.",
    });
  }

  if (arquivoRemovido) return;

  const { error: removeError } = await supabase.storage
    .from(DEAL_DOCUMENTS_BUCKET).remove([doc.storage_path]);
  // Arquivo que sobrou no bucket não aparece em tela nenhuma (a listagem sai de
  // `deal_documents`), então não vale desfazer a exclusão por causa dele — mas
  // engolir calado esconderia uma policy quebrada.
  if (removeError) {
    console.warn("[documents] registro apagado, arquivo permaneceu no bucket:", removeError.message);
  }
}

/**
 * Quem pode ANEXAR — perguntado ao banco, não deduzido na tela.
 *
 * `deal_documents_insert` cobra `can_edit_deal(deal_id)`, que é
 * `has_permission('cca.review')` **ou** participar do rateio **ou** gerenciar
 * alguém do rateio. Reimplementar isso no cliente exigiria copiar
 * `manages_profile` — e a cópia erraria justamente no gerente de equipe. Quem
 * só enxerga o negócio (o sócio cai em `can_read_all`) via nove botões
 * "Anexar": o arquivo subia, o insert era barrado e a tela dizia "Falha no
 * envio" depois do upload inteiro.
 */
export async function canEditDeal(dealId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc("can_edit_deal", { p_deal_id: dealId });
  if (error) throw dbError("can_edit_deal", error);
  return data === true;
}

/** Quantos gerentes estão no rateio. `submit_deal_for_manager_review` recusa o
 *  envio sem nenhum (0028:404) — a tela precisa saber ANTES de habilitar o
 *  botão, senão o corretor recebe a mensagem crua do banco em toast. */
export async function countDealManagers(dealId: string): Promise<number> {
  const { count, error } = await supabase
    .from("deal_participants")
    .select("profile_id", { count: "exact", head: true })
    .eq("deal_id", dealId)
    .eq("role", "manager");
  if (error) throw dbError("deal_participants", error);
  return count ?? 0;
}

/** Tipos exigidos que ainda não têm documento vigente. Alimenta o aviso antes
 *  de `submit_deal_for_manager_review`; a conversão do lead não exige anexo. */
export function missingRequiredTypes(
  types: DocumentTypeRecord[],
  documents: DealDocumentRecord[],
): DocumentTypeRecord[] {
  const present = new Set(
    documents.filter((d) => d.superseded_at === null).map((d) => d.document_type_id),
  );
  return types.filter((t) => t.required_for_conversion && !present.has(t.id));
}

/**
 * Por que o dossiê ainda NÃO pode ir ao gerente — `null` quando pode.
 *
 * Uma regra só, na ordem em que o banco recusa: `submit_deal_for_manager_review`
 * exige construtora (0047) e ao menos um gerente no rateio (0028:404), e os
 * obrigatórios travam o resto. O botão fica desabilitado exatamente quando há
 * motivo, e o motivo é a frase que aparece ao lado dele.
 *
 * O primeiro caso é novo e não é hipotético: o catálogo pode ser desligado
 * inteiro em Esteira CCA → Tipos de documento, `listDocumentTypes` filtra
 * `active`, e aí `missingRequiredTypes` devolve `[]` — a tela dizia "Dossiê
 * pronto para o gerente conferir" sobre um negócio sem um único anexo.
 */
export function submitBlockReason(input: {
  types: DocumentTypeRecord[];
  documents: DealDocumentRecord[];
  hasDeveloper: boolean;
  managerCount: number;
  /** Administrador e sócio enviam direto à CCA, sem gerente vinculado (0374). */
  semGerente?: boolean;
  /** Mês-base congelado (`YYYY-MM`), quando houver. */
  closedMonth?: string | null;
  /** Mês-base cujo fechamento não pôde ser confirmado (`YYYY-MM`): a consulta de
   *  `closed_months` falhou ou ainda não voltou. A trava fecha do mesmo jeito —
   *  o que muda é a frase, que não pode afirmar o que ninguém confirmou. */
  unconfirmedMonth?: string | null;
}): string | null {
  // Primeiro porque é a recusa mais dura e vale para os TRÊS botões que gravam
  // em `deals`: enviar ao gerente, devolver ao corretor e aprovar para o CCA.
  // `deals_guard_closed_month` recusa a transação inteira em mês fechado.
  if (input.closedMonth) {
    return `Mês ${input.closedMonth} fechado: o banco recusa gravação neste negócio até um administrador reabrir o período.`;
  }
  if (input.unconfirmedMonth) {
    return `Não consegui confirmar se o mês ${input.unconfirmedMonth} está fechado: a gravação fica bloqueada até a página recarregar.`;
  }
  if (input.types.length === 0) {
    return "Nenhum tipo de documento está ativo: peça ao CCA para religar o catálogo antes de enviar.";
  }
  if (!input.hasDeveloper) {
    return "Escolha a construtora no Cadastro e confirme as alterações antes de enviar.";
  }
  if (input.managerCount === 0 && !input.semGerente) {
    return "Vincule ao menos um gerente ao negócio no Cadastro: é quem confere o dossiê.";
  }
  const faltam = missingRequiredTypes(input.types, input.documents);
  // Diz QUAL falta (10/10/2026): "Anexe os 1 tipo(s)" fazia o gerente achar
  // que o botão estava quebrado, sem saber o que anexar.
  return faltam.length > 0
    ? `Falta anexar ${faltam.map((tipo) => tipo.label).join(", ")} (aba Anexos) antes de enviar.`
    : null;
}

/**
 * Por que o 2º envio (análise p/ virar negócio) ainda não vale — `null` quando
 * vale. A mesma cláusula de `submit_deal_for_manager_review` (0150): crédito
 * aprovado na CCA, ou caso devolvido em pendência depois de um 2º envio.
 */
export function virarBlockReason(
  caseStatus: string | null | undefined,
  reviewEsteira: ReviewEsteira | null | undefined,
  /** Status 2 em PENDENTE P/ VIRAR NEGÓCIO: a CCA devolveu o 2º envio pedindo documento. */
  pendenteParaVirar = false,
): string | null {
  if (
    caseStatus === "approved"
    || (caseStatus === "pending_documents" && reviewEsteira === "virar")
    || pendenteParaVirar
  ) {
    return null;
  }
  // Permite reenvio para "virar negócio" quando o dossiê foi devolvido pela CCA
  // após um primeiro envio na esteira ágil (motivo: "esteira errada", etc.).
  // Só DEVOLVIDO (`pending_documents`): dossiê nunca enviado, ou ainda em
  // análise, segue travado (#176 liberava qualquer esteira ágil).
  if (caseStatus === "pending_documents" && reviewEsteira === "agil") {
    return null;
  }
  return "A análise p/ virar negócio é o 2º envio: libera quando o crédito estiver aprovado na CCA.";
}

/** Envia o dossiê ao gerente com a mensagem (obrigatória: vira comentário e
 *  vai no aviso) pela esteira escolhida. */
export async function submitDealForManagerReview(
  dealId: string,
  message: string,
  esteira: ReviewEsteira = "agil",
): Promise<void> {
  const { error } = await supabase.rpc("submit_deal_for_manager_review", {
    p_deal_id: dealId,
    p_message: message.trim(),
    p_esteira: esteira,
  });
  if (error) throw dbError("submit_deal_for_manager_review", error);
}

/** CCA leva o aprovado direto para "Análise p/ virar negócio", sem a
 *  conferência do gerente (0358). */
export async function ccaEnviarParaVirarNegocio(dealId: string, message: string): Promise<void> {
  // Ainda fora do `types.ts` gerado: tipagem local, como em `dealStatuses.ts`.
  const rpc = supabase as unknown as {
    rpc(nome: "cca_enviar_para_virar_negocio", args: { p_deal_id: string; p_message: string }):
      PromiseLike<{ error: { message?: string; code?: string } | null }>;
  };
  const { error } = await rpc.rpc("cca_enviar_para_virar_negocio", {
    p_deal_id: dealId,
    p_message: message.trim(),
  });
  if (error) throw dbError("cca_enviar_para_virar_negocio", error);
}

/** Aprova e segue ao CCA (mensagem opcional, registrada no negócio), ou
 *  devolve ao corretor com motivo obrigatório. */
export async function reviewDealDocuments(input: {
  dealId: string;
  approve: boolean;
  reason?: string;
}): Promise<void> {
  const { error } = await supabase.rpc("review_deal_documents", {
    p_deal_id: input.dealId,
    p_approve: input.approve,
    p_reason: input.reason || undefined,
  });
  if (error) throw dbError("review_deal_documents", error);
}

/** Construtora do negócio, no que decide o "Enviar à construtora" do gerente:
 *  o botão só existe no fluxo externo, e sem e-mail nada sai pelo sistema. */
export type DealDeveloper = { name: string; flow: "internal" | "external"; hasEmail: boolean };

export async function getDealDeveloper(dealId: string): Promise<DealDeveloper | null> {
  const { data, error } = await supabase
    .from("deals")
    .select("developers(name,flow,submission_email)")
    .eq("id", dealId)
    .maybeSingle();
  if (error) throw dbError("deals", error);
  const dev = data?.developers as
    | { name: string; flow: DealDeveloper["flow"]; submission_email: string | null }
    | null
    | undefined;
  return dev ? { name: dev.name, flow: dev.flow, hasEmail: Boolean(dev.submission_email) } : null;
}

/** Motivo do "Enviar à construtora" desabilitado: externa sem e-mail (0154). */
export const DEVELOPER_WITHOUT_EMAIL =
  "Construtora sem e-mail cadastrado. Cadastre em Construtoras para enviar pelo sistema.";

// ── Catálogo de tipos de documento ───────────────────────────────────────────

export type DocumentTypeAdminRecord = DocumentTypeRecord & { active: boolean };

/** Inclui os inativos: a tela do catálogo precisa reativar o que foi desligado. */
export async function listDocumentTypesForAdmin(): Promise<DocumentTypeAdminRecord[]> {
  const { data, error } = await supabase
    .from("document_types")
    .select("id,code,label,category,required_for_conversion,allows_multiple,naming_pattern,sort_order,active")
    .order("sort_order");
  if (error) throw dbError("document_types", error);
  return (data ?? []) as DocumentTypeAdminRecord[];
}

export type DocumentTypePatch = Partial<
  Pick<
    DocumentTypeAdminRecord,
    "label" | "required_for_conversion" | "allows_multiple" | "naming_pattern" | "active"
  >
>;

/**
 * Grava a mudança do catálogo e confere o retorno.
 *
 * `document_types_write` é `is_admin()` (admin e sócio) desde a 0151 — o mesmo
 * `isAdmin` que mostra o botão na tela. Para quem não é o update casa 0 linhas
 * e volta 204 sem erro: sem o `select()` a tela diria "salvo" para quem o banco
 * recusou.
 */
export async function updateDocumentType(id: string, patch: DocumentTypePatch): Promise<void> {
  const { data, error } = await supabase
    .from("document_types").update(patch).eq("id", id).select("id");
  if (error) throw dbError("document_types", error);
  if (!data || data.length === 0) {
    // Mesmo motivo de `deleteDealDocument`: sem `code` a frase não chega ao
    // toast, e "O catálogo continua como estava" não distingue falta de
    // permissão de falha de rede.
    throw dbError("document_types", {
      code: "P0001",
      message:
        "O banco recusou a alteração: só admin e sócio editam o catálogo de documentos.",
    });
  }
}

/** Um envio ao gerente já feito (evento `esteira_sent`, 0150). */
export type EnvioDaEsteira = { esteira: ReviewEsteira; em: string; por: string | null };

/**
 * Os envios do negócio, do mais antigo ao mais novo. A aba Negócio mostra
 * quantas vezes o dossiê já foi para a Esteira Ágil (10/10/2026: "assim ele vê
 * quantas vezes está enviando").
 */
export async function listEnviosDaEsteira(dealId: string): Promise<EnvioDaEsteira[]> {
  const { data, error } = await supabase
    .from("deal_history")
    .select("detail, created_at, actor_id")
    .eq("deal_id", dealId)
    .eq("kind", "esteira_sent")
    .order("created_at", { ascending: true });
  if (error) throw dbError("deal_history", error);
  return enviosDoHistorico(data ?? []);
}

/** Puro: linha do histórico → envio; esteira desconhecida fica de fora. */
export function enviosDoHistorico(
  linhas: { detail: unknown; created_at: string; actor_id: string | null }[],
): EnvioDaEsteira[] {
  return linhas.flatMap((linha) => {
    const detalhe = linha.detail;
    const esteira = detalhe && typeof detalhe === "object" && "esteira" in detalhe ? detalhe.esteira : null;
    return esteira === "agil" || esteira === "virar"
      ? [{ esteira, em: linha.created_at, por: linha.actor_id }]
      : [];
  });
}
