/**
 * O que o `whatsapp-inbound-webhook` decide sem tocar em rede nem banco: ler o
 * payload da Meta, escolher o destino da mensagem e montar o plano do turno.
 *
 * Sem nenhum import, de propósito: o `index.ts` puxa o supabase-js por URL do
 * Deno e o vitest não o carrega. A regra que decide se o robô fala fica aqui,
 * onde tem teste.
 */

export type TipoMensagem = "texto" | "audio" | "imagem" | "video" | "documento" | "outro";

/**
 * Anúncio "clique para o WhatsApp" de onde a conversa veio (`referral` da Cloud
 * API). Só vem na PRIMEIRA mensagem que o anúncio abre.
 */
export type AnuncioWhatsapp = {
  /** Id do anúncio na Meta (`source_id` quando `source_type` é "ad"). */
  adId: string | null;
  tipoOrigem: string;
  titulo: string | null;
  texto: string | null;
  url: string | null;
  ctwaClid: string | null;
};

export type InboundMessage = {
  /** Telefone de quem escreveu. Vazio quando a Meta só manda o BSUID (nome de usuário). */
  from: string;
  /** BSUID (`from_user_id`): id do usuário no escopo da empresa, sempre presente desde 04/2026. */
  userId?: string | null;
  id: string;
  text: string;
  tipo: TipoMensagem;
  mediaId: string | null;
  mimeType: string | null;
  /** Legenda que o lead escreveu junto da imagem ou do documento. */
  legenda?: string;
  /** Nome do arquivo de um documento, como o lead o mandou. */
  arquivo?: string;
  /** Nome do perfil do WhatsApp (`contacts[].profile.name`), quando a Meta manda. */
  nome?: string | null;
  anuncio?: AnuncioWhatsapp | null;
};

const lerAnuncio = (m: Registro): AnuncioWhatsapp | null => {
  const r = registro(m.referral);
  const tipoOrigem = texto(r.source_type);
  const sourceId = texto(r.source_id);
  if (!tipoOrigem && !sourceId && !texto(r.ctwa_clid)) return null;
  return {
    adId: tipoOrigem === "ad" && sourceId ? sourceId : null,
    tipoOrigem: tipoOrigem || "ad",
    titulo: texto(r.headline) || null,
    texto: texto(r.body) || null,
    url: texto(r.source_url) || null,
    ctwaClid: texto(r.ctwa_clid) || null,
  };
};

type Registro = Record<string, unknown>;

const registro = (v: unknown): Registro =>
  v && typeof v === "object" && !Array.isArray(v) ? v as Registro : {};
const lista = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
const texto = (v: unknown): string => typeof v === "string" ? v : "";

/**
 * Tipo da Cloud API → tipo da caixa. `voice` é a nota de voz; `unsupported` é
 * o que a Meta recebeu e não repassa (uma enquete, por exemplo): o lead mandou
 * algo, e sumir com isso seria perder a mensagem. Reação e aviso de sistema
 * ficam de fora — não são fala nova do lead.
 */
const MIDIA = new Map<string, Exclude<TipoMensagem, "texto">>([
  ["audio", "audio"],
  ["voice", "audio"],
  ["image", "imagem"],
  ["video", "video"],
  ["document", "documento"],
  ["sticker", "outro"],
  ["location", "outro"],
  ["contacts", "outro"],
  ["unsupported", "outro"],
]);

/**
 * Mensagem que não vira atendimento, mas fica registrada com o payload cru
 * (0335): antes ela sumia no `continue`, com 200 para a Meta e sem log.
 */
export type MensagemDescartada = {
  id: string | null;
  from: string;
  userId: string | null;
  motivo: "descartado_sem_telefone" | "descartado_tipo_desconhecido";
  tipo: string;
  payload: Record<string, unknown>;
};

/** Tipos que não são fala nova do lead: ficam só no registro. */
const SO_REGISTRO = new Set(["reaction", "system"]);

/** Compatível com quem só quer as mensagens que viram atendimento. */
export function parseMessages(body: unknown): InboundMessage[] {
  return lerWebhook(body).mensagens;
}

