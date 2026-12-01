export type Car = { id: number; online: boolean; fw: string; ip: string; soc?: string; chip?: string; busy?: string | null; driver?: number | null; driverName?: string | null; fwAvail?: string | null; rssi?: number; batt?: number };
export type Port = { address: string; label: string; vid: string; pid: string; board: string; fqbn: string; guess: string };
export type Target = { name: string; fqbn: string; soc: string; driver?: string; role?: 'car' | 'pit' | 'desk'; model?: string; note?: string };
export type HubDev = { id: string; name: string | null; model: string; fw: string; online: boolean; status: string; claimed: boolean };
export type Hub = { running: boolean; since: number | null; error: string | null; port: number; base: string; devices: HubDev[]; links: number; firmware: number; autostart: boolean; console: string; sim: string[]; deskHub: string; custom: boolean };
export type Pit = { ip: string; fw: string; soc: string; mac: string; since: number | null; online: boolean };
export type Build = { id: string; target: string; fqbn: string; version: string; created: number; note: string; files: Record<string, { size: number; sha256: string }> };
export type Job = { id: string; kind: string; title: string; state: 'running' | 'done' | 'failed' | 'cancelled'; pct: number; started: number; ended: number | null; error: string | null; result: any };
export type Settings = { wifi: Record<string, { ssid: string; pass: string; len: number }>; wifiDefault: string; host: string; ip: string; otaPassword: boolean };
export type Drive = { running: boolean; since: number | null; error: string | null; port: number; httpsPort: number | null; cars: number; phones: number; urls: string[]; autostart: boolean };
export type ProjectInfo = { id: string; name: string; parts: number; wires: number; updated: number };
export type Status = {
  cars: Car[]; pits?: Pit[]; targetVersions?: Record<string, string>; ports: Port[]; portsError: string | null; serialOk: boolean; monitors: string[];
  targets: Record<string, Target>; builds: Build[]; jobs: Job[]; version: string; settings: Settings;
  projects: ProjectInfo[]; drive: Drive | null; hub?: Hub | null; driveUrl: string | null; adminUrl: string | null;
};
