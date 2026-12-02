# Tesla Charge — LinkedIn Showcase & System Architecture

This folder contains everything ready to publish on **LinkedIn** (post copy, full system architecture breakdown, high-resolution block diagrams, terminal captures, web admin portal screenshots, and mobile app screenshots).

---

## Option 1: Ready-to-Post LinkedIn Update (Concise & High-Impact)

Built and deployed **Tesla Charge** — a full-stack **OCPP 1.6-J EV Fast-Charging Management Platform** powering commercial **30 kW, 60 kW, and 240 kW DC Fast Chargers** in real time.

What we engineered end-to-end:
⚡ **OCPP 1.6-J Central System (Node.js + WebSockets)**: Bidirectional control over 4G LTE & LAN — `RemoteStart`, `RemoteStop`, `UnlockConnector`, `SetChargingProfile` smart kW power limiting, and live `GetConfiguration` / `ChangeConfiguration` hardware tuning.
🛡️ **Predictive GSM Safety Interlock**: Latency-compensated auto-stop engine enforcing real-time **PKR budget, kWh energy, duration, and EV Battery SoC%** targets on high-power DC sessions.
🔄 **Remote OTA Firmware & Diagnostics**: Single-click controller & communication board firmware upgrades (`UpdateFirmware`) plus automated FTP/HTTP `.tar.bz2` `ccs_evse.log` extraction and real-time SSE packet streaming.
☁️ **Hybrid Cloud + Edge Architecture**: Sub-second live telemetry (`kW`, `V`, `A`, `kWh`, `SoC%`) over **Firebase Realtime Database**, permanent session & tenant ledger on **Cloud Firestore**, and zero-data-loss local edge backup.
📱 **Minimalist Web Admin Portal & iOS/Android App (React Native / Expo)**: Clean unified interface for live dual-gun monitoring, NFC/RFID card management, QR payment webhook auto-unlock, session history, and revenue analytics.

Swipe through the architecture diagrams, live OCPP terminal logs, web console, and mobile app below 👇

#EVCharging #OCPP #IoT #NodeJS #ReactNative #CleanTech #ElectricVehicles #SystemArchitecture #FullStack #SmartMobility #PowerElectronics

---

## Option 2: Engineering Deep-Dive LinkedIn Post (Architecture Focus)

How do you reliably orchestrate **240 kW Dual-Gun DC Fast Chargers** over cellular networks with sub-second telemetry, strict budget cutoffs, and remote firmware updates?

Here is a look under the hood of **Tesla Charge**, our production **OCPP 1.6-J Central Management System (CMS)** and cross-platform driver/operator suite:

1️⃣ **Hardware & Protocol Layer (`wss://` OCPP 1.6-J + FTP/HTTP)**
- Connects commercial **30 kW Single-Gun**, **60 kW Dual-Gun**, and **240 kW Ultra-Fast CCS2** DC chargers.
- Handles full OCPP 1.6-J state machines: `BootNotification`, `Authorize`, `StartTransaction`, high-frequency `MeterValues` (`Power.Active.Import`, `Voltage`, `Current.Import`, `Energy.Active.Import.Register`, `SoC`), and `StopTransaction`.

2️⃣ **GSM Latency-Compensated Safety Interlock**
- At `120–240 kW`, a charger delivers significant energy every second while 4G packet transit + OCPP `RemoteStopTransaction` takes 2–5 seconds.
- Our server computes a 5-second forward projection on every `MeterValues` frame to trigger `RemoteStopTransaction` + automatic `UnlockConnector` right on target for **PKR budget, kWh, time, or Battery SoC%** limits.

3️⃣ **Hybrid Storage Topology (Speed + Cost Efficiency + Resilience)**
- **Firebase Realtime Database (RTDB)**: Streams high-frequency live gun telemetry (`kW`, `V`, `A`, `SoC%`) to web & mobile clients with sub-second latency.
- **Cloud Firestore**: Stores station profiles, multi-tenant ownership, dynamic `PKR/kWh` tariffs, and permanent transaction records (`3.3+ MWh` tracked).
- **Edge Disk Ledger**: Synchronous local JSON/SQLite backup on the Linux server ensures zero billing loss during cloud outages.

4️⃣ **Unified Operations, Diagnostics & OTA Firmware**
- Consolidated **Single-Page Minimalist Admin Portal** + **React Native (Expo) Mobile App**.
- Live SSE OCPP frame inspector, 1-click `GetDiagnostics` log pulling with server-side `.tar.bz2` `ccs_evse.log` inspection, and hosted HTTP/FTP `UpdateFirmware` OTA delivery across controller, OCPP, CCS, and HMI modules.

#SystemDesign #SoftwareArchitecture #OCPP16 #EVInfrastructure #TypeScript #NodeJS #Firebase #Expo #EmbeddedSystems #EnergyTech

---

## Detailed System Architecture Reference

### 1. System Layers Overview

