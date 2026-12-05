import { lookup } from "node:dns/promises";
import net from "node:net";
import { AppError } from "../errors.js";

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, oct) => (acc << 8) + Number(oct), 0) >>> 0;
}

function isPrivateOrSpecialIp(ip: string): boolean {
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === "::1" || lower === "::") return true;
    if (lower.startsWith("fe80:") || lower.startsWith("fc") || lower.startsWith("fd")) {
      return true;
    }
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
  ];
  // Cloud metadata
  if (ip === "169.254.169.254") return true;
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
