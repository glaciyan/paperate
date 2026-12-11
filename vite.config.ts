import { defineConfig, type Plugin } from "vite";
import fs from "node:fs";

// `paperate open` / `paperate diff` pass the files to show in PAPERATE_SESSION. Only those
// files are served (under /__paperate/file/<role>), and the page is told when one changes.
interface Session {
  mode: "review" | "diff";
  files: Record<string, { path: string; name: string }>;
}

function sessionPlugin(): Plugin {
  const session: Session | null = process.env.PAPERATE_SESSION ? JSON.parse(process.env.PAPERATE_SESSION) : null;
  return {
    name: "paperate-session",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? "";
        if (!url.startsWith("/__paperate/")) return next();
        if (url === "/__paperate/session") {
          if (!session) {
            res.statusCode = 204;
            res.end();
            return;
          }
          const files = Object.fromEntries(
            Object.entries(session.files).map(([role, f]) => [role, { name: f.name, url: `/__paperate/file/${role}` }]),
          );
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ mode: session.mode, files }));
          return;
        }
        const role = /^\/__paperate\/file\/(\w+)$/.exec(url)?.[1];
        const file = role ? session?.files[role] : undefined;
        if (!file) {
          res.statusCode = 404;
          res.end();
          return;
        }
        res.setHeader("cache-control", "no-store");
        res.setHeader("content-type", file.path.endsWith(".pdf") ? "application/pdf" : "application/json");
        fs.createReadStream(file.path)
          .on("error", () => {
            res.statusCode = 404;
            res.end();
          })
          .pipe(res);
      });

      if (!session) return;
      for (const [role, f] of Object.entries(session.files)) {
        let timer: NodeJS.Timeout | undefined;
        // Polling survives editors and LaTeX replacing the file instead of writing it.
        fs.watchFile(f.path, { interval: 600 }, (cur, prev) => {
          if (cur.mtimeMs === prev.mtimeMs || cur.size === 0) return;
          clearTimeout(timer);
          timer = setTimeout(() => {
            server.ws.send({ type: "custom", event: "paperate:changed", data: { role } });
          }, 400);
        });
      }
    },
  };
}

export default defineConfig({
  plugins: [sessionPlugin()],
  // pdf.js alone is ~700 kB; one chunk is fine for a local tool.
  build: { target: "es2023", chunkSizeWarningLimit: 1500 },
  server: { fs: { strict: true } },
});
