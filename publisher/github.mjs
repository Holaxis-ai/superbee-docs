import { createSign } from "node:crypto";
import { Buffer } from "node:buffer";

export const repositoryId = "1349797123";
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");

export async function installationToken(env, send = fetch) {
  if (!/^[1-9]\d*$/.test(env.GITHUB_INSTALLATION_ID)) throw new Error("Invalid installation");
  const now = Math.floor(Date.now() / 1000);
  const jwt = encode({ alg: "RS256", typ: "JWT" }) + "." +
    encode({ iss: env.GITHUB_APP_ID, iat: now - 60, exp: now + 300 });
  const signature = createSign("RSA-SHA256").update(jwt).sign(env.GITHUB_APP_KEY, "base64url");
  const response = await send("https://api.github.com/app/installations/" + env.GITHUB_INSTALLATION_ID + "/access_tokens", {
    method: "POST", redirect: "manual", signal: AbortSignal.timeout(6000),
    headers: { "User-Agent": "Superbee-Docs-Publisher", Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2026-03-10", Authorization: "Bearer " + jwt + "." + signature,
      "Content-Type": "application/json" },
    body: JSON.stringify({ repository_ids: [Number(repositoryId)], permissions: { actions: "write" } }),
  });
  if (!response.ok) throw Error("GitHub request refused");
  const { token } = await response.json();
  if (!token) throw Error("No installation token");
  return token;
}