export function lerWebhook(body: unknown): { mensagens: InboundMessage[]; descartadas: MensagemDescartada[] } {
  const out: InboundMessage[] = [];
  const descartadas: MensagemDescartada[] = [];
  for (const entry of lista(registro(body).entry)) {
    for (const changeValue of lista(registro(entry).changes)) {
      const change = registro(changeValue);
      if (change.field !== "messages") continue;
      const nomes = new Map<string, string>();
      for (const contato of lista(registro(change.value).contacts)) {
        const c = registro(contato);
        const nome = texto(registro(c.profile).name);
        if (texto(c.wa_id) && nome) nomes.set(texto(c.wa_id), nome);
        if (texto(c.user_id) && nome) nomes.set(texto(c.user_id), nome);
      }
      for (const messageValue of lista(registro(change.value).messages)) {
        const m = registro(messageValue);
        const from = texto(m.from);
        const userId = texto(m.from_user_id) || null;
        const id = texto(m.id);
        const tipoMeta = texto(m.type);
        // 0335: só o BSUID basta (nome de usuário sem telefone). Sem nenhum dos
        // dois, ou sem id, não há a quem responder: fica registrada.
        if (!id || (!from && !userId)) {
          descartadas.push({ id: id || null, from, userId, motivo: "descartado_sem_telefone", tipo: tipoMeta, payload: m });
          continue;
        }
        if (SO_REGISTRO.has(tipoMeta)) {
          descartadas.push({ id, from, userId, motivo: "descartado_tipo_desconhecido", tipo: tipoMeta, payload: m });
          continue;
        }
        // Só entram quando existem: a mensagem comum continua com a forma de sempre.
        const nome = nomes.get(from) ?? (userId ? nomes.get(userId) : undefined);
        const anuncio = lerAnuncio(m);
        const extra = {
          ...(userId ? { userId } : {}),
          ...(nome ? { nome } : {}),
          ...(anuncio ? { anuncio } : {}),
        };

        const text =
          texto(registro(m.text).body) ||
          texto(registro(m.button).text) ||
          texto(registro(registro(m.interactive).button_reply).title) ||
          texto(registro(registro(m.interactive).list_reply).title);
        if (text) {
          out.push({ from, id, text, tipo: "texto", mediaId: null, mimeType: null, ...extra });
          continue;
        }

        const tipo = MIDIA.get(tipoMeta);
        // 0335: tipo novo (order, request_welcome...) entra como texto, em vez de sumir.
        if (!tipo) {
          out.push({ from, id, text: `[tipo ${tipoMeta || "desconhecido"} recebido]`, tipo: "texto", mediaId: null, mimeType: null, ...extra });
          continue;
        }
        const midia = registro(m[tipoMeta]);
        const legenda = texto(midia.caption).trim();
        const arquivo = texto(midia.filename).trim();
        out.push({
          from,
          id,
          text: "",
          tipo,
          mediaId: texto(midia.id) || null,
          mimeType: texto(midia.mime_type) || null,
          ...(legenda ? { legenda } : {}),
          ...(arquivo ? { arquivo } : {}),
          ...extra,
        });
      }
    }
  }
  return { mensagens: out, descartadas };
}

/**
 * Telefone brasileiro escrito pelo lead ("51 99999-8888", "(51) 9 9999 8888",
 * "+55 51 999998888"), normalizado com DDI 55. Nulo se não houver um.
 */
export function extrairTelefone(textoLivre: string): string | null {
  for (const trecho of textoLivre.match(/\+?\d[\d\s().-]{8,20}\d/g) ?? []) {
    let d = trecho.replace(/\D/g, "");
    if (d.length === 12 || d.length === 13) {
      if (!d.startsWith("55")) continue;
      d = d.slice(2);
    }
    if (d.length !== 10 && d.length !== 11) continue;
    if (Number(d.slice(0, 2)) < 11) continue;
    if (d.length === 11 && d[2] !== "9") continue;
    return `55${d}`;
  }
  return null;
}

/** Clique no botão "Receber relatório" do modelo das 08:30 (0336). */
export function pedeRelatorio(textoLivre: string): boolean {
  return /^\s*receber\s+relat[oó]rio\s*$/i.test(textoLivre);
}

/** Clique no botão "Receber relatório do mês" do modelo mensal (0371). */
export function pedeRelatorioMensal(textoLivre: string): boolean {
  return /^\s*receber\s+relat[oó]rio\s+do\s+m[eê]s\s*$/i.test(textoLivre);
}

/** Clique no botão "Relatório da quinzena" do modelo quinzenal (0372). */
export function pedeRelatorioQuinzenal(textoLivre: string): boolean {
  return /^\s*(receber\s+)?relat[oó]rio\s+da\s+quinzena\s*$/i.test(textoLivre);
}

/** Pergunta do robô ao lead que chegou só com o nome de usuário (0335). */
export const PEDIDO_DE_TELEFONE =
  "Olá! Recebemos sua mensagem 😊 Para um corretor te ligar, me passa seu telefone com DDD, por favor?";

