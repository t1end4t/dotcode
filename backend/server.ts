import express from "express";
import { createServer as createHttpServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { nativeClaude } from "./claude-native.mjs";
import { attachApi } from "./api.mjs";
import { findInstalledCodex, nativeCodex } from "./codex-native.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const server = createHttpServer(app);
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "127.0.0.1";
async function discoverSession() {
  if (!['127.0.0.1', '::1'].includes(host)) return { sessionUnavailable: 'Codex Sessions require a loopback server.' };
  try {
    const binary = process.env.DOTCODE_CODEX_BINARY || await findInstalledCodex();
    if (!binary) return { sessionUnavailable: 'Codex was not found on the server PATH. Install Codex or start DotCode with the PATH that contains it.' };
    return { launchAppServer: await nativeCodex(binary) };
  } catch {
    return { sessionUnavailable: 'The installed Codex executable could not start app-server. Check your Codex installation, then restart DotCode.' };
  }
}
const claudeRuntime = ['127.0.0.1', '::1'].includes(host) ? await nativeClaude() : { reason: 'Claude Code requires a loopback server.' };
const stopAgent = attachApi(app, { ...await discoverSession(), claudeRuntime });
app.get("/api/health", (_req, res) => res.json({ ok: true }));
app.use("/api", (_req, res) => res.status(404).json({ error: "Unknown API endpoint. Restart DotCode if the frontend was updated." }));

const frontend = path.resolve(__dirname, "../frontend");
const vite = process.env.NODE_ENV === "development" ? await (await import("vite")).createServer({
  root: frontend,
  mode: "development",
  server: {
    middlewareMode: true,
    hmr: { server },
    fs: { deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "assistant-token", "mcp-token", "github-token.json*", "dotcode-pair.html"] },
  },
  appType: "spa",
}) : undefined;

if (vite) {
  app.use(vite.middlewares);
} else {
  const distPath = path.join(frontend, "dist");
  app.use(express.static(distPath));
  app.get("*", (_req, res) => res.sendFile(path.join(distPath, "index.html")));
}

server.listen(port, host, () => {
  const address = server.address();
  if (!address || typeof address === "string") return;
  const url = `http://127.0.0.1:${address.port}`;
  console.log(`DotCode: ${url}`);
  if (vite && address.address === "127.0.0.1" && process.env.BROWSER?.toLowerCase() !== "none") {
    vite.resolvedUrls = { local: [url], network: [] };
    vite.openBrowser();
  }
});
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
  server.close();
  void stopAgent().finally(() => vite?.close());
});
