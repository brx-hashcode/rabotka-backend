import {
  businessReferenceEmail,
  businessTestEmail,
  businessWaitingEmail,
  offerApprovalDecidedEmail,
  offerApprovalRequestedEmail,
} from '../business-activity';

describe('business e-mails sign off', () => {
  const url = 'https://business.example/app/jobs/o1';
  const each = (language: 'fr' | 'en') => [
    businessTestEmail(
      'Fariol',
      'Brice',
      'Analyste',
      100,
      'SUBMITTED',
      url,
      language,
    ),
    businessReferenceEmail(
      'Fariol',
      'Paul',
      'Brice',
      'Analyste',
      true,
      url,
      language,
    ),
    businessWaitingEmail('Fariol', 3, 7, url, language),
    offerApprovalRequestedEmail('Fariol', 'Awa', 'Analyste', url, language),
    offerApprovalDecidedEmail(
      'Fariol',
      'Analyste',
      false,
      'Salaire manquant',
      url,
      language,
    ),
  ];

  it('closes with the team’s thanks, after the button and before the small print', () => {
    for (const html of each('fr')) {
      expect(html).toContain(
        "Merci de votre confiance,<br /><strong>L'équipe Rabotka Business</strong>",
      );
      expect(html.indexOf('Merci de votre confiance')).toBeGreaterThan(
        html.indexOf('margin:24px 0;'),
      );
    }
    for (const html of each('en')) {
      expect(html).toContain(
        'Thank you for your trust,<br /><strong>The Rabotka Business team</strong>',
      );
      expect(html).not.toContain('Merci');
    }
  });
});

describe('businessTestEmail', () => {
  const url = 'https://business.example/app/jobs/o1';
  it('says why the test ended', () => {
    const fr = (ended: 'SUBMITTED' | 'TIME_UP' | 'LEFT_PAGE') =>
      businessTestEmail('Fariol', 'Brice', 'Analyste', 40, ended, url, 'fr');
    expect(fr('LEFT_PAGE')).toContain('a quitté la page du test');
    expect(fr('TIME_UP')).toContain('est écoulé');
    expect(fr('SUBMITTED')).toContain('a terminé le test');
    expect(
      businessTestEmail('F', 'Brice', 'Analyste', 40, 'LEFT_PAGE', url, 'en'),
    ).toContain('left the');
  });
});
