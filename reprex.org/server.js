const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = 5001;

const MIME_TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".data": "application/octet-stream",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

// Worker proxy ports for local dev
const PROXY_ROUTES = [
  { prefix: "/api/spec", target: "http://127.0.0.1:8791" },
  { prefix: "/api/store", target: "http://127.0.0.1:8790" },
  { prefix: "/api/chat", target: "http://127.0.0.1:8789" },
];

function proxyRequest(req, res, targetBase) {
  const targetUrl = `${targetBase}${req.url}`;
  const proxyReq = http.request(
    targetUrl,
    { method: req.method, headers: req.headers },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res);
    }
  );
  proxyReq.on("error", () => {
    res.writeHead(502);
    res.end("Worker not running");
  });
  req.pipe(proxyReq);
}

http
  .createServer((req, res) => {
    // Proxy API routes to local wrangler dev workers
    const route = PROXY_ROUTES.find((r) => req.url.startsWith(r.prefix));
    if (route) {
      return proxyRequest(req, res, route.target);
    }

    let filePath = "." + req.url.split("?")[0];
    if (filePath === "./") filePath = "./index.html";

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";

    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
    res.setHeader(
      "Content-Security-Policy",
      [
        "default-src 'self'",
        "script-src 'self' 'sha256-q168tsMMKraB20dQwrOOU9wTxsEudEBC6kELjW7mjz8='",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob: https://*.googleusercontent.com https://avatars.githubusercontent.com",
        "font-src 'self' data:",
        "frame-src http://127.0.0.1:8081 http://127.0.0.1:8082 http://127.0.0.1:8083",
        "connect-src 'self' http://127.0.0.1:8787 http://127.0.0.1:8788 http://127.0.0.1:8789 http://127.0.0.1:8790 http://127.0.0.1:8791",
        "base-uri 'self'",
        "form-action 'self'",
      ].join("; "),
    );

    fs.readFile(filePath, (err, content) => {
      if (err) {
        res.writeHead(err.code === "ENOENT" ? 404 : 500);
        res.end(
          err.code === "ENOENT" ? "Not found: " + filePath : "Server error",
        );
      } else {
        res.writeHead(200, { "Content-Type": contentType });
        res.end(content);
      }
    });
  })
  .listen(PORT, () => {
    console.log(
      `\n  Parent app (reprex.org) running at http://127.0.0.1:${PORT}/`,
    );
    console.log(`  Cross-Origin Isolation: ENABLED (require-corp)\n`);
  });
