import dns from "node:dns/promises";
import net from "node:net";

/**
 * 严格的出站推送 URL SSRF 防护校验器：
 * - 强制仅允许 `https://` 协议，禁止内嵌用户名/密码凭证；
 * - 拒绝本地/内网主机名（localhost、*.local、*.internal、单标签主机名）；
 * - 拒绝所有私有、回环、链路本地、CGNAT、组播与保留 IPv4/IPv6 网段（含 IPv4-mapped IPv6）；
 * - 发包前执行 DNS 解析核验，确保所有解析出的目标 IP 均为公网地址。
 */

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let num = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    num = (num << 8) | n;
  }
  return num >>> 0;
}

function isPrivateIpv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  if (n === null) return true;
  const a = (n >>> 24) & 0xff;
  const b = (n >>> 16) & 0xff;
  const c = (n >>> 8) & 0xff;

  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (Loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (Link-local / Cloud Metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (Benchmark)
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
  return false;
}

function expandIpv6ToWords(ip: string): number[] | null {
  const clean = ip.toLowerCase().split("%")[0];
  // Handle IPv4-mapped suffix like ::ffff:127.0.0.1
  let normalized = clean;
  const lastColon = clean.lastIndexOf(":");
  if (lastColon !== -1 && clean.slice(lastColon + 1).includes(".")) {
    const v4Part = clean.slice(lastColon + 1);
    const v4Int = ipv4ToInt(v4Part);
    if (v4Int === null) return null;
    const hi = ((v4Int >>> 16) & 0xffff).toString(16);
    const lo = (v4Int & 0xffff).toString(16);
    normalized = `${clean.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right =
    halves.length === 2 && halves[1]
      ? halves[1].split(":").filter(Boolean)
      : [];

  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && left.length + right.length >= 8) return null;

  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  const groups = [...left, ...Array(missing).fill("0"), ...right];
  if (groups.length !== 8) return null;

  const words: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    words.push(parseInt(g, 16));
  }
  return words;
}

function isPrivateIpv6(ip: string): boolean {
  const words = expandIpv6ToWords(ip);
  if (!words) return true;

  // :: (unspecified) or ::1 (loopback)
  const allZeroPrefix =
    words[0] === 0 &&
    words[1] === 0 &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    words[5] === 0;
  if (allZeroPrefix && words[6] === 0 && (words[7] === 0 || words[7] === 1)) {
    return true;
  }

  // IPv4-mapped ::ffff:0:0/96 or IPv4-compatible ::/96
  if (
    words[0] === 0 &&
    words[1] === 0 &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    (words[5] === 0xffff || words[5] === 0)
  ) {
    const v4 = `${(words[6] >>> 8) & 0xff}.${words[6] & 0xff}.${(words[7] >>> 8) & 0xff}.${words[7] & 0xff}`;
    return isPrivateIpv4(v4);
  }

  // Unique local fc00::/7
  if ((words[0] & 0xfe00) === 0xfc00) return true;
  // Link-local fe80::/10
  if ((words[0] & 0xffc0) === 0xfe80) return true;
  // Site-local fec0::/10 (deprecated)
  if ((words[0] & 0xffc0) === 0xfec0) return true;
  // Multicast ff00::/8
  if ((words[0] & 0xff00) === 0xff00) return true;
  // Documentation 2001:db8::/32
  if (words[0] === 0x2001 && words[1] === 0x0db8) return true;

  return false;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, "").trim();
  const ver = net.isIP(clean);
  if (ver === 4) return isPrivateIpv4(clean);
  if (ver === 6) return isPrivateIpv6(clean);
  return true;
}

const BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".home.arpa",
  ".localdomain",
];

export async function validatePublicHttpsUrl(
  rawUrl: string,
  opts?: { skipDnsLookup?: boolean }
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("推送服务地址格式无效");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("推送服务地址必须使用 HTTPS 协议");
  }

  if (parsed.username || parsed.password) {
    throw new Error("推送服务地址不允许包含账号密码凭证");
  }

  if (parsed.port) {
    const portNum = Number(parsed.port);
    if (
      !Number.isInteger(portNum) ||
      portNum < 1 ||
      portNum > 65535 ||
      (portNum < 1024 && portNum !== 443)
    ) {
      throw new Error("推送服务端口不在允许范围内");
    }
  }

  const rawHost = parsed.hostname.toLowerCase().replace(/\.$/, "");
  const unbracketedHost = rawHost.replace(/^\[|\]$/g, "");
  if (!unbracketedHost) {
    throw new Error("推送服务主机名无效");
  }

  if (
    unbracketedHost === "localhost" ||
    BLOCKED_HOST_SUFFIXES.some((s) => unbracketedHost.endsWith(s))
  ) {
    throw new Error("不允许使用本地或内网推送服务地址");
  }

  const ipVer = net.isIP(unbracketedHost);
  if (ipVer !== 0) {
    if (isPrivateOrReservedIp(unbracketedHost)) {
      throw new Error("不允许使用内网或保留 IP 作为推送服务地址");
    }
    return parsed;
  }

  // Must be a multi-label public domain name
  if (!unbracketedHost.includes(".")) {
    throw new Error("推送服务地址必须为有效的公网域名");
  }

  if (!opts?.skipDnsLookup) {
    let records: Array<{ address: string; family: number }>;
    try {
      records = await dns.lookup(unbracketedHost, { all: true });
    } catch {
      throw new Error("推送服务域名解析失败，请检查地址是否正确");
    }
    if (!records || records.length === 0) {
      throw new Error("推送服务域名无有效公网解析记录");
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        throw new Error("推送服务域名解析到内网保留地址，已拦截");
      }
    }
  }

  return parsed;
}

export function normalizeBaseUrl(
  rawUrl: string | undefined,
  defaultUrl: string
): string {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return defaultUrl.replace(/\/+$/, "");
  return trimmed.replace(/\/+$/, "");
}

export function normalizePushDeerEndpoint(
  rawUrl: string | undefined,
  defaultEndpoint: string
): string {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return defaultEndpoint;
  const cleaned = trimmed.replace(/\/+$/, "");
  if (/\/message\/push$/i.test(cleaned)) {
    return cleaned;
  }
  return `${cleaned}/message/push`;
}
