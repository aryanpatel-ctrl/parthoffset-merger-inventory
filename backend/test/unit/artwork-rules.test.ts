/**
 * ArtWork rules without a database: NVZ, the designers' revisions, the design as it goes out, who a link goes to,
 * the version a new entry takes, the client's decision and feedback, which link may decide, reminders 1 to 5 in
 * order, tokens kept only as hashes.
 */
import { describe, expect, test } from 'vitest';
import { checkDesign, checkFeedback, checkMarkedPages, MAX_MARKED_PAGES, checkNvz, NVZ_AREAS, nvzSaid, nvzWords, checkOpen, checkReminder, checkRevisions, decisionOf, deviceKindOf, linkExpiry, mailWords, nextVersion, recipientsOf, repeatChanges, RepeatSpec, whyNotDecide } from '../../src/modules/artwork/domain/artwork-rules';
import { hashOf, isSecret, linkPathOf, newSecret, sameDevice } from '../../src/modules/artwork/domain/tokens';

const DRIVE = 'https://drive.google.com/file/d/1AbC_def/view';

// The NVZ areas a company starts with (Master › Process Options › NVZ area; owner 2026-11-21), as options with ids
const AREAS = NVZ_AREAS.map((name, i) => ({ id: `a${i + 1}`, name }));
const [BATCH, , , FLAP] = AREAS.map((a) => a.id);

describe('details', () => {
  test('NVZ: at least one, each once, "No" alone, "Other" with its text and only then; areas kept by id in the form\'s order', () => {
    expect(checkNvz(['Flap Overseal', 'Batch No', 'Batch No'], null, AREAS)).toEqual({ nvzNone: false, nvzIds: [BATCH, FLAP], otherNvz: null });
    // An area by its id, as the platform keeps it
    expect(checkNvz([FLAP, 'batch no'], null, AREAS)).toEqual({ nvzNone: false, nvzIds: [BATCH, FLAP], otherNvz: null });
    expect(checkNvz(['no'], null, AREAS)).toEqual({ nvzNone: true, nvzIds: [], otherNvz: null });
    expect(checkNvz(['Other'], ' Top flap ', AREAS)).toEqual({ nvzNone: false, nvzIds: [], otherNvz: 'Top flap' });
    expect(() => checkNvz([], null, AREAS)).toThrow('The NVZ is required: choose at least one (No when there is none)');
    expect(() => checkNvz(['No', 'Batch No'], null, AREAS)).toThrow('NVZ "No" can\'t be chosen with others');
    expect(() => checkNvz(['Other'], '  ', AREAS)).toThrow('Say what the other NVZ is (Other NVZ)');
    expect(() => checkNvz(['Batch No'], 'x', AREAS)).toThrow('Other NVZ is given only when the NVZ includes Other');
    expect(() => checkNvz(['Front'], null, AREAS)).toThrow('The NVZ is one or more of: No, Batch No, Side Pesting, Bottom Pesting, Flap Overseal, Other (not Front: an area is added on Master › Process Options › NVZ area)');
    // An area the company added is offered, by name in any case
    expect(checkNvz(['top FLAP'], null, [...AREAS, { id: 'a9', name: 'Top Flap' }])).toEqual({ nvzNone: false, nvzIds: ['a9'], otherNvz: null });
    expect(() => checkNvz('No', null, AREAS)).toThrow(/is a list of/);
  });

  test('NVZ in words and said: "No", or the areas as the master names them now and then "Other"', () => {
    const names = new Map([[BATCH, 'Batch Number'], [FLAP, 'Flap Overseal']]);
    expect(nvzWords({ nvzNone: false, nvzIds: [BATCH, FLAP], otherNvz: 'Top' }, (id) => names.get(id) ?? id)).toEqual(['Batch Number', 'Flap Overseal', 'Other']);
    expect(nvzWords({ nvzNone: true, nvzIds: [], otherNvz: null }, (id) => id)).toEqual(['No']);
    expect(nvzSaid({ nvzNone: false, nvzIds: [], otherNvz: null })).toBe(false);
    expect(nvzSaid({ nvzNone: false, nvzIds: [], otherNvz: 'Top' })).toBe(true);
  });

  test('revisions: a date, a revision number from 0, an optional designer and reasons of the current form\'s lengths', () => {
    expect(checkRevisions([{ date: '2026-10-29', revisionNo: 1, reason: ' logo bigger ', designerId: null }])).toEqual([{ date: '2026-10-29', designerId: null, revisionNo: 1, reason: 'logo bigger', otherReason: null }]);
    expect(() => checkRevisions([{ date: '29/10/2026', revisionNo: 1 }])).toThrow('Revision 1: the date is a date like 2026-10-30');
    expect(() => checkRevisions([{ date: '2026-10-29', revisionNo: -1 }])).toThrow('Revision 1: the revision number is a whole number from 0');
    expect(() => checkRevisions([{ date: '2026-10-29', revisionNo: 0, designerId: 'ravi' }])).toThrow('Revision 1: not a valid designer id');
    expect(() => checkRevisions([{ date: '2026-10-29', revisionNo: 0, reason: 'x'.repeat(501) }])).toThrow('Revision 1: the reason is at most 500 characters');
  });
});

