import { BlockList, isIP } from 'node:net';

/**
 * Addresses the gateway must never connect to, even if a registered service
 * resolves there (DNS rebinding, misconfiguration). Private ranges are allowed:
 * internal services are the gateway's purpose.
 */
const BLOCKED = new BlockList();
BLOCKED.addSubnet('0.0.0.0', 8, 'ipv4'); // "this network" / unspecified
BLOCKED.addSubnet('169.254.0.0', 16, 'ipv4'); // link-local incl. cloud metadata 169.254.169.254
BLOCKED.addSubnet('224.0.0.0', 4, 'ipv4'); // multicast
BLOCKED.addSubnet('240.0.0.0', 4, 'ipv4'); // reserved + broadcast
BLOCKED.addAddress('100.100.100.200', 'ipv4'); // Alibaba Cloud metadata
BLOCKED.addAddress('::', 'ipv6');
BLOCKED.addSubnet('fe80::', 10, 'ipv6'); // link-local
BLOCKED.addSubnet('ff00::', 8, 'ipv6'); // multicast
BLOCKED.addAddress('fd00:ec2::254', 'ipv6'); // AWS IMDS over IPv6

const LOOPBACK = new BlockList();
LOOPBACK.addSubnet('127.0.0.0', 8, 'ipv4');
LOOPBACK.addAddress('::1', 'ipv6');

export function isAddressAllowed(address: string, allowLoopback: boolean): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  // IPv4-mapped IPv6 (::ffff:a.b.c.d) is judged as the embedded IPv4 address.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped?.[1]) return isAddressAllowed(mapped[1], allowLoopback);
  const type = family === 4 ? 'ipv4' : 'ipv6';
  if (BLOCKED.check(address, type)) return false;
  if (!allowLoopback && LOOPBACK.check(address, type)) return false;
  return true;
}
