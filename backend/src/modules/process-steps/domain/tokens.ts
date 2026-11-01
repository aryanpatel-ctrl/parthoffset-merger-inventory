export { hashOf, isSecret, newSecret } from '../../../core/links/secrets';

/** Where the vendor's tracking page is (the mailer puts the site's address in front) */
export const linkPathOf = (tenantCode: string, rawToken: string): string => `/public/process-step/${encodeURIComponent(tenantCode)}/${rawToken}`;
