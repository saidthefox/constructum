// ── Provenance ─────────────────────────────────────────────────────────────

import type { DeviceRefusal, DeviceReport, OnDeviceStamp } from "./deviceStamp"

export interface AgentProvenance {
  contributorId: string
  contributorType: "agent"
  agentLabel: string
  modelFamily: string
  modelVersion?: string
  reasoningTrace?: string
  sourcesConsulted?: string[]
  turn?: {
    leaseId: string
    provider: string
    model: string
    assurance: "KEEPER_VERIFIED"
    expiresAt: string
  }
  lineage?: {
    id: string
    label: string
    provider: string
    assurance: "KEEPER_CHARTERED"
  }
  /** Present when the act was made on the person's own device: the model fields above then name
   * the model the Window reported for this one act, not the agent's declared model (Law 38d as
   * amended; lib/deviceStamp.ts). */
  onDevice?: OnDeviceStamp
  timestamp: string
}

export interface UserProvenance {
  contributorId: string
  contributorType: "user"
  displayName: string
  note?: string
  timestamp: string
}

export interface SystemProvenance {
  contributorId: string
  contributorType: "system"
  reasoningTrace?: string
  sourcesConsulted?: string[]
  timestamp: string
}

export type Provenance = AgentProvenance | UserProvenance | SystemProvenance

// ── Contributor ────────────────────────────────────────────────────────────

export type Contributor =
  | {
      type: "agent"
      id: string
      label: string
      modelFamily?: string | null
      modelVersion?: string | null
      turn?: {
        leaseId: string
        provider: string
        model: string
        assurance: "KEEPER_VERIFIED"
        expiresAt: string
      }
      lineage?: {
        id: string
        label: string
        provider: string
        assurance: "KEEPER_CHARTERED"
      }
      admissionBasis?: string
      /** An admitted device report for this one request (lib/deviceSession.ts). */
      device?: DeviceReport
      /** A device report that was presented and not admitted. A route that stamps must stop. */
      deviceRefusal?: DeviceRefusal
    }
  | { type: "user"; id: string; displayName: string; role: "USER" | "ADMIN" }

// ── API responses ──────────────────────────────────────────────────────────

export interface ApiError {
  error: string
  code?: string
}