describe('sending', () => {
  test('the design: Google Drive links (each once), page images (each page once, in order), a preview image', () => {
    const d = checkDesign({ driveLinks: [DRIVE, DRIVE, 'HTTPS://docs.google.com/presentation/d/9x'], pages: [{ pageNumber: 2, imageUrl: 'https://cdn.example.com/p2.jpg' }, { pageNumber: 1, imageUrl: 'https://cdn.example.com/p1.jpg' }] });
    expect(d.driveLinks).toEqual([DRIVE, 'https://docs.google.com/presentation/d/9x']);
    expect(d.pages.map((p) => p.pageNumber)).toEqual([1, 2]);
    expect(() => checkDesign({ driveLinks: ['https://dropbox.com/s/abc'] })).toThrow('Design link 1 is not a Google Drive file or folder link: https://dropbox.com/s/abc');
    expect(() => checkDesign({ driveLinks: ['javascript:alert(1)'] })).toThrow('Design link 1 is not a web address: javascript:alert(1)');
    expect(() => checkDesign({ pages: [{ pageNumber: 1, imageUrl: 'https://a/1' }, { pageNumber: 1, imageUrl: 'https://a/2' }] })).toThrow('Page 1 is given twice');
    expect(() => checkDesign({ pages: [{ pageNumber: 1 }] })).toThrow('Page 1 needs its image');
  });

  test('recipients: the client\'s email, the artwork email when it is another, viewers who are neither; each once; someone decides', () => {
    expect(recipientsOf({ clientEmail: 'hetnpatel2004+art-sun-com@gmail.com', artworkEmail: 'hetnpatel2004+art-sun-com@gmail.com', viewerEmails: ['hetnpatel2004+qa-sun-com@gmail.com', 'hetnpatel2004+art-sun-com@gmail.com', 'hetnpatel2004+qa-sun-com@gmail.com'] }))
      .toEqual([{ email: 'hetnpatel2004+art-sun-com@gmail.com', kind: 'client' }, { email: 'hetnpatel2004+qa-sun-com@gmail.com', kind: 'viewer' }]);
    expect(recipientsOf({ clientEmail: null, artworkEmail: 'hetnpatel2004+design-sun-com@gmail.com', viewerEmails: [] })).toEqual([{ email: 'hetnpatel2004+design-sun-com@gmail.com', kind: 'artwork' }]);
    expect(() => recipientsOf({ clientEmail: null, artworkEmail: null, viewerEmails: ['hetnpatel2004+qa-sun-com@gmail.com'] })).toThrow('Nobody can approve it: the client has no email and no artwork email is given');
  });

  test('a new entry is version 1 first, the next version once the latest is decided, else the same version again', () => {
    expect(nextVersion(null)).toBe(1);
    expect(nextVersion({ versionNumber: 1, decided: false })).toBe(1);
    expect(nextVersion({ versionNumber: 1, decided: true })).toBe(2);
  });

  test('reminders 1 to 5, each once, in order', () => {
    expect(checkReminder(1, [])).toBe(1);
    expect(checkReminder(3, [1, 2])).toBe(3);
    expect(() => checkReminder(2, [])).toThrow("Reminder 2 can't be sent before Reminder 1");
    expect(() => checkReminder(1, [1])).toThrow('Reminder 1 has already been sent');
    expect(() => checkReminder(6, [1, 2, 3, 4, 5])).toThrow('The reminder is a number from 1 to 5');
    expect(() => checkReminder('2', [1])).toThrow('The reminder is a number from 1 to 5');
  });
});