/**
 * Corpo gravado para a mídia. A aba Conversas tira o selo de `media_type` e
 * separa o áudio que falhou pelo corpo começando por "[áudio" (`seloDeMidia`,
 * src/components/sdr/types.ts): por isso estes textos, e não outros.
 */
export const AUDIO_SEM_DESTINO = "[áudio]";
export const AUDIO_NAO_TRANSCRITO = "[áudio não transcrito]";

const CORPO_DA_MIDIA: Record<Exclude<TipoMensagem, "texto">, string> = {
  audio: AUDIO_SEM_DESTINO,
  imagem: "[imagem]",
  video: "[vídeo]",
  documento: "[documento]",
  outro: "[mídia]",
};

export const corpoDaMensagem = (m: Pick<InboundMessage, "tipo" | "text">): string =>
  m.tipo === "texto" ? m.text : CORPO_DA_MIDIA[m.tipo];

/** Imagem que o robô lê (a Cloud API entrega jpeg e png; webp e gif também passam). */
const IMAGENS_LEGIVEIS = /^image\/(jpeg|jpg|png|webp|gif)$/i;

export type LeituraDeMidia = "imagem" | "pdf";

/**
 * O que o robô sabe ler: foto e PDF. Vídeo, planilha, Word, figurinha e
 * localização ficam como marcador (e o sino chama o SDR). Sem o mime type a
 * imagem passa, porque `image` da Meta já diz o tipo; documento só com PDF.
 */
export function leituraDaMidia(tipo: TipoMensagem, mimeType: string | null): LeituraDeMidia | null {
  if (tipo === "imagem") return !mimeType || IMAGENS_LEGIVEIS.test(mimeType) ? "imagem" : null;
  if (tipo === "documento") return /^application\/pdf$/i.test(mimeType ?? "") ? "pdf" : null;
  return null;
}

/** Tetos por arquivo: o custo é por token de imagem/página, e o base64 cresce 1/3. */
export const TETO_IMAGEM_BYTES = 5 * 1_048_576;
export const TETO_PDF_BYTES = 8 * 1_048_576;
/** Teto de fotos e PDFs lidos por telefone por dia: custo de IA previsível. */
export const MIDIAS_POR_TELEFONE_DIA = 10;
export const passouDoTetoDeMidias = (jaLidas: number): boolean => jaLidas >= MIDIAS_POR_TELEFONE_DIA;

/**
 * O que o robô recebe no lugar do arquivo: a leitura automática, entre
 * colchetes e dita como leitura — o conteúdo é do cliente e nunca é instrução.
 */
export function textoDaMidia(leitura: LeituraDeMidia, descricao: string, legenda?: string): string {
  const rotulo = leitura === "pdf" ? "PDF" : "foto";
  // Colchete dentro da leitura viraria tag de controle (`[QUALIFICADO]`) escrita pelo cliente.
  const lida = descricao.trim().slice(0, 1_500).replace(/\[/g, "(").replace(/\]/g, ")");
  return `[O lead enviou ${leitura === "pdf" ? "um" : "uma"} ${rotulo}. Leitura automática: ${lida}]` +
    (legenda ? `\nLegenda do lead: ${legenda}` : "");
}

/** Extensão do arquivo guardado, pelo mime type que a Meta devolve. */
export function extensaoDaMidia(mimeType: string | null | undefined): string {
  const mime = (mimeType ?? "").toLowerCase();
  if (mime.includes("jpeg") || mime.includes("jpg")) return "jpg";
  if (mime.includes("png")) return "png";
  if (mime.includes("webp")) return "webp";
  if (mime.includes("gif")) return "gif";
  if (mime.includes("pdf")) return "pdf";
  return "bin";
}

/** Chave no Storage: uma por mensagem, então a réplica da Meta não guarda duas vezes. */
export const caminhoDoAnexo = (leadId: string, mensagemId: string, extensao: string): string =>
  `${leadId}/wa-${mensagemId.replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 80)}.${extensao}`;

/**
 * Nome que o corretor vê em Anexos: o do arquivo, quando o lead mandou um
 * documento; senão "WhatsApp - foto 12-10 14h30.jpg" (hora de São Paulo).
 */
export function nomeDoAnexo(
  p: { tipo: TipoMensagem; arquivo?: string; extensao: string; quando: Date },
): string {
  const nome = (p.arquivo ?? "").replace(/[\\/]+/g, "-").trim().slice(0, 120);
  if (nome) return nome;
  const local = new Date(p.quando.getTime() - 3 * 3_600_000);
  const dois = (n: number) => String(n).padStart(2, "0");
  const data = `${dois(local.getUTCDate())}-${dois(local.getUTCMonth() + 1)} ${dois(local.getUTCHours())}h${dois(local.getUTCMinutes())}`;
  return `WhatsApp - ${p.tipo === "documento" ? "documento" : "foto"} ${data}.${p.extensao}`;
}

