import * as Joi from 'joi';
import { ZonedClock } from 'src/shared/whatsapp/zoned-clock';

export const configValidationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),
  PORT: Joi.number().default(3001),
  FRONTEND_URL: Joi.string().uri().default('http://localhost:3000'),
  // Salida HTTP (anti-SSRF): en producción se bloquean hosts internos salvo estas excepciones.
  OUTBOUND_ALLOW_PRIVATE_HOSTS: Joi.string().valid('true', 'false').optional(),
  OUTBOUND_ALLOWED_HOSTS: Joi.string().allow('').optional(),
  // Saltos de proxy de confianza (Railway = 1) para leer la IP real del cliente.
  TRUST_PROXY_HOPS: Joi.number().integer().min(0).default(0),

  JWT_SECRET: Joi.string().min(32).required(),

  // Registro de tenants: cerrado por defecto. Para crear el primero, usar
  // REGISTRATION_TOKEN en el header x-registration-token.
  ALLOW_PUBLIC_REGISTRATION: Joi.boolean().default(false),
  REGISTRATION_TOKEN: Joi.string().min(24).optional(),
  LINE_AUTO_ADOPT: Joi.boolean().default(false),
  SPECIALISTS_ENABLED: Joi.boolean().default(false),
  BOT_TURNS_QUEUE_ENABLED: Joi.boolean().default(false),
  PENDING_SWEEPER_ENABLED: Joi.boolean().default(false),
  BOT_TURNS_CONCURRENCY: Joi.number().integer().min(1).max(200).default(20),
  SPECIALISTS_PASSPORT_TTL_MINUTES: Joi.number()
    .integer()
    .min(1)
    .max(1440)
    .default(60),
  SPECIALISTS_GROUNDING_TIMEOUT_MS: Joi.number()
    .integer()
    .min(500)
    .max(15000)
    .default(5000),
  SPECIALISTS_RETENTION_DAYS: Joi.number()
    .integer()
    .min(1)
    .max(3650)
    .default(90),
  SPECIALISTS_DRY_RUN_PER_MINUTE: Joi.number()
    .integer()
    .min(1)
    .max(600)
    .default(10),
  IMAGE_PREFETCH_ENABLED: Joi.boolean().default(true),
  AUDIO_MAX_SECONDS: Joi.number().integer().min(5).max(900).default(120),
  IMAGE_PREFETCH_SETTLE_MS: Joi.number()
    .integer()
    .min(0)
    .max(10000)
    .default(1500),
  IMAGE_DOWNLOAD_TIMEOUT_MS: Joi.number()
    .integer()
    .min(1000)
    .max(60000)
    .default(10000),
  SPECIALISTS_REVIEW_ALERT_THROTTLE_MINUTES: Joi.number()
    .integer()
    .min(1)
    .max(1440)
    .default(30),
  SPECIALISTS_PRICE_TABLE: Joi.string().allow('').optional(),
  QUEUE_DISCONNECT_WAIT_MS: Joi.number().integer().min(0).default(21600000),
  QUEUE_DISCONNECT_POLL_MS: Joi.number().integer().min(100).default(30000),

  DATABASE_URL: Joi.string().required(),

  REDIS_HOST: Joi.string().default('localhost'),
  REDIS_PORT: Joi.number().default(6379),
  REDIS_PASSWORD: Joi.string().optional(),

  DEFAULT_TENANT_ID: Joi.string().default('default'),

  RESEND_API_KEY: Joi.string().optional(),
  RESEND_FROM_EMAIL: Joi.string().email().optional(),
  RESEND_FROM_NAME: Joi.string().optional(),

  SMTP_HOST: Joi.string().optional(),
  SMTP_PORT: Joi.number().default(587),
  SMTP_USER: Joi.string().optional(),
  SMTP_PASS: Joi.string().optional(),
  SMTP_FROM_EMAIL: Joi.string().email().optional(),
  OPS_ALERT_EMAILS: Joi.string().allow('').optional(),
  SMTP_FROM_NAME: Joi.string().optional(),

  WA_CHANNEL_MODE: Joi.string()
    .valid('baileys', 'greenapi', 'walink')
    .default('baileys'),
  warmupLevel: Joi.string()
    .valid('FRESH', 'NORMAL', 'TRUSTED')
    .default('NORMAL'),
  WA_SESSION_PATH: Joi.string().default('./baileys_session'),
  WA_TIMEZONE: Joi.string()
    .default('America/Bogota')
    .custom((value: string, helpers) =>
      ZonedClock.isValidTimeZone(value) ? value : helpers.error('any.invalid'),
    )
    .messages({ 'any.invalid': 'WA_TIMEZONE debe ser una zona IANA válida' }),
  GREEN_API_INSTANCE_ID: Joi.string().optional(),
  GREEN_API_TOKEN: Joi.string().optional(),

  INTEGRATION_ENCRYPTION_KEY: Joi.string().hex().length(64).required(),
  // Firma los jobs de la cola; sin él la firma no protegía nada.
  WEBHOOK_SIGNING_SECRET: Joi.string().min(16).required(),

  QUEUE_MAX_ATTEMPTS: Joi.number().default(5),
  QUEUE_BACKOFF_DELAY: Joi.number().default(120000),

  MESSAGING_MAX_FILE_UPLOAD_ROWS: Joi.number().default(5000),
});