describe('the client\'s decision', () => {
  test('in the current app\'s words or ours', () => {
    expect(['Approve', 'Approved', 'Need Correction', 'Reject'].map(decisionOf)).toEqual(['approved', 'approved', 'correction_required', 'rejected']);
    expect(() => decisionOf('Maybe')).toThrow('The decision is Approve, Need Correction or Reject');
  });

  test('a link decides only when it is not a viewer\'s, its entry is the latest and not yet decided; opened only while live', () => {
    const link = { kind: 'client' as const, revokedReason: null, expiresAt: new Date(Date.now() + 864e5), latest: true, decided: false };
    expect(whyNotDecide(link)).toBeNull();
    expect(whyNotDecide({ ...link, kind: 'viewer' })).toBe('Viewers can see the design but not decide on it');
    expect(whyNotDecide({ ...link, latest: false })).toBe('This link is no longer active: a newer one has been sent for this ArtWork');
    expect(whyNotDecide({ ...link, decided: true })).toBe('This version has already been decided');
    const now = new Date();
    expect(() => checkOpen({ revokedReason: null, expiresAt: new Date(now.getTime() - 1) }, now)).toThrow('This approval link has expired: ask for a new one');
    expect(() => checkOpen({ revokedReason: 'withdrawn', expiresAt: link.expiresAt }, now)).toThrow('This link was withdrawn: a new one will be sent');
    expect(() => checkOpen({ revokedReason: 'replaced', expiresAt: link.expiresAt }, now)).toThrow('This link was replaced by the one in the latest reminder: use that one');
    // No end date: it never expires (artwork.link_valid_days 0, the default, as the current app's links)
    expect(() => checkOpen({ revokedReason: null, expiresAt: null }, new Date('2099-01-01'))).not.toThrow();
  });

  test('a link\'s end: the setting\'s days after it is sent; 0 or none, never', () => {
    const now = new Date('2026-12-21T10:00:00Z');
    expect(linkExpiry(0, now)).toBeNull();
    expect(linkExpiry(undefined, now)).toBeNull();
    expect(linkExpiry(3, now)?.toISOString()).toBe('2026-12-24T10:00:00.000Z');
  });

  test('the device a link is held by: a phone or tablet, else a computer (by the browser\'s User-Agent, as the current app)', () => {
    expect(deviceKindOf('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148')).toBe('mobile');
    expect(deviceKindOf('Mozilla/5.0 (Linux; Android 14; Pixel 8)')).toBe('mobile');
    expect(deviceKindOf('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)')).toBe('mobile');
    expect(deviceKindOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15')).toBe('desktop');
    expect(deviceKindOf(undefined)).toBe('desktop');
  });

  test('feedback: notes up to 500, marks on the design as a list, one attachment as a link', () => {
    expect(checkFeedback({ notes: ' logo bigger ', clientName: 'Ravi', annotations: [{ x: 1 }], clientAttachments: ['https://cdn.example.com/signed.pdf'] }))
      .toEqual({ notes: 'logo bigger', clientName: 'Ravi', annotations: [{ x: 1 }], attachmentUrl: 'https://cdn.example.com/signed.pdf' });
    expect(() => checkFeedback({ clientAttachments: ['https://a/1', 'https://a/2'] })).toThrow('Only one file can be attached');
    expect(() => checkFeedback({ notes: 'x'.repeat(501) })).toThrow('Notes is at most 500 characters');
    expect(() => checkFeedback({ annotations: 'circle' })).toThrow('The marks on the design (annotations) are a list');
    // A few pages of marks (tens of KB each as the page sends them) are kept; past 1 MB, refused
    expect(checkFeedback({ annotations: Array.from({ length: 6 }, () => `data:image/jpeg;base64,${'A'.repeat(80_000)}`) }).annotations).toHaveLength(6);
    expect(() => checkFeedback({ annotations: ['x'.repeat(1_000_001)] })).toThrow('The marks on the design are too large (1 MB at most)');
  });
});

describe('tokens', () => {
  test('random, 64 hex characters, kept as their SHA-256; a device matches only its own id', () => {
    const a = newSecret();
    const b = newSecret();
    expect([isSecret(a.raw), a.raw === b.raw, a.hash === hashOf(a.raw), a.hash === a.raw]).toEqual([true, false, true, false]);
    expect([isSecret('abc'), isSecret(a.raw.toUpperCase()), isSecret(undefined)]).toEqual([false, false, false]);
    expect([sameDevice(a.hash, a.raw), sameDevice(a.hash, b.raw), sameDevice(a.hash, null), sameDevice(a.hash, 'Bearer x')]).toEqual([true, false, false, false]);
    expect(linkPathOf('parth', a.raw, '3eed1b97-1b49-4317-85b6-138c25079fcd')).toBe(`/public/art-work/approval/3eed1b971b49431785b6138c?company=parth&token=${a.raw}`);
  });
});

describe('what the sender is told', () => {
  test('email off: no email was sent, never "sent"; on: queued to each address once', () => {
    const links = [{ email: 'patelaryan2707+a@gmail.com' }, { email: 'patelaryan2707+b@gmail.com' }, { email: 'patelaryan2707+a@gmail.com' }];
    expect(mailWords('Link', links, 'Email is turned off on this server (MAIL_TRANSPORT=disabled)')).toBe('Link made, but no email was sent: Email is turned off on this server (MAIL_TRANSPORT=disabled). Give the client the link another way');
    expect(mailWords('Reminder 2', links, null)).toBe('Reminder 2 email queued to patelaryan2707+a@gmail.com, patelaryan2707+b@gmail.com');
    expect(mailWords('Link', links, 'off')).not.toMatch(/sent successfully/);
  });
});

describe('the client\'s marked pages', () => {
  const jpeg = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]).toString('base64');
  const png = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]).toString('base64');
  test('kept only with marks; JPEG or PNG by their bytes; empty pages left out', () => {
    expect(checkMarkedPages([jpeg], 0)).toEqual([]);
    expect(checkMarkedPages(undefined, 2)).toEqual([]);
    expect(checkMarkedPages([jpeg, null, png], 2).map((p) => p.ext)).toEqual(['.jpg', '.png']);
  });
  test('anything else, too many or too large: refused in words', () => {
    expect(() => checkMarkedPages('x', 1)).toThrow('The marked pages are a list');
    expect(() => checkMarkedPages(['data:image/jpeg;base64,' + Buffer.from('GIF89a').toString('base64')], 1)).toThrow('Marked page 1 is not a JPEG or PNG image');
    expect(() => checkMarkedPages(['https://example.test/a.jpg'], 1)).toThrow('Marked page 1 is not a JPEG or PNG image');
    expect(() => checkMarkedPages(Array(MAX_MARKED_PAGES + 1).fill(jpeg), 1)).toThrow(`At most ${MAX_MARKED_PAGES} marked pages`);
    const big = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(1024 * 1024)]).toString('base64');
    expect(() => checkMarkedPages([big], 1)).toThrow('Marked page 1 is larger than 1 MB');
  });
});

