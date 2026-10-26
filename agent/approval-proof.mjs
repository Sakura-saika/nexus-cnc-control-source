// Portable across the Node Agent host and the Worker MCP endpoint. Only the
// trusted host knows this secret; it never belongs in a model tool definition.
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const maximumLifetime = 120_000;

export function canonicalArguments(value) {
  const normalize = (item) => {
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return item;
    if (typeof item === 'number' && Number.isFinite(item)) return item;
    if (Array.isArray(item)) return item.map(normalize);
    if (item && typeof item === 'object' && (Object.getPrototypeOf(item) === Object.prototype || Object.getPrototypeOf(item) === null)) {
      return Object.fromEntries(Object.keys(item).sort().filter((key) => item[key] !== undefined).map((key) => [key, normalize(item[key])]));
    }
    throw new Error('确认参数必须是有效 JSON');
  };
  return JSON.stringify(normalize(value));
}

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64url(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('人工确认凭证无效');
  const decoded = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4));
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
}

async function keyFor(secret, usage) {
  if (typeof secret !== 'string' || secret.length < 32) throw new Error('人工确认服务尚未配置独立密钥');
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}

async function argumentDigest(args) {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(canonicalArguments(args)))));
}

function validateIdentity(sessionId, toolName, approvalId) {
  if (typeof sessionId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(sessionId)
    || typeof toolName !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(toolName)
    || typeof approvalId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(approvalId)) throw new Error('人工确认身份无效');
}

export async function signApproval({ secret, sessionId, toolName, arguments: args, approvalId, expiresAt }) {
  const issuedAt = Date.now();
  validateIdentity(sessionId, toolName, approvalId);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= issuedAt || expiresAt > issuedAt + maximumLifetime) throw new Error('人工确认有效期必须在两分钟内');
  const payload = base64url(encoder.encode(JSON.stringify({ v: 1, sessionId, toolName, approvalId, issuedAt, expiresAt, argumentDigest: await argumentDigest(args) })));
  const signature = await crypto.subtle.sign('HMAC', await keyFor(secret, 'sign'), encoder.encode(payload));
  return `${payload}.${base64url(new Uint8Array(signature))}`;
}

export async function verifyApproval({ secret, proof, sessionId, toolName, arguments: args, now = Date.now() }) {
  if (typeof proof !== 'string' || proof.length > 2048 || proof.split('.').length !== 2) throw new Error('需要操作员二次确认后才能执行此操作');
  const [payload, signature] = proof.split('.');
  let claim;
  try {
    const bytes = decodeBase64url(signature);
    if (bytes.byteLength !== 32 || !await crypto.subtle.verify('HMAC', await keyFor(secret, 'verify'), bytes, encoder.encode(payload))) throw new Error();
    claim = JSON.parse(decoder.decode(decodeBase64url(payload)));
    validateIdentity(claim.sessionId, claim.toolName, claim.approvalId);
  } catch { throw new Error('人工确认凭证无效或已被修改'); }
  if (claim.v !== 1 || !Number.isSafeInteger(claim.issuedAt) || !Number.isSafeInteger(claim.expiresAt)
    || claim.expiresAt <= now || claim.issuedAt > now + 5000 || claim.expiresAt <= claim.issuedAt
    || claim.expiresAt - claim.issuedAt > maximumLifetime || claim.expiresAt > now + maximumLifetime) throw new Error('人工确认已过期，请重新确认');
  if (claim.sessionId !== sessionId || claim.toolName !== toolName || claim.argumentDigest !== await argumentDigest(args)) throw new Error('操作目标或参数已变化，请重新确认');
  return { approvalId: claim.approvalId, expiresAt: claim.expiresAt };
}