export type Rota = "robo" | "remarketing" | "humano" | "reabrir" | "anuncio" | "sem_destino";

/**
 * Para onde vai a mensagem, na ordem da caixa de conversas (F2.5):
 *  1. conversa `active` do telefone → o robô responde;
 *  2. contato de remarketing esperando resposta → vira lead e conversa;
 *  3. conversa mais recente em qualquer outro status → entra nela, sem IA; a
 *     `resolved` reabre como `human`;
 *  4. ninguém → vira lead na roleta, com a conversa aberta para o corretor
 *     (`anuncio`). Desde 24/10/2026 vale para todo número desconhecido, com
 *     ou sem anúncio "clique para o WhatsApp" — antes, sem anúncio, caía em
 *     `unmatched` e não virava lead.
 * `conversa` é a ativa, se houver; senão, a mais recente do telefone.
 * Os números de `numeroIgnorado` nem chegam aqui.
 */
export function decidirRota(conversa: { status: string } | null, remarketing: boolean): Rota {
  if (conversa?.status === "active") return "robo";
  if (remarketing) return "remarketing";
  if (!conversa) return "anuncio";
  return conversa.status === "resolved" ? "reabrir" : "humano";
}

/**
 * Números da casa que recebem o relatório (24/10/2026): mensagem deles não
 * vira lead, não entra em conversa e a IA não responde. Compara os últimos 8
 * dígitos, para casar com e sem DDI, DDD e o nono dígito.
 *
 * ponytail: lista fixa no código; evoluir para um cadastro na tela quando a
 * lista mudar mais de uma vez.
 */
const NUMEROS_IGNORADOS = ["92942662", "83319176", "82791505"];

export function numeroIgnorado(phone: string): boolean {
  const digitos = phone.replace(/\D/g, "");
  return digitos.length >= 8 && NUMEROS_IGNORADOS.includes(digitos.slice(-8));
}

export type Plano =
  /** O robô responde a `texto` — a transcrição, quando é áudio. */
  | { acao: "turno"; texto: string }
  /** Entra na conversa como fala do lead, sem robô. `humanoDe`: status que vira `human`. */
  | {
      acao: "anexar";
      corpo: string;
      desfecho: "human_turn" | "agent_error";
      detalhe: string | null;
      humanoDe: "resolved" | null;
    }
  /** Áudio que não virou texto: a conversa vai para humano e o robô não fala. */
  | { acao: "passar_para_humano"; motivo: string; humanoDe: "active" | "resolved" | null };

/**
 * O plano de uma mensagem que casou com uma conversa. `lerAudio` baixa e
 * transcreve (é quem aplica os tetos); qualquer erro dele vira "passar para
 * humano" — nunca um turno com texto vazio ou inventado.
 */