describe('a repeat order\'s changes since the approved design (Rev3 §01)', () => {
  const side = { colors: { c: true, m: true, y: true, k: true, pantone: false }, pantoneInkIds: [], coatingIds: ['uv'], laminationIds: [], foils: false, foilsDetails: [], spotUv: false, pages: null };
  const spec: RepeatSpec = {
    sizeInMm: '101 x 101 x 76.2', boxStyleId: 'cl', boardDirection: 'long', processSide: 'front', front: side, back: { ...side, colors: { c: false, m: false, y: false, k: false, pantone: false }, coatingIds: [] },
    dieCut: true, emboss: false, embossTypeIds: [], dieCutEmboss: false, windowPesting: false,
    cutting: false, folding: false, bindingIds: [], pestingId: 'sb', backToBackPesting: false, otherOperations: [], paperTypeId: 'ultima', gsm: 300,
  };
  const names: Record<string, string> = { uv: 'Uv-GLOSS', matt: 'Uv-Matte', cl: 'Crash Lock', sb: 'Side+Bottom', side: 'Side', ultima: 'Ultima' };
  const nameOf = (id: string | null) => (id ? names[id] ?? id : 'none');

  test('the same spec: nothing changed (order of lists and case of words aside)', () => {
    expect(repeatChanges(spec, { ...spec, sizeInMm: '101 X 101 X 76.2 ', front: { ...side, coatingIds: ['uv'] } }, nameOf)).toEqual({ design: [], other: [] });
  });

  test('what the design depends on, and the rest, each in words with the masters\' names', () => {
    const now: RepeatSpec = { ...spec, front: { ...side, coatingIds: ['matt'], colors: { ...side.colors, pantone: true } }, dieCut: false, pestingId: 'side', gsm: 350, otherOperations: ['Window'] };
    expect(repeatChanges(spec, now, nameOf)).toEqual({
      design: ['Front colours: CMYK → CMYKPantone', 'Front coatings: Uv-GLOSS → Uv-Matte', 'Die cut: yes → no'],
      other: ['GSM: 300 → 350', 'Pasting: Side+Bottom → Side', 'Other operations: none → Window'],
    });
  });
});
