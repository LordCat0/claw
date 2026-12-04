import path from 'node:path';

export const packageDirectory = path.resolve('claw_modules');

export function getBackendURL() {
  return 'https://claw-backend.up.railway.app';
}

export function getClerkOAuthConfig() {
  return {
    issuer: 'https://clerk.claw.lordcat.dev',
    clientId: 'TTEmU1oWc9sZ89iW'
  };
}
