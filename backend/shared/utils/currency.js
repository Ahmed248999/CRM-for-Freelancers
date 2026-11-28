// Shared ExchangeRate-API + Amazon DynamoDB 24-hour TTL Cache Module.
// Single source of truth imported by both pipeline-lambda and reminders-dashboard-lambda.
// Fetches live currency rates with a 5-second timeout using the API key from AWS Secrets Manager,
// caches rates in DynamoDB (ExchangeRatesCache) for 24 hours, and gracefully falls back to
// stale DynamoDB cache or offline baseline reference rates if the external API is unreachable.

import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { getExchangeRateApiKey } from '../config/secrets.js';
import { getEnvNumber, getEnvString, getValidHttpUrl } from '../config/env.js';

const TABLE_NAME = getEnvString('DYNAMODB_RATES_TABLE', 'ExchangeRatesCache');
const TIMEOUT_MS = Math.max(1000, getEnvNumber('EXCHANGE_RATE_TIMEOUT_MS', 5000));
const TTL_SECONDS = Math.max(60, getEnvNumber('EXCHANGE_RATE_TTL_SECONDS', 86400));

// In-process mirror used when running locally without Floci DynamoDB
const memoryCache = new Map();

// Offline baseline reference rates relative to USD (used ONLY if both ExchangeRate-API and DynamoDB are unavailable)
const BASELINE_USD_RATES = {
  USD: 1.0,
  EUR: 0.92,
  GBP: 0.79,
  CAD: 1.36,
  AUD: 1.53,
  JPY: 152.0,
  CHF: 0.88,
  EGP: 48.5,
  AED: 3.6725,
  SAR: 3.75,
  INR: 83.5,
  BRL: 5.05,
  SGD: 1.34,
  NZD: 1.66,
  SEK: 10.6,
  NOK: 10.8,
  DKK: 6.86,
  PLN: 3.98,
  MXN: 17.1,
  ZAR: 18.6,
};

let ddbDocClient = null;

function isAwsDynamoEnabled() {
  return Boolean(getValidHttpUrl('AWS_ENDPOINT_URL', '') || process.env.AWS_LAMBDA_FUNCTION_NAME);
}

function getDynamoDocClient() {
  if (!ddbDocClient) {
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
    const baseClient = new DynamoDBClient(config);
    ddbDocClient = DynamoDBDocumentClient.from(baseClient, {
      marshallOptions: { removeUndefinedValues: true },
    });
  }
  return ddbDocClient;
}

function buildBaselineRatesFor(baseCurrency) {
  const baseInUsd = BASELINE_USD_RATES[baseCurrency] || 1.0;
  const rates = {};
  for (const [code, usdRate] of Object.entries(BASELINE_USD_RATES)) {
    rates[code] = Number((usdRate / baseInUsd).toFixed(6));
  }
  rates[baseCurrency] = 1;
  return rates;
}

async function readCachedRates(baseCurrency, logger) {
  if (isAwsDynamoEnabled()) {
    try {
      const client = getDynamoDocClient();
      const res = await client.send(
        new GetCommand({
          TableName: TABLE_NAME,
          Key: { base_currency: baseCurrency },
        })
      );
      if (res.Item && res.Item.rates) {
        return { item: res.Item, source: 'dynamodb_cache' };
      }
    } catch (err) {
      logger?.warn('dynamodb.cache_read_failed', {
        table: TABLE_NAME,
        baseCurrency,
        errorName: err?.name || 'Error',
      });
    }
  }

  const memItem = memoryCache.get(baseCurrency);
  if (memItem && memItem.rates) {
    return { item: memItem, source: 'memory_cache' };
  }

  return null;
}

async function writeCachedRates(item, logger) {
  memoryCache.set(item.base_currency, item);

  if (!isAwsDynamoEnabled()) {
    return;
  }

  try {
    const client = getDynamoDocClient();
    await client.send(
      new PutCommand({
        TableName: TABLE_NAME,
        Item: item,
      })
    );
  } catch (err) {
    logger?.warn('dynamodb.cache_write_failed', {
      table: TABLE_NAME,
      baseCurrency: item.base_currency,
      errorName: err?.name || 'Error',
    });
  }
}

