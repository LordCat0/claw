import { z } from 'zod';

const config = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.url(),
  CLERK_PUBLISHABLE_KEY: z.string().min(1),
  CLERK_SECRET_KEY: z.string().min(1),
  CLERK_OAUTH_CLIENT_ID: z.string().min(1),
  AWS_ENDPOINT_URL: z.url(),
  AWS_ACCESS_KEY_ID: z.string().min(1),
  AWS_SECRET_ACCESS_KEY: z.string().min(1),
  AWS_S3_BUCKET_NAME: z.string().min(1),
  AWS_DEFAULT_REGION: z.string().min(1).default('auto'),
  DISCORD_REPORT_WEBHOOK_URL: z.preprocess(
    value => value === '' ? undefined : value,
    z.url({ protocol: /^https$/ }).optional()
  )
}).safeParse(process.env);

if (!config.success) {
  const issues = config.error.issues.map(
    issue => `${issue.path.join('.')}: ${issue.message}`
  );
  console.error(`Invalid environment variables:\n${issues.join('\n')}`);
  process.exit(1);
}

export const env = {
  isRailway: !!process.env.RAILWAY_ENVIRONMENT_NAME,
  ...config.data
};