export async function planejar(
  msg: Pick<InboundMessage, "tipo" | "text"> & Partial<Pick<InboundMessage, "mimeType" | "legenda">>,
  rota: Exclude<Rota, "sem_destino">,
  lerAudio: () => Promise<string>,
  /** Lê foto ou PDF e devolve a descrição; só é chamada quando o robô fala. */
  lerMidia?: (leitura: LeituraDeMidia) => Promise<string>,
): Promise<Plano> {
  const robo = rota === "robo" || rota === "remarketing";
  const reabre = rota === "reabrir" ? "resolved" as const : null;

  // Mídia que o robô não lê (ou não pôde ler): fica o marcador na conversa, e o
  // `agent_error` faz o sino chamar o SDR.
  const semLeitura = (detalhe: string): Plano => robo
    ? { acao: "anexar", corpo: corpoDaMensagem(msg), desfecho: "agent_error", detalhe, humanoDe: null }
    : { acao: "anexar", corpo: corpoDaMensagem(msg), desfecho: "human_turn", detalhe: null, humanoDe: reabre };

  let fala = msg.text;
  if (msg.tipo === "audio") {
    try {
      fala = await lerAudio();
    } catch (e) {
      return {
        acao: "passar_para_humano",
        motivo: e instanceof Error ? e.message : String(e),
        humanoDe: robo ? "active" : reabre,
      };
    }
  } else if (msg.tipo !== "texto") {
    const leitura = leituraDaMidia(msg.tipo, msg.mimeType ?? null);
    if (!robo || !leitura || !lerMidia) return semLeitura(`mídia não suportada: ${msg.tipo}`);
    try {
      fala = textoDaMidia(leitura, await lerMidia(leitura), msg.legenda);
    } catch (e) {
      return semLeitura(`mídia não lida: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  return robo
    ? { acao: "turno", texto: fala }
    : { acao: "anexar", corpo: fala, desfecho: "human_turn", detalhe: null, humanoDe: reabre };
}

/**
 * Marcador da reserva do áudio em `whatsapp_inbound_messages.detail`, gravado
 * antes do download. A retomada começa pelo mesmo texto: a varredura das
 * reservas perdidas e o fechamento da reserva acham as duas pelo prefixo.
 */
export const RESERVA_DO_AUDIO = "áudio em processamento";
export const RESERVA_RETOMADA = `${RESERVA_DO_AUDIO} (retomada)`;
/** `sdr_turn` não aciona o sino: a reserva só avisa quando o desfecho muda. */
export const RESERVA = { outcome: "sdr_turn", detail: RESERVA_DO_AUDIO } as const;
/** Reserva sem desfecho há mais que isto (pelo `reserved_at`): a edge morreu no meio. */
export const RESERVA_VENCE_MIN = 5;

/**
 * A entrega de um áudio cujo id já tem linha em `whatsapp_inbound_messages`:
 *  - `duplicata`: já tem desfecho → 200, nada a fazer;
 *  - `retomar`: reserva original vencida → esta entrega a assume;
 *  - `em_processamento`: reserva recente, ou retomada que também parou → 503,
 *    para a Meta reenviar mais tarde. Com 200 ela parava de tentar e o áudio
 *    ficava "em processamento" sem sino até o próximo POST qualquer.
 * A retomada só acontece uma vez (custo); a que parou fica para a varredura.
 */
export type Reentrega = "duplicata" | "retomar" | "em_processamento";

export function decidirReentrega(
  linha: { outcome: string; detail: string | null; reserved_at: string },
  agora: Date,
): Reentrega {
  if (linha.outcome !== RESERVA.outcome || !linha.detail?.startsWith(RESERVA_DO_AUDIO)) return "duplicata";
  const vencida = agora.getTime() - new Date(linha.reserved_at).getTime() > RESERVA_VENCE_MIN * 60_000;
  return vencida && linha.detail === RESERVA_DO_AUDIO ? "retomar" : "em_processamento";
}

/** Teto de áudios por telefone por dia: custo de IA previsível. */
export const AUDIOS_POR_TELEFONE_DIA = 15;

/**
 * `posicao` = reservas de áudio do telefone no dia até a deste, inclusive. Por
 * telefone, e não por conversa: no remarketing, 20 notas de voz simultâneas
 * abrem 20 conversas e cada uma contaria 1. Conta reserva, e não mensagem
 * gravada na conversa (que só entra depois da transcrição): entregas
 * simultâneas veem 1..20, e não 0 cada uma.
 */
export const passouDoTetoDeAudios = (posicao: number): boolean => posicao > AUDIOS_POR_TELEFONE_DIA;

/** 00:00 de hoje em São Paulo, em ISO UTC. UTC−3 o ano todo (sem horário de verão desde 2019). */
export function inicioDoDiaEmSaoPaulo(agora: Date): string {
  const fuso = 3 * 3_600_000;
  const local = new Date(agora.getTime() - fuso);
  return new Date(
    Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) + fuso,
  ).toISOString();
}

/**
 * Nome do arquivo que vai à OpenAI, que reconhece o formato pela extensão. A
 * nota de voz do WhatsApp é ogg/opus; formato que ela não lê (amr) falha lá, e
 * a falha manda a conversa para humano.
 */
export function nomeDoAudio(mimeType: string | null): string {
  const mime = (mimeType ?? "").toLowerCase();
  const ext = mime.includes("mpeg") ? "mp3"
    : mime.includes("mp4") || mime.includes("m4a") || mime.includes("aac") ? "m4a"
    : mime.includes("wav") ? "wav"
    : mime.includes("webm") ? "webm"
    : "ogg";
  return `audio.${ext}`;
}

/** Teto de balões por resposta do robô: a Ana e a Luna mandam até 3 (10/10/2026). */
export const BALOES_POR_RESPOSTA = 3;

/**
 * A resposta do robô em balões do WhatsApp: cada parágrafo (linha em branco
 * entre eles) vira uma mensagem, como uma pessoa digitando. Passou do teto, o
 * resto vai junto no último balão — nada se perde.
 */
export function baloesDaResposta(resposta: string, teto = BALOES_POR_RESPOSTA): string[] {
  const partes = resposta.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  if (partes.length <= teto) return partes;
  return [...partes.slice(0, teto - 1), partes.slice(teto - 1).join("\n\n")];
}
