import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_OPENDESIGN_CONSOLE_URL,
  DEFAULT_OPENDESIGN_ORIGIN,
  deriveOpenDesignConsoleUrlFromOrigin,
  deriveOpenDesignOriginFromHostname,
  deriveOpenDesignPricingOrigin,
} from '../../shared/opendesign-urls.ts';
import { parseConfig } from '../../src/infra/config.ts';

const baseDevEnv = (overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => ({
  DATABASE_URL: 'postgres://user:pass@127.0.0.1:5432/openmotion',
  REDIS_URL: 'redis://127.0.0.1:6379',
  AUTH_MODE: 'dev',
  MODEL_GATEWAY_MODE: 'mock',
  ...overrides,
});

test('deriveOpenDesignOriginFromHostname maps prod, staging, non-prod, and loopback hosts cleanly', () => {
  // Prod OpenDesign domains
  assert.equal(deriveOpenDesignOriginFromHostname('apps.open-design.ai'), 'https://open-design.ai');
  assert.equal(deriveOpenDesignOriginFromHostname('motion.open-design.ai'), 'https://open-design.ai');
  assert.equal(deriveOpenDesignOriginFromHostname('open-design.ai'), 'https://open-design.ai');

  // Staging subdomain under open-design.ai
  assert.equal(deriveOpenDesignOriginFromHostname('staging.open-design.ai'), 'https://staging.open-design.ai');
  assert.equal(deriveOpenDesignOriginFromHostname('motion.staging.open-design.ai'), 'https://staging.open-design.ai');

  // Non-prod multi-label domain (openmotion.<domain> / *.open-design.<domain>)
  assert.equal(deriveOpenDesignOriginFromHostname('openmotion.example.net'), 'https://open-design.example.net');
  assert.equal(deriveOpenDesignOriginFromHostname('pr-42.openmotion.example.net'), 'https://open-design.example.net');
  assert.equal(deriveOpenDesignOriginFromHostname('motion.open-design.example.net'), 'https://open-design.example.net');
  assert.equal(deriveOpenDesignOriginFromHostname('open-design.example.net'), 'https://open-design.example.net');

  // Loopback, IP literals, single-label, openmotion.ai, and unrelated hosts fall back to prod
  assert.equal(deriveOpenDesignOriginFromHostname('localhost'), DEFAULT_OPENDESIGN_ORIGIN);
  assert.equal(deriveOpenDesignOriginFromHostname('127.0.0.1'), DEFAULT_OPENDESIGN_ORIGIN);
  assert.equal(deriveOpenDesignOriginFromHostname('::1'), DEFAULT_OPENDESIGN_ORIGIN);
  assert.equal(deriveOpenDesignOriginFromHostname('openmotion.ai'), DEFAULT_OPENDESIGN_ORIGIN);
  assert.equal(deriveOpenDesignOriginFromHostname('studio.unrelated.com'), DEFAULT_OPENDESIGN_ORIGIN);
  assert.equal(deriveOpenDesignOriginFromHostname(''), DEFAULT_OPENDESIGN_ORIGIN);
});

test('deriveOpenDesignConsoleUrlFromOrigin and deriveOpenDesignPricingOrigin honor precedence', () => {
  assert.equal(deriveOpenDesignConsoleUrlFromOrigin('https://openmotion.example.net'), 'https://open-design.example.net/cloud');
  assert.equal(deriveOpenDesignConsoleUrlFromOrigin('https://apps.open-design.ai'), DEFAULT_OPENDESIGN_CONSOLE_URL);
  assert.equal(deriveOpenDesignConsoleUrlFromOrigin('http://127.0.0.1:4173'), DEFAULT_OPENDESIGN_CONSOLE_URL);
  assert.equal(deriveOpenDesignConsoleUrlFromOrigin('not-a-url'), DEFAULT_OPENDESIGN_CONSOLE_URL);

  assert.equal(
    deriveOpenDesignPricingOrigin({
      pricingUrl: 'https://pricing.example.net/pricing',
      consoleUrl: 'https://open-design.example.net/cloud',
      currentOrigin: 'https://openmotion.other.net',
    }),
    'https://pricing.example.net',
  );
  assert.equal(
    deriveOpenDesignPricingOrigin({
      consoleUrl: 'https://open-design.example.net/cloud',
      currentOrigin: 'https://openmotion.other.net',
    }),
    'https://open-design.example.net',
  );
  assert.equal(
    deriveOpenDesignPricingOrigin({
      currentOrigin: 'https://openmotion.example.net',
    }),
    'https://open-design.example.net',
  );
});

test('parseConfig derives OPENDESIGN_CONSOLE_URL from APP_PUBLIC_ORIGIN unless explicitly overridden', () => {
  // Default localhost -> prod console
  assert.equal(parseConfig(baseDevEnv()).OPENDESIGN_CONSOLE_URL, 'https://open-design.ai/cloud');

  // Prod APP_PUBLIC_ORIGIN -> prod console
  assert.equal(
    parseConfig(baseDevEnv({ APP_PUBLIC_ORIGIN: 'https://apps.open-design.ai' })).OPENDESIGN_CONSOLE_URL,
    'https://open-design.ai/cloud',
  );

  // Non-prod APP_PUBLIC_ORIGIN without explicit OPENDESIGN_CONSOLE_URL -> derived matching console
  assert.equal(
    parseConfig(baseDevEnv({ APP_PUBLIC_ORIGIN: 'https://openmotion.example.net' })).OPENDESIGN_CONSOLE_URL,
    'https://open-design.example.net/cloud',
  );

  // Explicit OPENDESIGN_CONSOLE_URL override always wins
  assert.equal(
    parseConfig(
      baseDevEnv({
        APP_PUBLIC_ORIGIN: 'https://openmotion.example.net',
        OPENDESIGN_CONSOLE_URL: 'https://custom-console.example.org/cloud',
      }),
    ).OPENDESIGN_CONSOLE_URL,
    'https://custom-console.example.org/cloud',
  );
});
