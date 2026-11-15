import type { Request } from 'express';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app';

function requestFrom(remoteAddress: string, trusted: string[] = [], forwarded = '203.0.113.10') {
  const app = createApp(undefined, undefined, undefined, {}, trusted);
  const request = Object.create(app.request) as Request;
  Object.defineProperties(request, {
    app: { value: app },
    socket: { value: { remoteAddress } },
    headers: { value: {
      host: 'backend:3000',
      'x-forwarded-for': forwarded,
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'api.dev.example.invalid',
    } },
  });
  return request;
}

describe('reverse proxy trust', () => {
  it('ignores forwarded metadata by default', () => {
    const req = requestFrom('172.30.88.2');
    expect(req.ip).toBe('172.30.88.2');
    expect(req.protocol).toBe('http');
    expect(req.secure).toBe(false);
    expect(req.hostname).toBe('backend');
  });

  it.each(['172.30.88.2', '::ffff:172.30.88.2'])('accepts metadata only from Caddy at %s', (peer) => {
    const req = requestFrom(peer, ['172.30.88.2']);
    expect(req.ip).toBe('203.0.113.10');
    expect(req.socket.remoteAddress).toBe(peer);
    expect(req.protocol).toBe('https');
    expect(req.secure).toBe(true);
    expect(req.hostname).toBe('api.dev.example.invalid');
  });

  it.each(['172.30.88.1', '172.30.88.3', '127.0.0.1', '::ffff:127.0.0.1'])
    ('ignores forged metadata from an untrusted peer %s', (peer) => {
      const req = requestFrom(peer, ['172.30.88.2']);
      expect(req.ip).toBe(peer);
      expect(req.protocol).toBe('http');
      expect(req.hostname).toBe('backend');
    });

  it('stops at the nearest untrusted address instead of accepting a forged leftmost IP', () => {
    const req = requestFrom('172.30.88.2', ['172.30.88.2'], '198.51.100.99, 203.0.113.10');
    expect(req.ip).toBe('203.0.113.10');
    expect(req.ips).toEqual(['203.0.113.10']);
  });
});
