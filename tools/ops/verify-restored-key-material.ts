import { createDecipheriv, createHash, createPrivateKey, createPublicKey } from "node:crypto"
import { readFileSync } from "node:fs"
import { privateKeyToAccount } from "viem/accounts"

type ChainSample = { ciphertext: string; publicKey: string; fingerprint: string }
type WalletSample = { ciphertext: string; address: string }
type Samples = { chainKeys: ChainSample[]; wallets: WalletSample[] }

const keyFile = process.env.SYSTEMA_CHAINKEY_MASTER_KEY_FILE
if (!keyFile) throw new Error("SYSTEMA_CHAINKEY_MASTER_KEY_FILE is required")
const keyHex = readFileSync(keyFile, "utf8").trim()
if (!/^[0-9a-f]{64}$/i.test(keyHex)) throw new Error("custodial-key recovery credential is malformed")
const master = Buffer.from(keyHex, "hex")

const samples = JSON.parse(readFileSync(0, "utf8")) as Samples
if (!Array.isArray(samples.chainKeys) || samples.chainKeys.length < 1 || !Array.isArray(samples.wallets)) {
  throw new Error("restored key sample is malformed or has no ChainKey")
}

function decrypt(ciphertext: string): string {
  const prefix = "enc:v1:"
  if (!ciphertext.startsWith(prefix)) throw new Error("restored custodial key is not envelope-encrypted")
  const fields = ciphertext.slice(prefix.length).split(":")
  if (fields.length !== 3) throw new Error("restored custodial-key envelope is malformed")
  const [iv, tag, payload] = fields.map((field) => Buffer.from(field, "base64"))
  if (iv.length !== 12 || tag.length !== 16 || payload.length === 0) {
    throw new Error("restored custodial-key envelope has invalid field lengths")
  }
  const decipher = createDecipheriv("aes-256-gcm", master, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(payload), decipher.final()]).toString("utf8")
}

for (const sample of samples.chainKeys) {
  const plain = decrypt(sample.ciphertext)
  const privateKey = createPrivateKey({ key: Buffer.from(plain, "base64"), format: "der", type: "pkcs8" })
  const publicKey = createPublicKey(privateKey).export({ format: "der", type: "spki" }).toString("base64")
  const fingerprint = createHash("sha256").update(Buffer.from(publicKey, "base64")).digest("hex")
  if (publicKey !== sample.publicKey || fingerprint !== sample.fingerprint) {
    throw new Error("restored ChainKey decrypts but does not match its public identity")
  }
}

for (const sample of samples.wallets) {
  const plain = decrypt(sample.ciphertext)
  if (!/^0x[0-9a-f]{64}$/i.test(plain)) throw new Error("restored AgentWallet plaintext is malformed")
  if (privateKeyToAccount(plain as `0x${string}`).address.toLowerCase() !== sample.address.toLowerCase()) {
    throw new Error("restored AgentWallet decrypts but does not match its address")
  }
}

master.fill(0)
process.stdout.write(JSON.stringify({ valid: true, chainKeysChecked: samples.chainKeys.length, walletsChecked: samples.wallets.length }))