export interface AppConfig {
  app: {
    nodeEnv: string;
    port: number;
    frontendUrl: string;
  };
  jwt: {
    secret: string;
  };
  auth: {
    allowPublicRegistration: boolean;
    registrationToken?: string;
  };
  channels: {
    lineAutoAdopt: boolean;
  };
  imagePrefetch: {
    enabled: boolean;
    settleMs: number;
    downloadTimeoutMs: number;
  };
  audio: {
    maxSeconds: number;
  };
  specialists: {
    enabled: boolean;
    retentionDays: number;
    passportTtlMinutes: number;
    groundingTimeoutMs: number;
    dryRunPerMinute: number;
    reviewAlertThrottleMinutes: number;
    priceTable?: string;
  };
  database: {
    url: string;
  };
  redis: {
    host: string;
    port: number;
    password?: string;
  };
  tenant: {
    defaultId: string;
  };
  resend: {
    apiKey: string;
    fromEmail: string;
    fromName: string;
  };
  smtp: {
    host: string;
    port: number;
    user: string;
    pass: string;
    fromEmail: string;
    fromName: string;
  };
  alerts: {
    opsEmails: string[];
  };
  whatsapp: {
    channelMode: 'baileys' | 'greenapi' | 'walink';
    warmupLevel: string;
    greenApiInstanceId: string;
    greenApiToken: string;
    sessionPath: string;
    timeZone: string;
  };
  webhook: {
    encryptionKey: string;
    signingSecret: string;
  };
  botTurns: {
    enabled: boolean;
    concurrency: number;
  };
  queue: {
    maxAttempts: number;
    backoffDelay: number;
    disconnectWaitMs: number;
    disconnectPollMs: number;
  };
  messaging: {
    maxFileUploadRows: number;
  };
}

