export { hashOf, isSecret, newSecret, sameDevice } from '../../../core/links/secrets';

/** Where the client's approval page is (the mailer puts the site's address in front) */
export const linkPathOf = (tenantCode: string, rawToken: string): string => `/public/art-work/approval/${encodeURIComponent(tenantCode)}/${rawToken}`;