async function fetchLiveRates(baseCurrency, apiKey, logger) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const endpoint = `https://v6.exchangerate-api.com/v6/${encodeURIComponent(apiKey)}/latest/${encodeURIComponent(baseCurrency)}`;

  try {
    const response = await fetch(endpoint, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });

    if (!response.ok) {
      logger?.warn('exchangerate_api.http_error', {
        baseCurrency,
        status: response.status,
      });
      return null;
    }

    const data = await response.json();
    if (data?.result !== 'success' || !data?.conversion_rates || typeof data.conversion_rates !== 'object') {
      logger?.warn('exchangerate_api.unexpected_payload', { baseCurrency });
      return null;
    }

    return data.conversion_rates;
  } catch (err) {
    logger?.warn('exchangerate_api.fetch_failed', {
      baseCurrency,
      errorName: err?.name || 'Error',
    });
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolves conversion rates for `baseCurrency`:
 * 1. Fresh DynamoDB (or local memory) cache within 24h TTL -> immediate return
 * 2. Live ExchangeRate-API (5s timeout, key from AWS Secrets Manager) -> persist to DynamoDB
 * 3. Graceful fallback to stale DynamoDB cache -> or in-memory baseline reference rates
 */
export async function getExchangeRates(baseCurrency = 'USD', logger) {
  const base = String(baseCurrency || 'USD').toUpperCase();
  const nowEpoch = Math.floor(Date.now() / 1000);

  const cached = await readCachedRates(base, logger);
  if (cached && Number(cached.item.expires_at) > nowEpoch) {
    return {
      baseCurrency: base,
      rates: cached.item.rates,
      source: cached.source,
      fetchedAt: cached.item.fetched_at,
    };
  }

  const apiKey = await getExchangeRateApiKey(logger);
  if (apiKey) {
    const liveRates = await fetchLiveRates(base, apiKey, logger);
    if (liveRates) {
      const item = {
        base_currency: base,
        rates: liveRates,
        fetched_at: new Date().toISOString(),
        expires_at: nowEpoch + TTL_SECONDS,
      };
      await writeCachedRates(item, logger);
      return {
        baseCurrency: base,
        rates: liveRates,
        source: 'exchangerate_api',
        fetchedAt: item.fetched_at,
      };
    }
  }

  if (cached && cached.item?.rates) {
    logger?.info('currency.using_stale_cache', { baseCurrency: base });
    return {
      baseCurrency: base,
      rates: cached.item.rates,
      source: cached.source === 'dynamodb_cache' ? 'dynamodb_stale_fallback' : 'memory_stale_fallback',
      fetchedAt: cached.item.fetched_at,
    };
  }

  // Keep baseline reference rates in memory only so configuring a live API key takes effect immediately
  const baseline = buildBaselineRatesFor(base);
  const fetchedAt = new Date().toISOString();
  return {
    baseCurrency: base,
    rates: baseline,
    source: 'baseline_fallback',
    fetchedAt,
  };
}

/**
 * Converts `amount` from `fromCurrency` into `targetBaseCurrency`.
 * `rates` maps `1 targetBaseCurrency -> X fromCurrency`.
 */
export function convertToBaseCurrency(amount, fromCurrency, targetBaseCurrency, rates) {
  const numericAmount = Number(amount || 0);
  const from = String(fromCurrency || targetBaseCurrency).toUpperCase();
  const target = String(targetBaseCurrency || 'USD').toUpperCase();

  if (from === target) {
    return Math.round(numericAmount * 100) / 100;
  }

  const rate = Number(rates?.[from]);
  if (!Number.isFinite(rate) || rate <= 0) {
    return Math.round(numericAmount * 100) / 100;
  }

  return Math.round((numericAmount / rate) * 100) / 100;
}
