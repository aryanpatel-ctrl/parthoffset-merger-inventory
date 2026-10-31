export { hashOf, isSecret, newSecret, sameDevice } from '../../../core/links/secrets';

/**
 * Where the client's approval page is (the mailer puts the site's address in front): the website's page
 * /public/art-work/approval/<ArtWork id>, as the current app's links (the screens' route, ArtWorkApprovalPage), the
 * ArtWork's id in the screens' 24-hex form (its UUID's first 24 hex characters, as src/compat/compat-ids.ts legacyId),
 * the company and the link's secret in the query. The page asks /api/public/art-work/approval/<id>?company=&token=
 * (the compat layer), which reads the platform's /api/public/art-work/<company>/<token>.
 */
export const linkPathOf = (tenantCode: string, rawToken: string, artworkId: string): string =>
  `/public/art-work/approval/${artworkId.replace(/-/g, '').slice(0, 24).toLowerCase()}?company=${encodeURIComponent(tenantCode)}&token=${rawToken}`;
