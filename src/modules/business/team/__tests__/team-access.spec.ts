import { holderOnlyRefusal, memberMayCall, routePattern } from '../team-access';

/** Routes the business space calls (rabotka-business/src/lib/api), as the API matches them. */
const may = (
  role: 'ADMIN' | 'RECRUITER' | 'REVIEWER',
  method: string,
  path: string,
) => memberMayCall(role, method, path);

describe('team access', () => {
  describe('Recruteur', () => {
    it.each([
      ['POST', '/job-offers'],
      ['POST', '/job-offers/:id/close'],
      ['PATCH', '/profile/job-offers/:id'],
      ['POST', '/profile/applications/:id/reject'],
      ['POST', '/profile/applications/:id/unlock/pay-wallet'],
      ['POST', '/business/me/external-applications/:id/retain'],
      ['POST', '/business/me/offers/:offerId/applications/refuse'],
      ['POST', '/business/me/interviews'],
      ['POST', '/business/me/interviews/:id/cancel'],
      ['POST', '/business/me/cv-screenings'],
      ['POST', '/business/me/mailboxes'],
      ['PUT', '/business/me/talents/:workerId'],
      ['POST', '/business/me/contacts/:workerId'],
      ['PUT', '/business/me/offers/:offerId/criteria'],
      ['PATCH', '/business/me/member'],
      // Writing to candidates is hiring, not the account.
      ['POST', '/profile/discussions/applications/:applicationId'],
      ['POST', '/profile/discussions/profiles/:profileId'],
      ['POST', '/profile/discussions/:id/messages'],
      ['POST', '/profile/discussions/:id/read'],
    ])('hires: %s %s', (method, path) => {
      expect(may('RECRUITER', method, path)).toBe(true);
    });

    it.each([
      ['PATCH', '/business/me'],
      ['POST', '/business/me/documents'],
      ['POST', '/business/me/subscription'],
      ['POST', '/business/me/subscription/:subscriptionId/start-now'],
      ['PATCH', '/business/me/careers-page'],
      ['PUT', '/business/me/automations'],
      ['POST', '/business/me/careers-page/cover'],
      ['POST', '/business/me/interviews/calendar/reset'],
      ['POST', '/business/me/team'],
      ['DELETE', '/business/me/team/:id'],
      ['POST', '/profile/avatar'],
      ['POST', '/profile/kyc-upload'],
      ['POST', '/pay/:id/initiate'],
    ])('leaves the account to the administrator: %s %s', (method, path) => {
      expect(may('RECRUITER', method, path)).toBe(false);
    });

    it('reads the plan, but not the invoices or the papers', () => {
      expect(may('RECRUITER', 'GET', '/business/me/subscription')).toBe(true);
      expect(may('RECRUITER', 'GET', '/business/me/team')).toBe(true);
      expect(may('RECRUITER', 'GET', '/invoices')).toBe(false);
      expect(
        may('RECRUITER', 'GET', '/business/me/documents/:documentId/raw'),
      ).toBe(false);
    });
  });

  describe('Évaluateur', () => {
    it.each([
      ['GET', '/profile/job-offers/:id/applications'],
      ['GET', '/business/me/external-applications'],
      ['GET', '/business/me/cv-screenings/:id'],
    ])('reads candidates: %s %s', (method, path) => {
      expect(may('REVIEWER', method, path)).toBe(true);
    });

    it.each([
      ['POST', '/business/me/applications/:kind/:id/notes'],
      ['PATCH', '/business/me/applications/:kind/:id/notes/:noteId'],
      ['PUT', '/business/me/applications/:kind/:id/opinion'],
      // « Grille d'entretien »: rating is giving its opinion.
      ['PUT', '/business/me/applications/:kind/:id/scorecard'],
      ['PUT', '/business/me/interviews/:id/report/notes'],
      ['POST', '/business/me/interviews/:id/report/write'],
      ['POST', '/business/me/interviews/:id/report/send'],
      ['PATCH', '/business/me/member'],
      ['POST', '/profile/notifications/read-all'],
      ['POST', '/profile/claims'],
      ['POST', '/auth/mobile/logout'],
    ])('gives its opinion and keeps its settings: %s %s', (method, path) => {
      expect(may('REVIEWER', method, path)).toBe(true);
    });

    it.each([
      ['POST', '/job-offers'],
      ['POST', '/profile/applications/:id/reject'],
      ['POST', '/business/me/external-applications/:id/retain'],
      ['POST', '/business/me/interviews'],
      ['POST', '/business/me/cv-screenings'],
      ['POST', '/business/me/contacts/:workerId'],
      // The criteria are the offer's: those who hire change them.
      ['PUT', '/business/me/offers/:offerId/criteria'],
      // A route nobody listed yet is refused, not opened.
      ['POST', '/business/me/something-new'],
    ])('changes nothing else: %s %s', (method, path) => {
      expect(may('REVIEWER', method, path)).toBe(false);
    });
  });

  it('lets the administrator do everything', () => {
    expect(may('ADMIN', 'POST', '/business/me/team')).toBe(true);
    expect(may('ADMIN', 'GET', '/invoices')).toBe(true);
  });

  it('reads the matched route without the API prefix', () => {
    expect(
      routePattern({
        route: { path: '/api/v1/job-offers/:id/close' },
        baseUrl: '',
      }),
    ).toBe('/job-offers/:id/close');
    expect(routePattern({ path: '/api/v1/business/me/' })).toBe('/business/me');
  });
});

describe('the holder’s own fields', () => {
  it('keeps the login e-mail and the name to the holder', () => {
    expect(holderOnlyRefusal('m-2', { email: 'me@x.cg' })).toMatch(
      /Seul le responsable du compte/,
    );
    expect(holderOnlyRefusal('m-2', { firstName: 'Awa' })).not.toBeNull();
    expect(holderOnlyRefusal('m-2', { lastName: 'M' })).not.toBeNull();
  });

  it('lets a member change the rest, and the holder everything', () => {
    expect(holderOnlyRefusal('m-2', {})).toBeNull();
    expect(holderOnlyRefusal(undefined, { email: 'me@x.cg' })).toBeNull();
  });

  describe('offer approval (ATS plan, item 13)', () => {
    it('keeps approving offers and the setting with the Administrateurs', () => {
      for (const [method, path] of [
        ['POST', '/business/me/job-offers/:id/approve'],
        ['POST', '/business/me/job-offers/:id/refuse'],
        ['PUT', '/business/me/offer-approval'],
      ]) {
        expect(may('RECRUITER', method, path)).toBe(false);
        expect(may('REVIEWER', method, path)).toBe(false);
        expect(may('ADMIN', method, path)).toBe(true);
      }
    });

    it('lets a Recruteur send its offer again and pick its manager', () => {
      expect(
        may('RECRUITER', 'POST', '/business/me/job-offers/:id/submit'),
      ).toBe(true);
      expect(
        may('RECRUITER', 'PUT', '/business/me/job-offers/:id/manager'),
      ).toBe(true);
      expect(may('RECRUITER', 'GET', '/business/me/offer-approval')).toBe(true);
      expect(
        may('REVIEWER', 'POST', '/business/me/job-offers/:id/submit'),
      ).toBe(false);
    });
  });
});
