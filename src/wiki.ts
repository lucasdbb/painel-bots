// Wiki das conversas (aba WIKI). O conteúdo NUNCA vem do git: chega pronto por POST /ingest/wiki (Bearer
// PAINEL_TOKEN), é validado aqui e gravado em DATA_DIR/wiki.json (volume). Sem volume, fica só em memória.
// A aba lê por GET /api/wiki (mesmo login do painel). Só passam os campos listados; o resto é descartado.
import { promises as fs } from "node:fs";
import path from "node:path";

export const WIKI_BODY_LIMIT = 2 * 1024 * 1024;
export const WIKI_STATUS = ["Aguardando decisão", "Pendente", "Em andamento", "Concluído", "Referência"] as const;
export type WikiStatus = (typeof WIKI_STATUS)[number];

export interface WikiConversa {
  bot: string;
  /** Só grokbot://app/v1/agent?id=<uuid> (abre o chat do bot). */
  link: string;
  /** "AAAA-MM-DD HH:MM" no horário de Recife. */
  data: string;
  trecho: string;
}
export interface WikiVerbete {
  id: string;
  area: string;
  titulo: string;
  resumo: string;
  status: WikiStatus;
  atualizado: string;
  bots: string[];
  total_conversas: number;
  conversas: WikiConversa[];
}
export interface WikiPayload {
  gerado_em: string;
  verbetes: WikiVerbete[];
}

export class WikiError extends Error {}

const LINK = /^grokbot:\/\/app\/v1\/agent\?id=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DATA = /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/;

function str(v: unknown, campo: string, max: number): string {
  if (typeof v !== "string" || !v.trim()) throw new WikiError(`${campo} inválido`);
  return v.trim().slice(0, max);
}

/** Valida e normaliza o JSON da wiki. Lança WikiError com mensagem curta (sem ecoar conteúdo). */
export function parseWiki(raw: unknown): WikiPayload {
  if (!raw || typeof raw !== "object") throw new WikiError("corpo deve ser um objeto");
  const o = raw as Record<string, unknown>;
  const gerado = str(o.gerado_em, "gerado_em", 40);
  if (Number.isNaN(Date.parse(gerado))) throw new WikiError("gerado_em inválido");
  if (!Array.isArray(o.verbetes) || o.verbetes.length > 500) throw new WikiError("verbetes inválido");
  const ids = new Set<string>();
  const verbetes = o.verbetes.map((v, i): WikiVerbete => {
    if (!v || typeof v !== "object") throw new WikiError(`verbete ${i} inválido`);
    const x = v as Record<string, unknown>;
    const id = str(x.id, "id", 60);
    if (ids.has(id)) throw new WikiError(`id repetido: verbete ${i}`);
    ids.add(id);
    const status = x.status as WikiStatus;
    if (!WIKI_STATUS.includes(status)) throw new WikiError(`status inválido no verbete ${i}`);
    const atualizado = str(x.atualizado, "atualizado", 16);
    if (!DATA.test(atualizado)) throw new WikiError(`atualizado inválido no verbete ${i}`);
    if (!Array.isArray(x.conversas) || x.conversas.length > 50) throw new WikiError(`conversas inválido no verbete ${i}`);
    const conversas = x.conversas.map((c): WikiConversa => {
      const y = (c ?? {}) as Record<string, unknown>;
      const link = str(y.link, "link", 80);
      if (!LINK.test(link)) throw new WikiError(`link inválido no verbete ${i}`);
      const data = str(y.data, "data", 16);
      if (!DATA.test(data)) throw new WikiError(`data inválida no verbete ${i}`);
      return { bot: str(y.bot, "bot", 80), link, data, trecho: str(y.trecho, "trecho", 240) };
    });
    const bots = Array.isArray(x.bots) ? x.bots.filter((b): b is string => typeof b === "string").map((b) => b.slice(0, 80)).slice(0, 60) : [];
    const total = Number.isInteger(x.total_conversas) && (x.total_conversas as number) >= conversas.length ? (x.total_conversas as number) : conversas.length;
    return {
      id,
      area: str(x.area, "area", 40),
      titulo: str(x.titulo, "titulo", 120),
      resumo: str(x.resumo, "resumo", 400),
      status,
      atualizado,
      bots,
      total_conversas: total,
      conversas,
    };
  });
  return { gerado_em: gerado, verbetes };
}

export class WikiStore {
  private atual: WikiPayload | null = null;
  private lido = false;
  private chain: Promise<void> = Promise.resolve();
  constructor(private dir?: string) {}

  private get file(): string | null {
    return this.dir ? path.join(this.dir, "wiki.json") : null;
  }

  async get(): Promise<WikiPayload | null> {
    if (!this.lido) {
      this.lido = true;
      const f = this.file;
      if (f) {
        try {
          this.atual = parseWiki(JSON.parse(await fs.readFile(f, "utf8")));
        } catch {
          this.atual = null;
        }
      }
    }
    return this.atual;
  }

  /** Troca a wiki inteira (grava tmp + fsync + rename). */
  async set(w: WikiPayload): Promise<void> {
    this.atual = w;
    this.lido = true;
    const f = this.file;
    if (!f) return;
    const data = JSON.stringify(w);
    const next = this.chain.then(async () => {
      await fs.mkdir(path.dirname(f), { recursive: true });
      const tmp = `${f}.tmp-${process.pid}`;
      const fh = await fs.open(tmp, "w", 0o600);
      try {
        await fh.writeFile(data, "utf8");
        await fh.sync();
      } finally {
        await fh.close();
      }
      await fs.rename(tmp, f);
    });
    this.chain = next.catch(() => {});
    return next;
  }
}