| Layer | Technologies | Core Responsibilities |
| :--- | :--- | :--- |
| **EVSE Hardware Layer** | 30 kW / 60 kW / 240 kW CCS2 DC Chargers | Power conversion, BMS PLC communication (ISO 15118 / DIN 70121), RFID tap, OCPP 1.6-J WebSocket client, FTP/HTTP diagnostics & OTA client |
| **Ingestion & OCPP Core** | Node.js, Express, `ws` WebSocket Server, Nginx TLS | Persistent `wss://` OCPP 1.6-J RPC router, heartbeat watchdog, raw frame logging, command dispatch queue, atomic internet clock sync (`Asia/Karachi`) |
| **Control & Safety Engine** | Predictive Interlock, Smart Charging, Bank Webhook | 5s lead-time budget/kWh/time/SoC auto-stop, `SetChargingProfile` (`kW` -> `W`) dynamic load limiting, QR payment settlement -> auto `UnlockConnector` |
| **Diagnostics & OTA Engine** | Built-in FTP Sync, `tar`/`bzip2` Streamer, HTTP Binary Host | `GetDiagnostics` orchestration, automatic `.tar.bz2` sync & in-browser `ccs_evse.log` extraction, browser-uploaded firmware hosting & `UpdateFirmware` |
| **Hybrid Data Layer** | Firebase RTDB + Cloud Firestore + Local `transactions.json` | High-frequency telemetry fan-out via RTDB (`live/{id}`), queryable billing/station docs in Firestore, local disk persistence & CSV export |
| **Operator & Driver UI** | Minimalist Web Portal + React Native (Expo Router) + Expo Push | Unified single-page web console (`Live`, `History`, `Firmware`, `Logs`) and native iOS/Android mobile app (`Live`, `Control`, `History`, `Revenue`, `Settings`) |

### 2. Data & Control Flow
1. **Boot & Registration**: Charger connects over `wss://tesla-charge.online/api/ocpp/version/1.6/<chargerId>` and sends `BootNotification` (reporting `Controller`, `OCPP`, `CCS`, and `HMI` firmware versions). Server persists hardware metadata to Firestore and marks `live/{id}/status = "Online"` in RTDB.
2. **Session Start**: Triggered via Mobile App / Web Portal (`POST /api/chargers/:id/start` -> `RemoteStartTransaction`) or physical RFID card (`Authorize` -> `StartTransaction`). Target limits (`PKR`, `kWh`, `min`, `SoC%`) attach to `live/{id}/activeTx/{gun}`.
3. **Real-Time Telemetry & Safety Interlock**: Every `MeterValues` packet updates voltage (`V`), current (`A`), active power (`kW`), delivered energy (`kWh`), live cost (`PKR`), and vehicle `SoC%` in RTDB while evaluating predictive auto-stop thresholds.
4. **Session Completion & Settlement**: `StopTransaction` finalizes delivered `kWh`, total `PKR` cost, start/stop `SoC%`, and stop reason into Cloud Firestore + local `data/transactions.json`, triggers Expo push notifications to subscribed devices, and unlocks the CCS2 connector.
5. **Remote Maintenance (Logs & Firmware)**: Operators pull `GetDiagnostics` archives or stream live SSE OCPP frames directly in the browser, and push OTA firmware packages via `UpdateFirmware` with live `FirmwareStatusNotification` tracking (`Dispatched` -> `Downloading` -> `Installing` -> `Installed`).

---

## Included Visual Assets in This Folder

- `01-system-architecture-diagram.png` — End-to-End Platform Block Diagram (Hardware ⇄ OCPP 1.6-J Server ⇄ Hybrid Cloud/Edge DB ⇄ Web & Mobile Apps)
- `02-ocpp-protocol-and-ota-flow.png` — OCPP 1.6-J Charging Lifecycle, Predictive Safety Interlock & OTA Firmware Flow Diagram
- `03-terminal-ocpp-live-server.png` — Live OCPP 1.6-J Server Terminal (`BootNotification`, `MeterValues` @ 210 kW, Predictive Auto-Stop, PM2 status)
- `04-terminal-ota-and-diagnostics.png` — Server Terminal showing `SetChargingProfile`, `GetDiagnostics` `ccs_evse.log` sync & `UpdateFirmware` OTA progression
- `05-web-dashboard-live-charging.png` — Unified Web Admin Portal (`Live` fleet view with dual/single DC charging & offline lockout)
- `06-web-dashboard-station-control.png` — Station Control Modal (`Start`/`Stop`/`Unlock`/`Reboot`, `Tariff`, `Set kW` Power Limit, `Mode`)
- `07-web-dashboard-history-revenue.png` — Network Session History & Revenue Ledger (`174` sessions, `3,341.3 kWh`, `415,706 PKR`)
- `08-web-dashboard-firmware-ota.png` — Remote Controller & Communication Board Firmware Upgrade (`OTA`) View
- `09-web-dashboard-live-logs.png` — Real-Time SSE OCPP Packet Console & `ccs_evse.log` Diagnostic Archives
- `10-mobile-app-charging-and-control.png` — Mobile App Showcase (Live Dual-Gun 205 kW, Single-Gun 80% SoC, Remote Control & Limits)
- `11-mobile-app-history-revenue-setup.png` — Mobile App Showcase (Session History, 7-Day Revenue Analytics, 30/60/240 kW Station Setup)