export const configFactory = (): AppConfig => ({
  app: {
    nodeEnv: process.env.NODE_ENV ?? '',
    port: parseInt(process.env.PORT ?? '3001', 10),
    frontendUrl: process.env.FRONTEND_URL ?? 'http://localhost:3000',
  },
  jwt: {
    secret: process.env.JWT_SECRET ?? '',
  },
  auth: {
    allowPublicRegistration: process.env.ALLOW_PUBLIC_REGISTRATION === 'true',
    registrationToken: process.env.REGISTRATION_TOKEN || undefined,
  },
  channels: {
    lineAutoAdopt: process.env.LINE_AUTO_ADOPT === 'true',
  },
  audio: {
    maxSeconds: parseInt(process.env.AUDIO_MAX_SECONDS ?? '120', 10),
  },
  imagePrefetch: {
    enabled: process.env.IMAGE_PREFETCH_ENABLED !== 'false',
    settleMs: parseInt(process.env.IMAGE_PREFETCH_SETTLE_MS ?? '1500', 10),
    downloadTimeoutMs: parseInt(
      process.env.IMAGE_DOWNLOAD_TIMEOUT_MS ?? '10000',
      10,
    ),
  },
  specialists: {
    enabled: process.env.SPECIALISTS_ENABLED === 'true',
    retentionDays: parseInt(process.env.SPECIALISTS_RETENTION_DAYS ?? '90', 10),
    passportTtlMinutes: parseInt(
      process.env.SPECIALISTS_PASSPORT_TTL_MINUTES ?? '60',
      10,
    ),
    groundingTimeoutMs: parseInt(
      process.env.SPECIALISTS_GROUNDING_TIMEOUT_MS ?? '5000',
      10,
    ),
    dryRunPerMinute: parseInt(
      process.env.SPECIALISTS_DRY_RUN_PER_MINUTE ?? '10',
      10,
    ),
    reviewAlertThrottleMinutes: parseInt(
      process.env.SPECIALISTS_REVIEW_ALERT_THROTTLE_MINUTES ?? '30',
      10,
    ),
    priceTable: process.env.SPECIALISTS_PRICE_TABLE,
  },
  database: {
    url: process.env.DATABASE_URL ?? '',
  },
  redis: {
    host: process.env.REDIS_HOST ?? '',
    port: parseInt(process.env.REDIS_PORT ?? '6379', 10),
    password: process.env.REDIS_PASSWORD || undefined,
  },
  tenant: {
    defaultId: process.env.DEFAULT_TENANT_ID ?? '',
  },
  resend: {
    apiKey: process.env.RESEND_API_KEY ?? '',
    fromEmail: process.env.RESEND_FROM_EMAIL ?? '',
    fromName: process.env.RESEND_FROM_NAME ?? '',
  },
  smtp: {
    host: process.env.SMTP_HOST ?? '',
    port: parseInt(process.env.SMTP_PORT ?? '587', 10),
    user: process.env.SMTP_USER ?? '',
    pass: process.env.SMTP_PASS ?? '',
    fromEmail: process.env.SMTP_FROM_EMAIL ?? '',
    fromName: process.env.SMTP_FROM_NAME ?? '',
  },
  alerts: {
    opsEmails: (process.env.OPS_ALERT_EMAILS ?? '')
      .split(',')
      .map((email) => email.trim())
      .filter(Boolean),
  },
  whatsapp: {
    channelMode: process.env.WA_CHANNEL_MODE as
      | 'baileys'
      | 'greenapi'
      | 'walink',
    greenApiInstanceId: process.env.GREEN_API_INSTANCE_ID ?? '',
    warmupLevel: process.env.WA_WARMUP_LEVEL ?? 'NORMAL',
    greenApiToken: process.env.GREEN_API_TOKEN ?? '',
    sessionPath: process.env.WA_SESSION_PATH ?? './baileys_session',
    timeZone: process.env.WA_TIMEZONE ?? 'America/Bogota',
  },
  webhook: {
    encryptionKey: process.env.INTEGRATION_ENCRYPTION_KEY ?? '',
    signingSecret: process.env.WEBHOOK_SIGNING_SECRET ?? '',
  },
  botTurns: {
    enabled: process.env.BOT_TURNS_QUEUE_ENABLED?.toLowerCase() === 'true',
    concurrency: parseInt(process.env.BOT_TURNS_CONCURRENCY ?? '20', 10),
  },
  queue: {
    maxAttempts: parseInt(process.env.QUEUE_MAX_ATTEMPTS ?? '5', 10),
    backoffDelay: parseInt(process.env.QUEUE_BACKOFF_DELAY ?? '120000', 10),
    disconnectWaitMs: parseInt(
      process.env.QUEUE_DISCONNECT_WAIT_MS ?? '21600000',
      10,
    ),
    disconnectPollMs: parseInt(
      process.env.QUEUE_DISCONNECT_POLL_MS ?? '30000',
      10,
    ),
  },

  messaging: {
    maxFileUploadRows: parseInt(
      process.env.MESSAGING_MAX_FILE_UPLOAD_ROWS ?? '5000',
      10,
    ),
  },
});
