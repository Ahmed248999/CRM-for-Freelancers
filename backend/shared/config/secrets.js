// AWS Secrets Manager loader with 5-minute in-memory caching for Floci / AWS Lambda.
// Loads EXCHANGE_RATE_API_KEY and SESSION_SECRET without ever logging secret values.

import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import { getEnvString, getValidHttpUrl, isPlaceholderValue } from './env.js';

const CACHE_TTL_MS = 5 * 60 * 1000;
const secretCache = new Map();

let smClient = null;

function getSecretsManagerClient() {
  if (!smClient) {
    const config = {
      region: getEnvString('AWS_REGION', 'us-east-1'),
    };
    const endpoint = getValidHttpUrl('AWS_ENDPOINT_URL', '');
    if (endpoint) {
      config.endpoint = endpoint;
      config.credentials = {
        accessKeyId: getEnvString('AWS_ACCESS_KEY_ID', 'test'),
        secretAccessKey: getEnvString('AWS_SECRET_ACCESS_KEY', 'test'),
      };
    }
    smClient = new SecretsManagerClient(config);
  }
  return smClient;
}

async function loadSecretValue({ secretName, jsonKey, envFallbackName, logger }) {
  const cached = secretCache.get(secretName);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  try {
    if (getValidHttpUrl('AWS_ENDPOINT_URL', '') || process.env.AWS_LAMBDA_FUNCTION_NAME) {
      const client = getSecretsManagerClient();
      const response = await client.send(new GetSecretValueCommand({ SecretId: secretName }));
      const raw = response.SecretString || '';
      let resolved = '';
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          resolved = typeof parsed[jsonKey] === 'string' ? parsed[jsonKey].trim() : '';
        } catch {
          resolved = raw.trim();
        }
      }
      if (resolved && !isPlaceholderValue(resolved)) {
        secretCache.set(secretName, { value: resolved, expiresAt: Date.now() + CACHE_TTL_MS });
        return resolved;
      }
    }
  } catch (err) {
    logger?.warn('secrets_manager.fallback', {
      secretName,
      errorName: err?.name || 'Error',
    });
  }

  const envValue = getEnvString(envFallbackName, '');
  if (envValue) {
    secretCache.set(secretName, { value: envValue, expiresAt: Date.now() + CACHE_TTL_MS });
    return envValue;
  }

  return '';
}

export async function getExchangeRateApiKey(logger) {
  const secretName = getEnvString('EXCHANGE_RATE_SECRET_NAME', 'freelancer-crm/exchangerate-api-key');
  return loadSecretValue({
    secretName,
    jsonKey: 'apiKey',
    envFallbackName: 'EXCHANGE_RATE_API_KEY',
    logger,
  });
}

export async function getSessionSecret(logger) {
  const secretName = getEnvString('SESSION_SECRET_NAME', 'freelancer-crm/session-secret');
  return loadSecretValue({
    secretName,
    jsonKey: 'sessionSecret',
    envFallbackName: 'SESSION_SECRET',
    logger,
  });
}
