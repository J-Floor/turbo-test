import { it, expect } from 'vitest';
import tls, { getCACertificates, rootCertificates, DEFAULT_MIN_VERSION } from 'node:tls';
import { X509Certificate } from 'node:crypto';

it('lists the bundled roots as PEM', () => {
  const bundled = getCACertificates('bundled');
  expect(bundled.length).toBeGreaterThan(50);
  expect(bundled).toBe(rootCertificates);
  expect(tls.rootCertificates).toBe(rootCertificates);
  expect(Object.isFrozen(bundled)).toBe(true);
  expect(bundled[0]).toMatch(/^-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=]{72}\n[\s\S]+\n-----END CERTIFICATE-----$/);
  expect(new X509Certificate(bundled[0]).subject).toContain('=');
  expect(getCACertificates()).toEqual(getCACertificates('default'));
});

it('reads the system and extra stores', () => {
  expect(getCACertificates('system').every((pem) => pem.startsWith('-----BEGIN CERTIFICATE-----'))).toBe(true);
  expect(getCACertificates('extra')).toEqual([]);
  expect(DEFAULT_MIN_VERSION).toBe('TLSv1.2');
});

it('refuses another type', () => {
  expect(() => getCACertificates('x')).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_VALUE' }));
  expect(() => getCACertificates(1)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }));
});
