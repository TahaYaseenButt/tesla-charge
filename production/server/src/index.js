// Enforce Karachi time across all server operations
process.env.TZ = "Asia/Karachi";

import express from "express";
import http from "http";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import { getKarachiIso } from "./utils/time.js";
import { ocppServer } from "./ocpp/OCPPServer.js";
import { apiRouter } from "./routes/paymentWebhook.js";
import { startCommandListener } from "./services/commandListener.js";
import { startFtpDiagnosticsServer } from "./services/ftpDiagnosticsServer.js";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// API Routes
app.use("/api", apiRouter);

// Privacy Policy & Account Deletion Pages (for App Store & Play Store)
app.get(["/privacy", "/privacy-policy"], (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "privacy.html"));
});

app.get(["/delete-account", "/account-deletion"], (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "delete-account.html"));
});

// Firebase-Console-style Local Realtime DB Viewer
app.get("/local-db", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "local-db.html"));
});

// Redirect legacy separate pages to the unified Admin Portal
app.get(["/om", "/diagnostics", "/logs", "/monitor"], (_req, res) => {
  res.redirect("/");
});

// Unified Admin Portal
app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// Create HTTP server
const server = http.createServer(app);

// Attach OCPP 1.6-J WebSocket Server
ocppServer.attach(server);

// Start listening for remote commands from the React Mobile App via Firestore
startCommandListener();

// Start built-in FTP Diagnostics Server (port 2121 and port 21 if available) for OCPP 1.6 GetDiagnostics
startFtpDiagnosticsServer(ocppServer);

// Start Server
server.listen(PORT, "0.0.0.0", () => {
  console.log(`====================================================`);
  console.log(`⚡ T-Charge OCPP 1.6-J Firebase Server is RUNNING!`);
  console.log(`📡 Local Port:         http://0.0.0.0:${PORT}`);
  console.log(`🌐 Dashboard:          http://localhost:${PORT}`);
  console.log(`🔌 Internet OCPP URL:  wss://tesla-charge.online/api/ocpp/version/1.6`);
  console.log(`🔌 Local LAN OCPP URL: ws://192.168.0.131:${PORT}/api/ocpp/version/1.6`);
  console.log(`🕒 Karachi Time (PKT): ${getKarachiIso()}`);
  console.log(`🔥 Firebase Project:   fir-85543`);
  console.log(`====================================================`);
});

// Graceful Docker / OS Shutdown
const handleShutdown = (signal) => {
  console.log(`\n[Server] Caught ${signal}, starting graceful shutdown...`);
  server.close(() => {
    console.log("[Server] HTTP and WebSocket listeners closed cleanly.");
    process.exit(0);
  });
  // Force exit if hanging sockets don't close after 5 seconds
  setTimeout(() => {
    console.warn("[Server] Forced exit after timeout.");
    process.exit(0);
  }, 5000);
};

process.on("SIGTERM", () => handleShutdown("SIGTERM"));
process.on("SIGINT", () => handleShutdown("SIGINT"));

