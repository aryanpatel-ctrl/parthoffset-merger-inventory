/**
 * Test servers only (the current app's mailGuard.js): when MAIL_ALLOWED_RECIPIENTS is set, an email goes only to
 * those addresses; a "+tag" of an allowed address counts as it (patelaryan2707+store@gmail.com lands in
 * patelaryan2707@gmail.com). Every other to / cc / bcc address is dropped before sending; when only a cc is left, it
 * becomes the "to"; an email left with nobody to go to is not sent at all (recorded as not sent with BLOCKED_MESSAGE,
 * never tried again). Not set (the real factory): nothing changes. The outbound service calls it when a message is
 * recorded and again just before it is sent.
 */

/** The reason recorded for an email not sent because nobody on it is allowed here (the current app's wording) */
export const BLOCKED_MESSAGE = 'Not sent: no recipient is on this server\'s allowed list (MAIL_ALLOWED_RECIPIENTS)';

const ADDRESS = /[^\s<>,;"']+@[^\s<>,;"']+\.[^\s<>,;"']+/g;

/** The mailbox an address delivers to: lower case, its "+tag" taken off (patelaryan2707+store@gmail.com → patelaryan2707@gmail.com) */
export const mailboxOf = (address: string): string => {
  const [local, domain] = String(address).trim().toLowerCase().split('@');
  return `${(local ?? '').split('+')[0]}@${domain ?? ''}`;
};

/** Every address in a recipient field: a string ("patelaryan2707@gmail.com, Name <hetnpatel2004@gmail.com>") or a list of them */
const addressesOf = (value: string | string[] | null | undefined): string[] => (Array.isArray(value) ? value : [value])
  .flatMap((v) => String(v || '').match(ADDRESS) || []);

export interface Guarded {
  to: string[];
  cc: string[];
  bcc: string[];
  /** The addresses dropped (as they were written) */
  blocked: string[];
  /** No allowed address left: do not send */
  nobody: boolean;
}

/**
 * The recipients an email may go to on this server; `allowed`: the server's list (lower case, from the settings),
 * empty when every address is allowed
 */
export const guardRecipients = (
  { to, cc, bcc }: { to?: string | string[] | null; cc?: string | string[] | null; bcc?: string | string[] | null },
  allowed: readonly string[],
): Guarded => {
  if (!allowed.length) return { to: addressesOf(to), cc: addressesOf(cc), bcc: addressesOf(bcc), blocked: [], nobody: !addressesOf(to).length && !addressesOf(bcc).length };
  const list = allowed.map((a) => a.trim().toLowerCase());
  const blocked: string[] = [];
  const keep = (value: string | string[] | null | undefined) => addressesOf(value).filter((a) => {
    if (list.includes(mailboxOf(a))) return true;
    blocked.push(a);
    return false;
  });
  let keptTo = keep(to);
  let keptCc = keep(cc);
  const keptBcc = keep(bcc);
  if (!keptTo.length && keptCc.length) [keptTo, keptCc] = [[keptCc[0]], keptCc.slice(1)];
  return { to: keptTo, cc: keptCc, bcc: keptBcc, blocked, nobody: !keptTo.length && !keptBcc.length };
};
