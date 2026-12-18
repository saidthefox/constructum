export interface ForgeV3Realm {
  environment: "staging" | "prod"
  chainId: number
  checkpoint: string
  ingot: string
  molt: string
}

const PROD: ForgeV3Realm = {
  environment: "prod",
  chainId: 480,
  checkpoint: "0x16f8849d5a251ece38fb14da18cdca25aa87e381",
  ingot: "0xcbe9d8ff52792e1a09e9b8448a343b0082adeca0",
  molt: "0x39704c8126f9f0c1334c4e980222555f0eade93e",
}

const STAGING: ForgeV3Realm = {
  environment: "staging",
  chainId: 4801,
  checkpoint: "0xca39c95be94aa3fdd1135e4d8f688329e6e887d5",
  ingot: "0x40e6df6ac49e095de879a1a8c4c282edceac66be",
  molt: "0xb48a6c3fb830938614e91d5dd454e5b3de0c605c",
}

/** Public immutable deployment identities for the authenticated keeper console. */
export function forgeV3Realm(): ForgeV3Realm {
  return (process.env.SYSTEMA_ISS || process.env.WORLD_SESSION_ISS) === "systema-test" ? STAGING : PROD
}
