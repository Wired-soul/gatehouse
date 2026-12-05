import { lookup } from "node:dns/promises";
import net from "node:net";
import { AppError } from "../errors.js";

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, oct) => (acc << 8) + Number(oct), 0) >>> 0;
}

function isIpv6LinkLocal(ip: string): boolean {
  // fe80::/10 — first 10 bits are 1111111010.
  const first = ip.toLowerCase().split(":")[0] ?? "";
  const hextet = Number.parseInt(first, 16);
  if (!Number.isFinite(hextet)) return false;
  return (hextet & 0xffc0) === 0xfe80;
}

function isPrivateOrSpecialIp(ip: string): boolean {
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === "::1" || lower === "::") return true;
    if (isIpv6LinkLocal(lower)) return true;
    // Unique local fc00::/7
    if (lower.startsWith("fc") || lower.startsWith("fd")) return true;
    // Multicast ff00::/8
    if (lower.startsWith("ff")) return true;
    // Documentation 2001:db8::/32
    if (lower === "2001:db8" || lower.startsWith("2001:db8:")) return true;
    // IPv4-mapped
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateOrSpecialIp(mapped[1]);
    return false;
  }
  if (!net.isIPv4(ip)) return true;
  const n = ipv4ToInt(ip);
  const ranges: Array<[number, number]> = [
    [ipv4ToInt("0.0.0.0"), ipv4ToInt("0.255.255.255")],
    [ipv4ToInt("10.0.0.0"), ipv4ToInt("10.255.255.255")],
    [ipv4ToInt("127.0.0.0"), ipv4ToInt("127.255.255.255")],
    [ipv4ToInt("169.254.0.0"), ipv4ToInt("169.254.255.255")],
    [ipv4ToInt("172.16.0.0"), ipv4ToInt("172.31.255.255")],
    [ipv4ToInt("192.168.0.0"), ipv4ToInt("192.168.255.255")],
    [ipv4ToInt("100.64.0.0"), ipv4ToInt("100.127.255.255")],
    // Multicast 224.0.0.0/4
    [ipv4ToInt("224.0.0.0"), ipv4ToInt("239.255.255.255")],
    // Reserved 240.0.0.0/4
    [ipv4ToInt("240.0.0.0"), ipv4ToInt("255.255.255.255")],
    // Benchmarking 198.18.0.0/15
    [ipv4ToInt("198.18.0.0"), ipv4ToInt("198.19.255.255")],
    // Documentation
    [ipv4ToInt("192.0.2.0"), ipv4ToInt("192.0.2.255")],
    [ipv4ToInt("198.51.100.0"), ipv4ToInt("198.51.100.255")],
    [ipv4ToInt("203.0.113.0"), ipv4ToInt("203.0.113.255")],
  ];
  return ranges.some(([a, b]) => n >= a && n <= b);
}

export type ResolvedWebhookUrl = {
  href: string;
  hostname: string;
  address: string;
  family: 4 | 6;
};

/**
 * Validate webhook URL: http(s) only; resolve DNS once; reject private/loopback/
 * link-local/metadata unless hostname is in WEBHOOK_ALLOWED_HOSTS.
 */
export async function resolveWebhookUrl(
  rawUrl: string,
  allowedHosts: string[],
): Promise<ResolvedWebhookUrl> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AppError(400, "validation_error", "url is invalid");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new AppError(400, "validation_error", "url must be http or https");
  }
  const hostname = parsed.hostname.toLowerCase();
  const allowlisted = allowedHosts.some(
    (h) => h.toLowerCase() === hostname,
  );

  if (net.isIP(hostname)) {
    if (!allowlisted && isPrivateOrSpecialIp(hostname)) {
      throw new AppError(400, "validation_error", "url host is not allowed");
    }
    return {
      href: parsed.href,
      hostname,
      address: hostname,
      family: net.isIPv6(hostname) ? 6 : 4,
    };
  }

  let address: string;
  let family: 4 | 6;
  try {
    const result = await lookup(hostname, { all: false });
    address = result.address;
    family = result.family as 4 | 6;
  } catch {
    throw new AppError(400, "validation_error", "url host could not be resolved");
  }

  if (!allowlisted && isPrivateOrSpecialIp(address)) {
    throw new AppError(400, "validation_error", "url host is not allowed");
  }

  return { href: parsed.href, hostname, address, family };
}
