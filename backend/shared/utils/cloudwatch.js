// AWS CloudWatch Logs Storage & Retrieval Service (Floci & AWS compatible).
// Stores sanitized structured JSON logs in CloudWatch Log Groups (/aws/lambda/<service>)
// with a bounded in-memory ring buffer fallback for offline local development, and
// retrieves logs via FilterLogEvents (with DescribeLogStreams + GetLogEvents fallback).

import crypto from 'node:crypto';
import {
  CloudWatchLogsClient,
  CreateLogGroupCommand,
  CreateLogStreamCommand,
  DescribeLogStreamsCommand,
  FilterLogEventsCommand,
  GetLogEventsCommand,
  PutLogEventsCommand,
} from '@aws-sdk/client-cloudwatch-logs';
import { getEnvBool, getEnvString, getValidHttpUrl } from '../config/env.js';

export const ALLOWED_LOG_SERVICES = [
  'pipeline-lambda',
  'clients-auth-lambda',
  'reminders-dashboard-lambda',
  'local-api-gateway',
];

const ALLOWED_SERVICE_SET = new Set(ALLOWED_LOG_SERVICES);
const MAX_MEMORY_LOGS = 500;
const INSTANCE_ID = crypto.randomBytes(4).toString('hex');

const memoryBuffer = [];
const ensuredGroups = new Set();
const ensuredStreams = new Set();
const pendingWrites = new Set();

let cwClient = null;
let cachedEndpoint = null;

export function getLogGroupPrefix() {
  const prefix = getEnvString('CLOUDWATCH_LOG_GROUP_PREFIX', '/aws/lambda').replace(/\/+$/, '');
  return prefix.startsWith('/') ? prefix : `/${prefix}`;
}

export function getLogGroupName(serviceName) {
  const safeService = ALLOWED_SERVICE_SET.has(serviceName) ? serviceName : 'local-api-gateway';
  return `${getLogGroupPrefix()}/${safeService}`;
}

export function getCurrentStreamName() {
  const day = new Date().toISOString().slice(0, 10);
  return `${day}/${INSTANCE_ID}`;
}

export function isCloudWatchEnabled() {
  if (getEnvBool('CLOUDWATCH_DISABLED', false)) {
    return false;
  }
  return Boolean(
    getValidHttpUrl('AWS_ENDPOINT_URL', '') ||
      process.env.AWS_LAMBDA_FUNCTION_NAME ||
      getEnvBool('CLOUDWATCH_ENABLED', false)
  );
}

function getCloudWatchClient() {
  const endpoint = getValidHttpUrl('AWS_ENDPOINT_URL', '');
  if (!cwClient || cachedEndpoint !== endpoint) {
    const config = {
      region: getEnvString('AWS_REGION', 'us-east-1'),
    };
    if (endpoint) {
      config.endpoint = endpoint;
      config.credentials = {
        accessKeyId: getEnvString('AWS_ACCESS_KEY_ID', 'test'),
        secretAccessKey: getEnvString('AWS_SECRET_ACCESS_KEY', 'test'),
      };
    }
    cwClient = new CloudWatchLogsClient(config);
    cachedEndpoint = endpoint;
    ensuredGroups.clear();
    ensuredStreams.clear();
  }
  return cwClient;
}

async function ensureLogStream(client, logGroupName, logStreamName) {
  if (!ensuredGroups.has(logGroupName)) {
    try {
      await client.send(new CreateLogGroupCommand({ logGroupName }));
    } catch (err) {
      if (err?.name !== 'ResourceAlreadyExistsException') {
        throw err;
      }
    }
    ensuredGroups.add(logGroupName);
  }

  const streamKey = `${logGroupName}::${logStreamName}`;
  if (!ensuredStreams.has(streamKey)) {
    try {
      await client.send(new CreateLogStreamCommand({ logGroupName, logStreamName }));
    } catch (err) {
      if (err?.name !== 'ResourceAlreadyExistsException') {
        throw err;
      }
    }
    ensuredStreams.add(streamKey);
  }
}

async function putSingleLogEvent(serviceName, payload) {
  const client = getCloudWatchClient();
  const logGroupName = getLogGroupName(serviceName);
  const logStreamName = getCurrentStreamName();

  await ensureLogStream(client, logGroupName, logStreamName);

  const timestamp = payload?.timestamp ? Date.parse(payload.timestamp) || Date.now() : Date.now();
  await client.send(
    new PutLogEventsCommand({
      logGroupName,
      logStreamName,
      logEvents: [
        {
          timestamp,
          message: JSON.stringify(payload),
        },
      ],
    })
  );
}

/**
 * Stores a pre-sanitized log payload in the in-memory ring buffer and,
 * when Floci or AWS CloudWatch is configured, asynchronously ships it to CloudWatch Logs.
 */
export function recordLogEvent(serviceName, sanitizedPayload) {
  const safeService = ALLOWED_SERVICE_SET.has(serviceName) ? serviceName : 'local-api-gateway';
  const entry = {
    ...sanitizedPayload,
    service: safeService,
    logGroupName: getLogGroupName(safeService),
  };

  memoryBuffer.push(entry);
  if (memoryBuffer.length > MAX_MEMORY_LOGS) {
    memoryBuffer.splice(0, memoryBuffer.length - MAX_MEMORY_LOGS);
  }

  if (!isCloudWatchEnabled()) {
    return;
  }

  const writePromise = putSingleLogEvent(safeService, entry).catch(() => {
    // Intentionally silent to prevent recursive logging loops if CloudWatch is unreachable
  });

  pendingWrites.add(writePromise);
  writePromise.finally(() => {
    pendingWrites.delete(writePromise);
  });
}

