import * as Sentry from '@sentry/nextjs';
import { sentryBase } from './src/lib/sentry/options';

Sentry.init({ dsn: process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN, ...sentryBase });
