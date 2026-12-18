import { afterEach, describe, expect, it } from "vitest"
import { forgeV3Realm } from "./forgeV3Realm"

const originalIssuer = process.env.WORLD_SESSION_ISS
const originalSystemaIssuer = process.env.SYSTEMA_ISS

afterEach(() => {
  if (originalIssuer === undefined) delete process.env.WORLD_SESSION_ISS
  else process.env.WORLD_SESSION_ISS = originalIssuer
  if (originalSystemaIssuer === undefined) delete process.env.SYSTEMA_ISS
  else process.env.SYSTEMA_ISS = originalSystemaIssuer
})

describe("Forge V3 keeper realm", () => {
  it("selects the immutable mainnet deployment on production", () => {
    process.env.WORLD_SESSION_ISS = "systema"
    delete process.env.SYSTEMA_ISS
    expect(forgeV3Realm()).toMatchObject({
      environment: "prod",
      chainId: 480,
      ingot: "0xcbe9d8ff52792e1a09e9b8448a343b0082adeca0",
      molt: "0x39704c8126f9f0c1334c4e980222555f0eade93e",
    })
  })

  it("never presents mainnet controls on staging", () => {
    process.env.WORLD_SESSION_ISS = "systema-test"
    delete process.env.SYSTEMA_ISS
    expect(forgeV3Realm()).toMatchObject({
      environment: "staging",
      chainId: 4801,
      ingot: "0x40e6df6ac49e095de879a1a8c4c282edceac66be",
      molt: "0xb48a6c3fb830938614e91d5dd454e5b3de0c605c",
    })
  })
})