/**
 * Waits for in-flight CloudWatch PutLogEvents calls to complete (used before Lambda exits & in tests).
 */
export async function flushCloudWatchLogs(timeoutMs = 2000) {
  if (pendingWrites.size === 0) return;
  const tasks = Array.from(pendingWrites);
  await Promise.race([
    Promise.allSettled(tasks),
    new Promise((resolve) => setTimeout(resolve, Math.max(100, timeoutMs))),
  ]);
}

function parseRawEvent(rawEvent, logGroupName, sanitizeFn) {
  let parsed = null;
  if (typeof rawEvent?.message === 'string') {
    try {
      parsed = JSON.parse(rawEvent.message);
    } catch {
      parsed = { message: rawEvent.message };
    }
  }
  const base = parsed && typeof parsed === 'object' ? parsed : { message: String(rawEvent?.message || '') };
  const sanitized = typeof sanitizeFn === 'function' ? sanitizeFn(base) : base;
  return {
    timestamp: sanitized.timestamp || (rawEvent?.timestamp ? new Date(rawEvent.timestamp).toISOString() : new Date().toISOString()),
    level: sanitized.level || 'info',
    service: sanitized.service || logGroupName.split('/').pop() || 'unknown',
    event: sanitized.event || 'log.entry',
    logGroupName,
    logStreamName: rawEvent?.logStreamName || null,
    ...sanitized,
  };
}

async function readGroupFromCloudWatch(client, logGroupName, { limit, startTime, sanitizeFn }) {
  try {
    const res = await client.send(
      new FilterLogEventsCommand({
        logGroupName,
        limit: Math.min(200, Math.max(limit * 2, 50)),
        ...(startTime ? { startTime } : {}),
      })
    );
    return (res.events || []).map((ev) => parseRawEvent(ev, logGroupName, sanitizeFn));
  } catch (err) {
    if (err?.name === 'ResourceNotFoundException') {
      return [];
    }
    // Fallback to DescribeLogStreams + GetLogEvents for emulators with partial FilterLogEvents support
    try {
      const streamsRes = await client.send(
        new DescribeLogStreamsCommand({
          logGroupName,
          orderBy: 'LastEventTime',
          descending: true,
          limit: 5,
        })
      );
      const collected = [];
      for (const stream of streamsRes.logStreams || []) {
        const eventsRes = await client.send(
          new GetLogEventsCommand({
            logGroupName,
            logStreamName: stream.logStreamName,
            limit: Math.min(100, limit),
            startFromHead: false,
            ...(startTime ? { startTime } : {}),
          })
        );
        for (const ev of eventsRes.events || []) {
          collected.push(parseRawEvent({ ...ev, logStreamName: stream.logStreamName }, logGroupName, sanitizeFn));
        }
      }
      return collected;
    } catch {
      return null;
    }
  }
}

function filterAndSortLogs(logs, { level, event, limit }) {
  return logs
    .filter((entry) => {
      if (level && entry.level !== level) return false;
      if (event && entry.event !== event) return false;
      return true;
    })
    .sort((a, b) => Date.parse(b.timestamp || 0) - Date.parse(a.timestamp || 0))
    .slice(0, limit);
}

/**
 * Retrieves sanitized logs from AWS CloudWatch Logs (when configured) or
 * from the in-memory ring buffer fallback in offline local mode.
 */
export async function retrieveCloudWatchLogs({
  service = 'all',
  level = null,
  event = null,
  limit = 50,
  startTime = null,
  sanitizeFn = null,
} = {}) {
  const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));
  const targetServices =
    service && service !== 'all' && ALLOWED_SERVICE_SET.has(service)
      ? [service]
      : ALLOWED_LOG_SERVICES;
  const targetGroups = targetServices.map((svc) => getLogGroupName(svc));

  if (isCloudWatchEnabled()) {
    await flushCloudWatchLogs(1500);
    const client = getCloudWatchClient();
    const results = await Promise.all(
      targetGroups.map((group) =>
        readGroupFromCloudWatch(client, group, { limit: safeLimit, startTime, sanitizeFn })
      )
    );

    const anySucceeded = results.some((r) => Array.isArray(r));
    if (anySucceeded) {
      const merged = results.filter(Array.isArray).flat();
      if (merged.length > 0) {
        return {
          source: 'cloudwatch',
          log_groups: targetGroups,
          logs: filterAndSortLogs(merged, { level, event, limit: safeLimit }),
        };
      }
      // If CloudWatch is reachable and groups exist (even if empty), return cloudwatch source
      return {
        source: 'cloudwatch',
        log_groups: targetGroups,
        logs: [],
      };
    }
  }

  const memFiltered = memoryBuffer
    .filter((entry) => targetServices.includes(entry.service))
    .filter((entry) => (!startTime ? true : Date.parse(entry.timestamp || 0) >= startTime))
    .map((entry) => (typeof sanitizeFn === 'function' ? sanitizeFn(entry) : entry));

  return {
    source: 'memory_buffer',
    log_groups: targetGroups,
    logs: filterAndSortLogs(memFiltered, { level, event, limit: safeLimit }),
  };
}
