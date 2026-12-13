// Aba WIKI: POST /ingest/wiki (só Bearer), GET /api/wiki (login), validação e gravação em DATA_DIR/wiki.json.
// Dados de teste fictícios; a base real nunca entra no repositório.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type http from "node:http";
import { createApp } from "../src/server.js";
import { Store } from "../src/store.js";
import { WikiStore, parseWiki } from "../src/wiki.js";
import { panelPage } from "../src/page.js";

const TOKEN = "teste-" + "w".repeat(40);
const ID = "11111111-2222-3333-4444-555555555555";
let server: http.Server;
let base = "";
let dir = "";

const conversa = { bot: "Bot Teste", link: `grokbot://app/v1/agent?id=${ID}`, data: "2026-12-10 09:30", trecho: "pedido fictício" };
const verbete = (o: Record<string, unknown> = {}) => ({
  id: "v1", area: "Operação", titulo: "Verbete fictício", resumo: "Resumo fictício.", status: "Aguardando decisão",
  atualizado: "2026-12-10", bots: ["Bot Teste"], total_conversas: 3, conversas: [conversa], ...o,
});
const wiki = (vs: unknown[] = [verbete()]) => ({ gerado_em: "2026-12-13T14:00-03:00", verbetes: vs });

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "painel-wiki-"));
  const store = await Store.open(dir);
  server = createApp({ token: TOKEN, store, wiki: new WikiStore(dir), log: () => {} });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await rm(dir, { recursive: true, force: true });
});

const post = (body: unknown, headers: Record<string, string> = { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }) =>
  fetch(`${base}/ingest/wiki`, { method: "POST", headers, body: JSON.stringify(body) });

test("GET /api/wiki exige login e começa vazio", async () => {
  assert.equal((await fetch(`${base}/api/wiki`)).status, 401);
  const r = await fetch(`${base}/api/wiki`, { headers: { Authorization: `Bearer ${TOKEN}` } });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { wiki: null });
});

test("POST /ingest/wiki recusa sem Bearer, com chave errada e com cookie", async () => {
  assert.equal((await post(wiki(), { "Content-Type": "application/json" })).status, 401);
  assert.equal((await post(wiki(), { Authorization: "Bearer errada-" + "z".repeat(40), "Content-Type": "application/json" })).status, 401);
  assert.equal((await post(wiki(), { Cookie: "painel=qualquer", "Content-Type": "application/json" })).status, 401);
  assert.equal((await fetch(`${base}/ingest/wiki`)).status, 405);
});

test("POST /ingest/wiki exige JSON e valida o conteúdo", async () => {
  const r = await fetch(`${base}/ingest/wiki`, { method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "text/plain" }, body: "x" });
  assert.equal(r.status, 415);
  assert.equal((await post(wiki([verbete({ status: "Inventado" })]))).status, 400);
  assert.equal((await post(wiki([verbete({ conversas: [{ ...conversa, link: "https://exemplo.invalid/x" }] })]))).status, 400);
  assert.equal((await post(wiki([verbete({ conversas: [{ ...conversa, link: "javascript:alert(1)" }] })]))).status, 400);
  assert.equal((await post(wiki([verbete(), verbete()]))).status, 400, "id repetido");
});

test("POST /ingest/wiki grava em DATA_DIR/wiki.json (0600) e GET devolve só os campos conhecidos", async () => {
  const r = await post(wiki([verbete({ extra: "não deve passar", conversas: [{ ...conversa, extra: 1 }] })]));
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, verbetes: 1 });
  const f = path.join(dir, "wiki.json");
  assert.equal((await stat(f)).mode & 0o777, 0o600);
  assert.ok(!(await readFile(f, "utf8")).includes("não deve passar"));
  const g = (await (await fetch(`${base}/api/wiki`, { headers: { Authorization: `Bearer ${TOKEN}` } })).json()) as any;
  assert.equal(g.wiki.verbetes[0].titulo, "Verbete fictício");
  assert.equal(g.wiki.verbetes[0].extra, undefined);
  assert.equal(g.wiki.verbetes[0].conversas[0].extra, undefined);
  // um novo processo lê o arquivo gravado
  const outro = await new WikiStore(dir).get();
  assert.equal(outro?.verbetes.length, 1);
});

test("parseWiki corta textos longos e limita total_conversas ao mínimo real", () => {
  const w = parseWiki(wiki([verbete({ titulo: "t".repeat(500), total_conversas: -4 })]));
  assert.equal(w.verbetes[0]!.titulo.length, 120);
  assert.equal(w.verbetes[0]!.total_conversas, 1);
});

test("aba WIKI substitui a QUADRO e não traz conteúdo embutido", () => {
  const html = panelPage("n");
  assert.ok(html.includes('data-aba="wiki">WIKI</button>'));
  assert.ok(!html.includes('data-aba="quadro"'));
  assert.ok(!html.includes("/api/tarefas"));
  assert.ok(html.includes("/api/wiki"));
  assert.ok(html.includes("Tudo que a gente já tratou aqui"));
});
