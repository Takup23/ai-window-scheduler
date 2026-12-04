import { PROVIDER_IDS, type ProviderId } from '../../config/schema.js';

export class UserError extends Error {}

export function parseProviderId(value: string | undefined): ProviderId | undefined {
  if (value === undefined) return undefined;
  const v = value.toLowerCase();
  if ((PROVIDER_IDS as readonly string[]).includes(v)) return v as ProviderId;
  throw new UserError(`Unknown provider "${value}". Supported: ${PROVIDER_IDS.join(', ')}.`);
}
