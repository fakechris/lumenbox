/**
 * What a page in the main window may ask of the shell. The personal page: its organisation
 * connections — list, join, open, leave (INV-1690) — the first level, the installations with
 * their counts and which one the window shows (INV-1691), and what this machine is for, read and
 * changed within personal ↔ personal + organisation (INV-1696), and this computer's connected folders
 * — the folder picker for an agent, a mode, a disconnect, the switch (INV-2393). The first-run page: what this
 * machine is for, chosen once. Nothing else; the token never crosses this bridge, and the shell
 * answers each call only for the page it belongs to (organisation-windows.cjs, main.cjs). An
 * organisation's page is loaded without this preload.
 */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("lumenboxShell", {
  journey: (key, event, outcome, code) => ipcRenderer.send("journey", key, event, outcome, code),
  organisations: {
    list: () => ipcRenderer.invoke("organisations:list"),
    join: (address, name) => ipcRenderer.invoke("organisations:join", String(address ?? ""), String(name ?? "")),
    open: id => ipcRenderer.invoke("organisations:open", String(id)),
    disconnect: id => ipcRenderer.invoke("organisations:disconnect", String(id)),
  },
  installations: {
    list: () => ipcRenderer.invoke("installations:list"),
    select: (id, rail) => ipcRenderer.invoke("installations:select", String(id), Number(rail) || 0),
  },
  machine: {
    get: () => ipcRenderer.invoke("machine:get"),
    // An organisation node also sends the organisation's address and the node's name (INV-1697).
    choose: (use, details) => ipcRenderer.invoke("machine:choose", String(use ?? ""), details && typeof details === "object" ? { address: String(details.address ?? ""), name: String(details.name ?? "") } : undefined),
    change: use => ipcRenderer.invoke("machine:change", String(use ?? "")),
  },
  // This computer (INV-2393): the page asks the app to open the folder picker for an agent; it never names a path.
  thisComputer: {
    get: () => ipcRenderer.invoke("this-computer:get"),
    connect: (agentId, labels) => ipcRenderer.invoke("this-computer:connect", String(agentId ?? ""), labels && typeof labels === "object" ? { message: String(labels.message ?? ""), button: String(labels.button ?? "") } : {}),
    setMode: (grantId, mode) => ipcRenderer.invoke("this-computer:mode", String(grantId ?? ""), String(mode ?? "")),
    disconnect: grantId => ipcRenderer.invoke("this-computer:disconnect", String(grantId ?? "")),
    setEnabled: enabled => ipcRenderer.invoke("this-computer:enabled", enabled === true),
    // INV-2394: one folder's commands run without a card (the sandbox stays), and the sites commands here reach.
    runWithoutAsking: (grantId, on) => ipcRenderer.invoke("this-computer:run-without-asking", String(grantId ?? ""), on === true),
    setHosts: hosts => ipcRenderer.invoke("this-computer:hosts", Array.isArray(hosts) ? hosts.map(String) : []),
  },
});
