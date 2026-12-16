const fs = require("node:fs");
const path = require("node:path");

const { ConsoleLogger, createStore, WaClient } = require("zapo-js");
const { createSqliteStore } = require("@zapo-js/store-sqlite");
const cron = require("node-cron");
const qrcode = require("qrcode-terminal");
const config = require("./config");

const logger = new ConsoleLogger("error");

let client = null;
let store = null;
let reconnectTimer = null;
let reconectando = false;
let agendamentosIniciados = false;

function log(msg, tipo = "INFO") {
  const agora = new Date().toLocaleString("pt-BR", {
    timeZone: config.TIMEZONE,
  });
  const icone =
    { INFO: "ℹ️", OK: "✅", ERRO: "❌", AVISO: "⚠️", CRON: "⏰" }[tipo] ||
    "•";
  console.log(`[${agora}] ${icone} ${msg}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function abrirGrupo() {
  if (!client) return log("Cliente não disponível. Aguarde a conexão.", "ERRO");

  try {
    log("Abrindo o grupo...", "CRON");
    await client.group.setSetting(config.GROUP_JID, "announcement", false);
    log("Grupo aberto com sucesso!", "OK");

    await sleep(1500);
    await client.message.send(config.GROUP_JID, config.MSG_ABERTURA);
    log("Mensagem de abertura enviada.", "OK");
  } catch (err) {
    log(`Erro ao abrir grupo: ${err.message}`, "ERRO");
  }
}

async function fecharGrupo() {
  if (!client) return log("Cliente não disponível. Aguarde a conexão.", "ERRO");

  try {
    log("Fechando o grupo...", "CRON");
    await client.group.setSetting(config.GROUP_JID, "announcement", true);
    log("Grupo fechado com sucesso!", "OK");

    await sleep(1500);
    await client.message.send(config.GROUP_JID, config.MSG_FECHAMENTO);
    log("Mensagem de fechamento enviada.", "OK");
  } catch (err) {
    log(`Erro ao fechar grupo: ${err.message}`, "ERRO");
  }
}

function iniciarAgendamentos() {
  if (agendamentosIniciados) {
    log("Agendamentos já estavam ativos — ignorando novo registro.", "AVISO");
    return;
  }
  agendamentosIniciados = true;

  log("Registrando agendamentos...", "INFO");

  cron.schedule(
    "0 8 * * 3",
    () => {
      log("Gatilho QUARTA 08:00 — abrindo grupo", "CRON");
      abrirGrupo();
    },
    { timezone: config.TIMEZONE }
  );

  cron.schedule(
    "24 17 * * 3",
    () => {
      log("Gatilho QUARTA 17:24 — fechando grupo", "CRON");
      fecharGrupo();
    },
    { timezone: config.TIMEZONE }
  );

  cron.schedule(
    "0 8 * * 5",
    () => {
      log("Gatilho SEXTA 08:00 — abrindo grupo", "CRON");
      abrirGrupo();
    },
    { timezone: config.TIMEZONE }
  );

  cron.schedule(
    "24 17 * * 5",
    () => {
      log("Gatilho SEXTA 17:24 — fechando grupo", "CRON");
      fecharGrupo();
    },
    { timezone: config.TIMEZONE }
  );

  log("Agendamentos ativos:", "OK");
  log("  📅 Quarta-feira → Abre 08:00 | Fecha 17:24", "INFO");
  log("  📅 Sexta-feira  → Abre 08:00 | Fecha 17:24", "INFO");
}

async function listarGrupos() {
  if (!client) return;

  try {
    const grupos = await client.group.queryAllGroups();
    console.log("\n══════════════════════════════════════");
    console.log("  GRUPOS QUE VOCÊ PARTICIPA");
    console.log("══════════════════════════════════════");
    grupos.forEach((grupo) => {
      console.log(`  Nome : ${grupo.subject}`);
      console.log(`  JID  : ${grupo.jid}`);
      console.log("  ──────────────────────────────────────");
    });
    console.log(
      "\n👉 Copie o JID desejado e cole em config.js → GROUP_JID\n"
    );
  } catch (err) {
    log(`Erro ao listar grupos: ${err.message}`, "ERRO");
  }
}

function agendarReconexao() {
  if (reconnectTimer || reconectando) return;

  log("Tentando reconectar em 5 segundos...", "AVISO");
  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;
    reconectando = true;

    try {
      await client.connect();
    } catch (err) {
      log(`Erro ao reconectar: ${err.message}`, "ERRO");
      reconectando = false;
      agendarReconexao();
    }
  }, 5000);
}

function configurarEventos() {
  client.on("auth_qr", ({ qr, ttlMs }) => {
    console.log("\n📱 Escaneie o QR Code abaixo com o WhatsApp do celular:\n");
    qrcode.generate(qr, { small: true });
    console.log(`\n⏳ O QR Code expira em ${Math.round(ttlMs / 1000)} segundos.\n`);
  });

  client.on("connection", async (event) => {
    if (event.status === "open") {
      reconectando = false;
      log("Conectado ao WhatsApp com sucesso!", "OK");

      if (!config.GROUP_JID || config.GROUP_JID === "SEU_GROUP_JID_AQUI") {
        log(
          "GROUP_JID não configurado. Listando grupos disponíveis...",
          "AVISO"
        );
        await sleep(2000);
        await listarGrupos();
      } else {
        log(`Monitorando grupo: ${config.GROUP_JID}`, "INFO");
        iniciarAgendamentos();
      }
      return;
    }

    log(
      `Conexão encerrada. Código: ${event.code ?? "desconhecido"} | Logout: ${event.isLogout}`,
      "AVISO"
    );

    if (event.isLogout) {
      log(
        "Sessão encerrada (logout). Apague auth_info/zapo.sqlite e reinicie.",
        "ERRO"
      );
      process.exit(1);
    }

    agendarReconexao();
  });

  client.on("message", async (msg) => {
    if (!msg.key.fromMe) return;

    const texto =
      msg.message?.conversation || msg.message?.extendedTextMessage?.text || "";

    try {
      switch (texto.trim().toLowerCase()) {
        case "!abrir":
          log("Comando manual: abrir grupo", "INFO");
          await abrirGrupo();
          break;
        case "!fechar":
          log("Comando manual: fechar grupo", "INFO");
          await fecharGrupo();
          break;
        case "!grupos":
          log("Comando manual: listar grupos", "INFO");
          await listarGrupos();
          break;
        case "!status":
          await client.message.send(
            msg.key.remoteJid,
            `✅ Bot ativo!\n📅 Próximos agendamentos:\n• Quarta: Abre 08:00 | Fecha 17:24\n• Sexta: Abre 08:00 | Fecha 17:24\n🆔 Grupo: ${config.GROUP_JID}`
          );
          break;
      }
    } catch (err) {
      log(`Erro ao processar comando: ${err.message}`, "ERRO");
    }
  });
}

async function conectar() {
  const authDir = path.resolve(config.AUTH_DIR);
  fs.mkdirSync(authDir, { recursive: true });

  store = createStore({
    backends: {
      sqlite: createSqliteStore({
        path: path.join(authDir, "zapo.sqlite"),
      }),
    },
    providers: {
      auth: "sqlite",
      signal: "sqlite",
      preKey: "sqlite",
      session: "sqlite",
      identity: "sqlite",
      senderKey: "sqlite",
      appState: "sqlite",
      privacyToken: "sqlite",
      messages: "none",
      threads: "none",
      contacts: "none",
    },
  });

  client = new WaClient({ store, sessionId: "agendador" }, logger);
  configurarEventos();
  await client.connect();
}

(async () => {
  console.log("╔════════════════════════════════════════╗");
  console.log("║   WhatsApp Grupo Bot — Agendador       ║");
  console.log("╚════════════════════════════════════════╝\n");

  if (!config.GROUP_JID || config.GROUP_JID === "SEU_GROUP_JID_AQUI") {
    log(
      "⚠️  Configure o GROUP_JID em config.js antes de usar o agendador.",
      "AVISO"
    );
    log(
      "   O bot vai conectar e listar seus grupos para você copiar o JID.",
      "INFO"
    );
  }

  await conectar();
})().catch((err) => {
  log(`Falha ao iniciar o bot: ${err.message}`, "ERRO");
  process.exitCode = 1;
});
