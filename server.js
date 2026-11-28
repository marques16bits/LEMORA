const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1";
const MAX_BODY_BYTES = 16 * 1024;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_MAX_ADDRESSES = 1000;
const LEADS_FILE =
  process.env.LEADS_FILE || path.join(__dirname, "storage", "leads.jsonl");
const SERVICES = new Set([
  "Site institucional",
  "Landing page",
  "Loja virtual",
  "Sistema empresarial",
  "Dashboard",
  "Aplicação web",
  "Automação",
  "Outro",
]);
const requestsByAddress = new Map();
const staticFiles = new Map([
  ["/", ["LEMORA — Sites, sistemas e soluções digitais.html", "text/html; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/style.css", ["style.css", "text/css; charset=utf-8"]],
]);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(response, status, body) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
  });
  response.end(JSON.stringify(body));
}

function cleanText(value, field, maxLength, required = false) {
  if (typeof value !== "string") {
    if (!required && (value === undefined || value === null)) return "";
    throw new HttpError(400, `Campo inválido: ${field}.`);
  }
  const cleaned = value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim();
  if (required && cleaned.length === 0) {
    throw new HttpError(400, `Preencha o campo ${field}.`);
  }
  if (cleaned.length > maxLength) {
    throw new HttpError(400, `O campo ${field} excede o limite permitido.`);
  }
  return cleaned;
}

function validateLead(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new HttpError(400, "Corpo da solicitação inválido.");
  }

  const lead = {
    name: cleanText(input.name, "nome", 100, true),
    company: cleanText(input.company, "empresa", 100),
    email: cleanText(input.email, "e-mail", 120, true).toLowerCase(),
    phone: cleanText(input.phone, "WhatsApp", 30, true),
    service: cleanText(input.service, "serviço", 80, true),
    budget: cleanText(input.budget, "orçamento", 60),
    description: cleanText(input.description, "descrição", 1000, true),
  };

  if (lead.name.length < 3) {
    throw new HttpError(400, "Informe seu nome completo.");
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(lead.email)) {
    throw new HttpError(400, "Informe um e-mail válido.");
  }
  if (lead.phone.replace(/\D/g, "").length < 10) {
    throw new HttpError(400, "Informe um WhatsApp com DDD.");
  }
  if (!SERVICES.has(lead.service)) {
    throw new HttpError(400, "Selecione um serviço válido.");
  }
  if (lead.description.length < 10) {
    throw new HttpError(400, "Descreva brevemente o projeto.");
  }
  if (input.consent !== true) {
    throw new HttpError(400, "É necessário aceitar o tratamento dos dados.");
  }

  return { ...lead, consent: true, receivedAt: new Date().toISOString() };
}

async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  let tooLarge = false;

  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      tooLarge = true;
      chunks.length = 0;
    } else if (!tooLarge) {
      chunks.push(chunk);
    }
  }

  if (tooLarge) throw new HttpError(413, "A solicitação excede o tamanho permitido.");
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "JSON inválido.");
  }
}

function checkRateLimit(address) {
  const now = Date.now();
  const recent = (requestsByAddress.get(address) || []).filter(
    (timestamp) => now - timestamp < RATE_LIMIT_WINDOW_MS,
  );
  if (recent.length >= RATE_LIMIT_MAX) {
    throw new HttpError(429, "Muitas tentativas. Aguarde antes de enviar novamente.");
  }
  if (!requestsByAddress.has(address) && requestsByAddress.size >= RATE_LIMIT_MAX_ADDRESSES) {
    for (const [key, timestamps] of requestsByAddress) {
      if (timestamps.every((timestamp) => now - timestamp >= RATE_LIMIT_WINDOW_MS)) {
        requestsByAddress.delete(key);
      }
    }
    if (requestsByAddress.size >= RATE_LIMIT_MAX_ADDRESSES) {
      throw new HttpError(503, "Serviço temporariamente ocupado. Tente novamente.");
    }
  }
  recent.push(now);
  requestsByAddress.set(address, recent);
}

async function saveLead(lead) {
  await fs.mkdir(path.dirname(LEADS_FILE), { recursive: true, mode: 0o700 });
  await fs.appendFile(LEADS_FILE, `${JSON.stringify(lead)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await fs.chmod(LEADS_FILE, 0o600);
}

async function serveStatic(request, response, pathname) {
  const asset = staticFiles.get(pathname);
  if (!asset || (request.method !== "GET" && request.method !== "HEAD")) {
    sendJson(response, 404, { error: "Não encontrado." });
    return;
  }

  const [filename, contentType] = asset;
  const content = await fs.readFile(path.join(__dirname, filename));
  response.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": content.length,
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
  });
  response.end(request.method === "HEAD" ? undefined : content);
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    if (url.pathname === "/api/leads" && request.method === "POST") {
      if (!request.headers["content-type"]?.startsWith("application/json")) {
        throw new HttpError(415, "Envie os dados no formato JSON.");
      }
      checkRateLimit(request.socket.remoteAddress || "unknown");
      const lead = validateLead(await readJsonBody(request));
      await saveLead(lead);
      sendJson(response, 201, { message: "Solicitação recebida." });
      return;
    }
    await serveStatic(request, response, url.pathname);
  } catch (error) {
    if (response.headersSent) {
      response.destroy(error);
      return;
    }
    if (error instanceof HttpError) {
      sendJson(response, error.status, { error: error.message });
      return;
    }
    console.error("Erro ao processar solicitação:", error.message);
    sendJson(response, 500, { error: "Erro interno. Tente novamente mais tarde." });
  }
});

server.requestTimeout = 10_000;
server.headersTimeout = 12_000;
server.listen(PORT, HOST, () => {
  console.log(`LEMORA disponível em http://${HOST}:${PORT}`);
});

server.on("error", (error) => {
  console.error("Não foi possível iniciar o servidor:", error.message);
  process.exitCode = 1;
});
